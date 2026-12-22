import { join } from 'node:path';
import type { FastifyInstance, FastifyServerOptions } from 'fastify';
import { Pairing } from './auth/pairing.js';
import { backupDatabase } from './db/backup.js';
import { extractDocumentText } from './documents/extract.js';
import { openDatabase, type Db } from './db/database.js';
import { DevicesRepo } from './db/devicesRepo.js';
import { FilesRepo } from './db/filesRepo.js';
import { UploadsRepo } from './db/uploadsRepo.js';
import { buildServer } from './http/server.js';
import type { ServerStateSnapshot } from './runtime/pauseController.js';
import { freeBytes as volumeFreeBytes } from './storage/freeSpace.js';
import { DEFAULT_TESSERACT, tessdataDir } from './config.js';
import { TextRepo } from './db/textRepo.js';
import { TesseractCliEngine, type OcrEngine } from './ocr/ocrEngine.js';
import { OcrWorker } from './ocr/ocrWorker.js';
import { DurationRepo } from './db/durationRepo.js';
import { DurationWorker } from './media/durationWorker.js';
import { ffprobeDuration } from './media/ffprobe.js';
import { StorageLayout } from './storage/layout.js';
import { FfmpegThumbnailer } from './thumbs/ffmpegThumbnailer.js';
import type { ThumbnailGenerator } from './thumbs/thumbnailGenerator.js';
import { ThumbnailService } from './thumbs/thumbnailService.js';
import { expireUploads, recover, type RecoveryReport } from './uploads/recovery.js';
import { UploadService } from './uploads/uploadService.js';

export interface AppOptions {
  root: string;
  serverState: () => ServerStateSnapshot;
  now?: () => Date;
  freeBytes?: (path: string) => Promise<number>;
  logger?: FastifyServerOptions['logger'];
  /** Where phones reach this laptop (LAN address and port), encoded in the pairing QR. */
  pairingTarget: () => Promise<{ host: string; port: number }>;
  /** The HTTPS address that reaches this laptop from the internet, if internet access is on. Default: none. */
  remoteUrl?: () => string | null;
  /** Defaults to ffmpeg found on PATH. */
  thumbnails?: ThumbnailGenerator;
  /** Text reading. Defaults to Tesseract in Program Files with models in `<root>\\tessdata`, ffmpeg on PATH. */
  ocr?: { engine: OcrEngine; ffmpeg: string };
  /** Video lengths. Defaults to ffprobe found on PATH. */
  durations?: { probe: (path: string, signal: AbortSignal) => Promise<number> };
}

export interface App {
  server: FastifyInstance;
  pairing: Pairing;
  layout: StorageLayout;
  db: Db;
  recovery: RecoveryReport;
  /** Background text reading; the caller starts it once serving. Stopped by close(). */
  ocr: OcrWorker;
  /** Background video-length reading; started and stopped like `ocr`. */
  durations: DurationWorker;
  /** Hourly housekeeping; returns the number of expired upload rows removed. */
  expireUploads(): number;
  /** Today's database copy, if there isn't one yet (see db/backup.ts). */
  backupDatabase(): Promise<void>;
  close(): Promise<void>;
}

/**
 * Wires storage, database, services and HTTP once, for both main.ts and the tests.
 * Runs startup recovery before anything can accept uploads.
 */
export async function createApp(options: AppOptions): Promise<App> {
  const now = options.now ?? (() => new Date());
  const layout = new StorageLayout(options.root);
  layout.ensureRoot();
  const db = openDatabase(layout.dbFile);
  const files = new FilesRepo(db);
  const uploads = new UploadsRepo(db);
  const pairing = new Pairing(new DevicesRepo(db), now);
  const freeBytes = () => (options.freeBytes ?? volumeFreeBytes)(layout.root);
  const uploadService = new UploadService({ db, layout, files, uploads, freeBytes, now });
  const texts = new TextRepo(db);
  const ocrTools = options.ocr ?? {
    engine: new TesseractCliEngine(DEFAULT_TESSERACT, tessdataDir({ root: layout.root, tools: {} })),
    ffmpeg: 'ffmpeg',
  };
  const ocr = new OcrWorker({
    texts,
    documentText: extractDocumentText,
    engine: ocrTools.engine,
    ffmpeg: ocrTools.ffmpeg,
    absolute: (stored) => layout.absolute(stored),
    root: layout.root,
    tempDir: join(layout.tmp, 'ocr'),
    allowed: () => options.serverState().state === 'running',
    log: (message, err) => {
      server.log.warn({ err }, message);
    },
  });
  const durations = new DurationWorker({
    durations: new DurationRepo(db),
    probe: options.durations?.probe ?? ((path, signal) => ffprobeDuration('ffprobe', path, signal)),
    absolute: (stored) => layout.absolute(stored),
    root: layout.root,
    allowed: () => options.serverState().state === 'running',
    log: (message, err) => {
      server.log.warn({ err }, message);
    },
  });
  const thumbs = new ThumbnailService({
    dir: layout.thumbs,
    generator: options.thumbnails ?? new FfmpegThumbnailer('ffmpeg'),
  });
  thumbs.removeLeftovers();
  const server = buildServer({
    uploads: uploadService,
    library: {
      files,
      thumbs,
      textPending: (kind) => texts.pending(kind),
      absolute: (stored) => layout.absolute(stored),
    },
    pairing,
    serverState: options.serverState,
    freeBytes,
    now,
    pairingTarget: options.pairingTarget,
    remoteUrl: options.remoteUrl ?? (() => null),
    ...(options.logger === undefined ? {} : { logger: options.logger }),
  });

  let recovery: RecoveryReport;
  try {
    recovery = await recover({ layout, files, uploads, now });
  } catch (err) {
    db.close();
    throw err;
  }
  server.log.info({ recovery }, 'startup recovery finished');

  let copying = Promise.resolve();

  return {
    server,
    pairing,
    layout,
    db,
    recovery,
    ocr,
    durations,
    expireUploads: () => expireUploads({ layout, uploads, now }),
    backupDatabase() {
      // Chained so two never write the same file, and close() can wait for the last one.
      const next = copying.then(async () => {
        await backupDatabase(db, layout.dbBackups, now());
      });
      copying = next.catch(() => undefined);
      return next;
    },
    async close() {
      await copying;
      await durations.stop();
      await ocr.stop(); // first: a job finishing later must not write to a closed database
      await server.close();
      db.close();
    },
  };
}
