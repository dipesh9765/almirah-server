import { randomUUID } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { MAX_DOCUMENT_TEXT, type DocumentTextExtractor } from '../documents/extract.js';
import { pathExists } from '../storage/pathExists.js';
import type { TextJob, TextRepo } from '../db/textRepo.js';
import { ffmpegImage } from '../media/ffmpeg.js';
import { PollingLoop } from '../media/pollingLoop.js';
import { ToolError } from '../media/tool.js';
import type { OcrEngine } from './ocrEngine.js';
import { MAX_TEXT, normalizeText } from './text.js';

/** Long enough for small print, small enough that a 12 MP photo reads in a few seconds. */
const OCR_MAX_SIDE = 2000;

export interface OcrWorkerDeps {
  texts: TextRepo;
  documentText: DocumentTextExtractor;
  engine: OcrEngine;
  ffmpeg: string;
  absolute: (storedPath: string) => string;
  /** Backup root: when it is there but a file isn't, the file is gone (not the drive). */
  root: string;
  /** Scratch folder for prepared images; emptied on start. */
  tempDir: string;
  /** False while paused or the laptop is busy: no new job starts. */
  allowed: () => boolean;
  log: (message: string, err?: unknown) => void;
  /** Wait when idle, paused, or after a problem with the laptop (not the file). */
  idleMs?: number;
  backoffMs?: number;
}

export interface OcrProgress {
  left: number;
  /** Something on the laptop stops reading (tool missing, originals missing), in words for the tray. */
  problem: string | null;
}

/** Reads the text in backed-up images and documents, one at a time, into the search index. */
export class OcrWorker {
  private problem: string | null = null;
  private readonly loop: PollingLoop;

  constructor(private readonly deps: OcrWorkerDeps) {
    this.loop = new PollingLoop(
      (signal) => this.step(signal),
      deps.log,
      'text reading',
      () => this.backoff,
    );
  }

  start(): void {
    this.loop.start();
  }

  /** Kills the running tool and waits, so nothing writes after the database is closed. */
  stop(): Promise<void> {
    return this.loop.stop();
  }

  progress(): OcrProgress {
    return { left: this.deps.texts.pending(), problem: this.problem };
  }

  private prepared = false;

  /** One job, or a wait. Returns how long to wait before the next step. */
  private async step(signal: AbortSignal): Promise<number> {
    if (!this.prepared) {
      await rm(this.deps.tempDir, { recursive: true, force: true });
      await mkdir(this.deps.tempDir, { recursive: true });
      this.prepared = true;
    }
    const job = this.deps.allowed() ? this.deps.texts.next() : undefined;
    if (!job) {
      if (this.deps.allowed()) this.problem = null; // nothing left: no problem worth showing
      return this.deps.idleMs ?? 30_000;
    }
    return (await this.read(job, signal)) ? 0 : this.backoff;
  }

  private get backoff(): number {
    return this.deps.backoffMs ?? 60_000;
  }

  /** False when the laptop (not the file) is the problem and the worker should wait before the next job. */
  private async read(job: TextJob, signal: AbortSignal): Promise<boolean> {
    const { texts } = this.deps;
    const source = this.deps.absolute(job.storedPath);
    if (!(await pathExists(source))) {
      if (await pathExists(this.deps.root)) {
        // The file itself is gone: skip it, or it would block every image behind it.
        texts.markMissing(job.id);
        this.deps.log(`file ${String(job.id)} is missing from the backup folder; its text was not read`);
        return true;
      }
      this.problem = 'The backup folder is not available';
      return false;
    }
    if (!texts.begin(job.id)) return true; // too many attempts: now marked failed
    try {
      const text = job.mime.startsWith('image/')
        ? normalizeText(await this.readImage(job, source, signal), MAX_TEXT)
        : normalizeText(await this.deps.documentText(source, job.mime, signal), MAX_DOCUMENT_TEXT, true);
      texts.save(job.id, text);
      this.problem = null;
      return true;
    } catch (err) {
      if (signal.aborted) {
        texts.release(job.id);
        return true;
      }
      if (err instanceof ToolError && (err.kind === 'aborted' || err.kind === 'missing')) {
        texts.release(job.id);
        if (err.kind === 'missing') this.problem = 'Text reading needs Tesseract and ffmpeg on the laptop';
        return err.kind === 'aborted';
      }
      // The file itself (or a timeout on it): counted, retried later, then marked failed.
      this.deps.log(`could not read text in file ${String(job.id)}`, err);
      return true;
    }
  }

  private async readImage(job: TextJob, source: string, signal: AbortSignal): Promise<string> {
    const image = join(this.deps.tempDir, `${String(job.id)}-${randomUUID()}.png`);
    try {
      await ffmpegImage(
        this.deps.ffmpeg,
        source,
        image,
        { maxSide: OCR_MAX_SIDE, format: 'png', gray: true },
        signal,
      );
      const layout = job.category === 'camera' ? 'auto' : 'block';
      return await this.deps.engine.recognize(image, layout, signal);
    } finally {
      // Leftovers are removed on the next start; a failed delete must not hide the result.
      await rm(image, { force: true }).catch(() => undefined);
    }
  }
}
