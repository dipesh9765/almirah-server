import { createReadStream } from 'node:fs';
import { open, type FileHandle } from 'node:fs/promises';
import { Readable } from 'node:stream';
import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';
import {
  API_VERSION,
  CreateUploadRequest,
  FavoriteRequest,
  type FileKind,
  FileCheckRequest,
  HelloQuery,
  type HelloResponse,
  ListFilesQuery,
  PAUSED_RETRY_SECONDS,
  PairRequest,
  UPLOAD_OFFSET_HEADER,
  type ErrorResponse,
  type FileCheckResponse,
  type FileSummary,
  type ListFilesResponse,
  type RemoteResponse,
  type StatusResponse,
} from '@almirah/shared';
import type { z } from 'zod';
import type { Pairing } from '../auth/pairing.js';
import type { Device } from '../db/devicesRepo.js';
import type { FilesRepo } from '../db/filesRepo.js';
import { parseQuery } from '../search/query.js';
import type { ThumbnailService } from '../thumbs/thumbnailService.js';
import { parseRange } from './range.js';
import { AppError, invalid, notFound } from '../errors.js';
import { renderNoNetworkPage, renderPairingPage } from './pairingPage.js';
import type { ServerStateSnapshot } from '../runtime/pauseController.js';
import type { UploadService } from '../uploads/uploadService.js';

/** Both the phone's chunk timeout and finalise (hashing a multi-GB video) fit inside this. */
const REQUEST_TIMEOUT_MS = 120_000;
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const LOOPBACK_HOST = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i;
/**
 * Set by the tunnel (Cloudflare) or any proxy in front of us. The tunnel program runs on this laptop, so
 * its requests look like they come from loopback; these headers are how they are told apart from a person
 * sitting at the laptop.
 */
const PROXY_HEADERS = ['cf-connecting-ip', 'cf-ray', 'x-forwarded-for', 'x-forwarded-host', 'forwarded'];
const DEFAULT_LIST_LIMIT = 60;
/** `type/subtype` only: anything else from the phone is served as plain bytes. */
const MIME = /^[\w.+-]+\/[\w.+-]+$/;

/** What the browse, search and viewer routes need. */
export interface Library {
  files: FilesRepo;
  thumbs: ThumbnailService;
  /** Images whose text is not read yet. */
  textPending(kind?: FileKind): number;
  /** Absolute path of a stored (root-relative) path. */
  absolute(storedPath: string): string;
}

export interface HttpDeps {
  uploads: UploadService;
  library: Library;
  pairing: Pairing;
  serverState: () => ServerStateSnapshot;
  freeBytes: () => Promise<number>;
  now: () => Date;
  /** Where phones reach this laptop; encoded in the pairing QR. */
  pairingTarget: () => Promise<{ host: string; port: number }>;
  /** The HTTPS address that reaches this laptop from the internet, while internet access is on and ready. */
  remoteUrl: () => string | null;
  logger?: FastifyServerOptions['logger'];
}

declare module 'fastify' {
  interface FastifyRequest {
    device: Device | null;
  }
}

