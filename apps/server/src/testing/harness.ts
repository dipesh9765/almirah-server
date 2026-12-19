import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import type { CreateUploadRequest, PairResponse, UploadState } from '@almirah/shared';
import { afterEach } from 'vitest';
import { createApp, type App } from '../app.js';
import { openDatabase, type Db } from '../db/database.js';
import type { ThumbnailGenerator } from '../thumbs/thumbnailGenerator.js';
import type { ServerStateSnapshot } from '../runtime/pauseController.js';

export const T0 = Date.parse('2024-06-15T12:00:00Z');
export const GB = 1024 ** 3;

/** Deterministic, non-repeating-looking bytes so a wrong offset or truncation changes the content. */
export function bytes(length: number, seed = 1): Buffer {
  const buf = Buffer.allocUnsafe(length);
  for (let i = 0; i < length; i++) buf[i] = (i * 31 + (i >> 8) * 7 + seed) & 0xff;
  return buf;
}

export const CREATE_DEFAULTS: CreateUploadRequest = {
  assetKey: 'asset-1',
  name: 'photo.jpg',
  size: 10,
  mime: 'image/jpeg',
  takenAt: '2023-03-15T12:00:00Z',
  modifiedAt: '2023-03-15T12:00:00Z',
  phonePath: 'DCIM/Camera/photo.jpg',
};

export interface Harness {
  app: App;
  root: string;
  /** Mutable fakes: assign to change the clock, the pause state or the free space. */
  clock: { ms: number };
  state: { value: ServerStateSnapshot };
  free: { bytes: number };
  /** The first paired device. */
  token: string;
  deviceId: string;
  /** Pair another device (new code each time). */
  pairDevice(name?: string, deviceId?: string): Promise<PairResponse>;
  call(method: 'GET' | 'POST' | 'PUT', url: string, opts?: CallOpts): Promise<Response>;
  create(over?: Partial<CreateUploadRequest>, token?: string): Promise<Response>;
  put(id: string, offset: number | string, body?: Buffer | Readable, token?: string): Promise<Response>;
  /** Create (or re-create) an upload and return its state JSON. */
  createState(over?: Partial<CreateUploadRequest>, token?: string): Promise<UploadState>;
  /** Create, then send `data` in `chunk`-sized PUTs. Returns the final state. */
  uploadAll(data: Buffer, over?: Partial<CreateUploadRequest>, chunk?: number): Promise<UploadState>;
  /** Close and reopen the app on the same root (a process restart). */
  restart(): Promise<App>;
}

export interface CallOpts {
  token?: string | null;
  headers?: Record<string, string>;
  payload?: string | Buffer | Readable | object;
}

export interface Response {
  status: number;
  headers: Record<string, unknown>;
  body: any; // eslint-disable-line @typescript-eslint/no-explicit-any -- test convenience: parsed JSON
}

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

/** A fresh temp folder; the backup root is a not-yet-existing child so ensureRoot is exercised. */
export function tempRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), 'almirah-test-'));
  cleanups.push(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  return join(dir, 'backup');
}

/** Make the root's parent exist without creating the root (for tests that build the folder themselves). */
export function ensureParent(root: string): void {
  mkdirSync(join(root, '..'), { recursive: true });
}

/** A real SQLite file in a temp folder, closed before the folder is removed. Reopen with `openTempDb(file)`. */
export function openTempDb(file?: string): { db: Db; file: string } {
  let path = file;
  if (path === undefined) {
    const root = tempRoot();
    ensureParent(root);
    path = join(root, '..', 'test.db');
  }
  const db = openDatabase(path);
  cleanups.push(() => {
    if (db.open) db.close();
  });
  return { db, file: path };
}

export async function makeHarness(
  existingRoot?: string,
  extra: { thumbnails?: ThumbnailGenerator } = {},
): Promise<Harness> {
  const root = existingRoot ?? tempRoot();
  const clock = { ms: T0 };
  const state = { value: { state: 'running', pausedUntil: null } as ServerStateSnapshot };
  const free = { bytes: 100 * GB };
  const open = () =>
    createApp({
      root,
      now: () => new Date(clock.ms),
      freeBytes: () => Promise.resolve(free.bytes),
      serverState: () => state.value,
      pairingTarget: () => Promise.resolve({ host: '192.168.1.50', port: 47322 }),
      ...(extra.thumbnails === undefined ? {} : { thumbnails: extra.thumbnails }),
    });
  const h = { root, clock, state, free } as Harness;
  h.app = await open();
  cleanups.push(() => h.app.close().catch(() => undefined));

  h.call = async (method, url, opts = {}) => {
    const token = opts.token === undefined ? h.token : opts.token;
    const res = await h.app.server.inject({
      method,
      url,
      headers: {
        // string payloads are JSON text unless the caller overrides the content type
        ...(typeof opts.payload === 'string' ? { 'content-type': 'application/json' } : {}),
        ...(token === null ? {} : { authorization: `Bearer ${token}` }),
        ...opts.headers,
      },
      ...(opts.payload === undefined ? {} : { payload: opts.payload }),
    });
    let body: unknown;
    try {
      body = res.body === '' ? undefined : JSON.parse(res.body);
    } catch {
      body = res.body;
    }
    return { status: res.statusCode, headers: res.headers, body };
  };
  h.pairDevice = async (deviceName = 'Test Phone', deviceId) => {
    const code = h.app.pairing.issueCode();
    const res = await h.call('POST', '/pair', {
      token: null,
      payload: { code, deviceName, ...(deviceId === undefined ? {} : { deviceId }) },
    });
    if (res.status !== 200) throw new Error(`pairing failed: ${res.status}`);
    return res.body as PairResponse;
  };
  const first = await h.pairDevice();
  h.token = first.token;
  h.deviceId = first.deviceId;

  h.create = (over = {}, token) =>
    h.call('POST', '/uploads', {
      ...(token === undefined ? {} : { token }),
      payload: { ...CREATE_DEFAULTS, ...over },
    });
  h.put = (id, offset, body, token) =>
    h.call('PUT', `/uploads/${id}`, {
      ...(token === undefined ? {} : { token }),
      headers: { 'content-type': 'application/octet-stream', 'upload-offset': String(offset) },
      payload: body ?? Buffer.alloc(0),
    });
  h.createState = async (over, token) => {
    const res = await h.create(over, token);
    if (res.status !== 200) throw new Error(`create failed: ${res.status} ${JSON.stringify(res.body)}`);
    return res.body as UploadState;
  };
  h.uploadAll = async (data, over = {}, chunk = data.length) => {
    let state = await h.createState({ size: data.length, ...over });
    for (let off = state.received; off < data.length; off += chunk) {
      const res = await h.put(state.uploadId, off, data.subarray(off, off + chunk));
      if (res.status !== 200) throw new Error(`put failed: ${res.status} ${JSON.stringify(res.body)}`);
      state = res.body as UploadState;
    }
    return state;
  };
  h.restart = async () => {
    await h.app.close();
    h.app = await open();
    return h.app;
  };
  return h;
}

export function fileRows(
  h: Harness,
): Array<{ id: number; stored_path: string; original_name: string; sha256: string }> {
  return h.app.db
    .prepare('SELECT id, stored_path, original_name, sha256 FROM files ORDER BY id')
    .all() as never;
}