export function buildServer(deps: HttpDeps): FastifyInstance {
  const app = Fastify({
    logger: deps.logger ?? false,
    connectionTimeout: REQUEST_TIMEOUT_MS,
    requestTimeout: REQUEST_TIMEOUT_MS,
  });
  app.decorateRequest('device', null);
  // Hand chunk bodies over as the raw stream: never buffered, and not subject to bodyLimit.
  app.addContentTypeParser('application/octet-stream', (_req, payload, done) => {
    done(null, payload);
  });
  app.setErrorHandler((error, req, reply) => {
    const body = toErrorResponse(error);
    if (body.error === 'internal') req.log.error(error);
    if (body.retryAfterSeconds !== undefined) void reply.header('retry-after', body.retryAfterSeconds);
    return reply.status(statusOf(error)).send(body);
  });

  app.get('/hello', (req): HelloResponse => {
    const { device, nonce } = parse(HelloQuery, req.query);
    const proof =
      device !== undefined && nonce !== undefined ? deps.pairing.helloProof(device, nonce) : undefined;
    return { app: 'almirah', apiVersion: API_VERSION, ...(proof === undefined ? {} : { proof }) };
  });

  // Pairing happens in front of the laptop's QR code, on the home network: never through the internet
  // tunnel, so strangers who find the public address cannot even try guessing codes.
  app.post('/pair', (req) => {
    if (viaProxy(req.headers)) throw notFound('Page');
    return deps.pairing.pair(parse(PairRequest, req.body), req.ip);
  });

  // Only someone at the laptop may see a pairing code. The Host check stops DNS rebinding: a web page
  // whose domain resolves to 127.0.0.1 arrives from loopback too, but with its own name as Host.
  app.get('/pairing', async (req, reply) => {
    const local =
      LOOPBACK.has(req.socket.remoteAddress ?? '') &&
      LOOPBACK_HOST.test(req.headers.host ?? '') &&
      !viaProxy(req.headers);
    if (!local) throw notFound('Page');
    const { host, port } = await deps.pairingTarget();
    const html = LOOPBACK.has(host)
      ? renderNoNetworkPage()
      : await renderPairingPage({ v: 1, host, port, code: deps.pairing.issueCode() }, deps.now());
    return reply
      .type('text/html; charset=utf-8')
      .header('cache-control', 'no-store')
      .header('content-security-policy', "frame-ancestors 'none'")
      .send(html);
  });

  void app.register((authed, _opts, done) => {
    authed.addHook('onRequest', (req, _reply, next) => {
      const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
      req.device = token === undefined ? null : (deps.pairing.authenticate(token) ?? null);
      next(req.device ? undefined : new AppError('unauthorized', 401, 'Pair this phone again'));
    });

    authed.get('/status', async (): Promise<StatusResponse> => {
      const { state, pausedUntil } = deps.serverState();
      return {
        apiVersion: API_VERSION,
        state,
        pausedUntil: pausedUntil?.toISOString() ?? null,
        freeBytes: await deps.freeBytes(),
        serverTime: deps.now().toISOString(),
      };
    });

    authed.get('/remote', (): RemoteResponse => ({ url: deps.remoteUrl() }));

    authed.post('/files/check', (req): FileCheckResponse => ({
      known: deps.uploads.knownItems(parse(FileCheckRequest, req.body).items),
    }));

    authed.post('/uploads', (req) => {
      ensureNotPaused(deps);
      return deps.uploads.create(deviceOf(req.device), parse(CreateUploadRequest, req.body));
    });

    authed.get<{ Params: { id: string } }>('/uploads/:id', (req) =>
      deps.uploads.state(deviceOf(req.device), req.params.id),
    );

    authed.put<{ Params: { id: string } }>('/uploads/:id', (req) => {
      ensureNotPaused(deps);
      const header = req.headers[UPLOAD_OFFSET_HEADER];
      // Digits only: Number('') and Number(' 5') would quietly pass.
      const offset = typeof header === 'string' && /^\d+$/.test(header) ? Number(header) : NaN;
      if (!Number.isSafeInteger(offset)) throw invalid(`Missing or bad ${UPLOAD_OFFSET_HEADER} header`);
      if (req.body !== undefined && !(req.body instanceof Readable)) {
        throw invalid('Chunk body must be application/octet-stream');
      }
      return deps.uploads.append(deviceOf(req.device), req.params.id, offset, req.body);
    });

    authed.get('/files', (req): ListFilesResponse => {
      const query = parse(ListFilesQuery, req.query);
      const page = deps.library.files.list({
        query: parseQuery(query.q ?? ''),
        category: query.category,
        favorite: query.favorite === '1',
        kind: query.kind,
        cursor: query.cursor,
        limit: query.limit ?? DEFAULT_LIST_LIMIT,
      });
      return { ...page, textPending: deps.library.textPending(query.kind) };
    });

    authed.put<{ Params: { id: string } }>('/files/:id/favorite', (req): FileSummary => {
      const id = fileId(req.params.id);
      deps.library.files.setFavorite(id, parse(FavoriteRequest, req.body).favorite);
      const summary = deps.library.files.summary(id);
      if (!summary) throw notFound('File');
      return summary;
    });

    authed.get<{ Params: { id: string } }>('/files/:id/thumb', async (req, reply) => {
      const file = deps.library.files.find(fileId(req.params.id));
      if (!file) throw notFound('File');
      let path: string | null;
      try {
        path = await deps.library.thumbs.get(
          { sha256: file.sha256, path: deps.library.absolute(file.storedPath), mime: file.mime },
          // The phone drops the request when a tile scrolls away.
          () => req.socket.destroyed || reply.raw.destroyed,
        );
      } catch (err) {
        req.log.warn({ err }, 'thumbnail failed');
        throw new AppError('internal', 503, 'Thumbnails are not available on the laptop right now', {
          retryAfterSeconds: 60,
        });
      }
      if (!path) throw notFound('Thumbnail');
      return reply
        .type('image/jpeg')
        .header('cache-control', 'private, max-age=31536000, immutable')
        .send(createReadStream(path));
    });

    authed.get<{ Params: { id: string } }>('/files/:id/content', async (req, reply) => {
      const file = deps.library.files.find(fileId(req.params.id));
      if (!file) throw notFound('File');
      let handle: FileHandle;
      try {
        handle = await open(deps.library.absolute(file.storedPath), 'r');
      } catch {
        throw notFound('File');
      }
      // Stat the open handle: the file on disk, not the recorded size, is what gets streamed.
      const { size } = await handle.stat().catch(async (err: unknown) => {
        await handle.close();
        throw err;
      });
      const range = parseRange(req.headers.range, size);
      void reply
        .header('accept-ranges', 'bytes')
        .header('x-content-type-options', 'nosniff') // the mime came from the phone
        .type(MIME.test(file.mime) ? file.mime : 'application/octet-stream');
      if (range.kind === 'unsatisfiable' || size === 0) await handle.close();
      if (range.kind === 'unsatisfiable') {
        return reply.status(416).header('content-range', `bytes */${size}`).send();
      }
      const [start, end] = range.kind === 'full' ? [0, size - 1] : [range.start, range.end];
      if (range.kind === 'partial')
        void reply.status(206).header('content-range', `bytes ${start}-${end}/${size}`);
      // The stream closes the handle when it ends, fails or the phone goes away.
      return reply
        .header('content-length', Math.max(0, end - start + 1))
        .send(size === 0 ? '' : handle.createReadStream({ start, end, autoClose: true }));
    });

    done();
  });

  return app;
}

function viaProxy(headers: Record<string, unknown>): boolean {
  return PROXY_HEADERS.some((name) => headers[name] !== undefined);
}

function fileId(raw: string): number {
  const id = /^\d{1,15}$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isSafeInteger(id) || id < 1) throw invalid('Bad file id');
  return id;
}

function parse<T extends z.ZodType>(schema: T, data: unknown): z.infer<T> {
  const result = schema.safeParse(data);
  if (!result.success)
    throw invalid(result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
  return result.data;
}

function deviceOf(device: Device | null): string {
  if (!device) throw new AppError('unauthorized', 401, 'Pair this phone again');
  return device.id;
}

/** New uploads and chunks are refused while paused; a chunk already streaming is allowed to finish. */
function ensureNotPaused(deps: HttpDeps): void {
  const { state, pausedUntil } = deps.serverState();
  if (state !== 'paused') return;
  const retryAfterSeconds = pausedUntil
    ? Math.max(1, Math.ceil((pausedUntil.getTime() - deps.now().getTime()) / 1000))
    : PAUSED_RETRY_SECONDS;
  throw new AppError('paused', 503, 'Backups are paused on the laptop', { retryAfterSeconds });
}

function statusOf(error: unknown): number {
  if (error instanceof AppError) return error.status;
  const status = (error as { statusCode?: number }).statusCode;
  return status !== undefined && status >= 400 && status < 500 ? status : 500;
}

function toErrorResponse(error: unknown): ErrorResponse {
  if (error instanceof AppError) return { error: error.code, message: error.message, ...error.extra };
  const status = statusOf(error);
  if (status === 413) return { error: 'too_large', message: 'Request body too large' };
  if (status < 500) return { error: 'invalid_request', message: (error as Error).message };
  return { error: 'internal', message: 'Something went wrong on the laptop' };
}
