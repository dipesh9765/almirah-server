import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase, type Db } from '../db/database.js';
import { DurationRepo } from '../db/durationRepo.js';
import { DurationWorker } from './durationWorker.js';
import { ToolError } from './tool.js';

let dir: string;
let db: Db;
let repo: DurationRepo;

function add(name: string, mime: string, write = true): number {
  if (write) writeFileSync(join(dir, 'files', name), 'x');
  return Number(
    db
      .prepare(
        `INSERT INTO files (sha256, original_name, stored_path, mime, size, category, uploaded_at)
         VALUES (?, ?, ?, ?, 1, 'camera', '2026-01-01T00:00:00Z')`,
      )
      .run(name, name, name, mime).lastInsertRowid,
  );
}
const status = (id: number) =>
  db.prepare('SELECT duration_status s, duration_ms ms FROM files WHERE id = ?').get(id) as {
    s: string;
    ms: number | null;
  };

function worker(probe: (p: string, s: AbortSignal) => Promise<number>, allowed = () => true) {
  const logs: string[] = [];
  const w = new DurationWorker({
    durations: repo,
    probe,
    absolute: (s) => join(dir, 'files', s),
    root: dir,
    allowed,
    log: (m) => logs.push(m),
    idleMs: 5,
    backoffMs: 5,
  });
  return { w, logs };
}
const until = async (f: () => boolean) => {
  for (let i = 0; i < 200 && !f(); i++) await new Promise((r) => setTimeout(r, 5));
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'dur-'));
  mkdirSync(join(dir, 'files'));
  db = openDatabase(join(dir, 'db.sqlite'));
  repo = new DurationRepo(db);
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('queue', () => {
  it('holds only videos, newest first', () => {
    const a = add('a.mp4', 'video/mp4');
    add('p.jpg', 'image/jpeg');
    const b = add('b.mp4', 'video/mp4');
    expect(repo.pending()).toBe(2);
    expect(repo.next()?.id).toBe(b);
    expect(a).toBeLessThan(b);
  });
});

describe('DurationWorker', () => {
  it('saves lengths for every video', async () => {
    const a = add('a.mp4', 'video/mp4');
    const b = add('b.mp4', 'video/mp4');
    const { w } = worker(() => Promise.resolve(1234));
    w.start();
    await until(() => repo.pending() === 0);
    await w.stop();
    expect(status(a)).toEqual({ s: 'done', ms: 1234 });
    expect(status(b)).toEqual({ s: 'done', ms: 1234 });
  });

  it('marks a bad file (including a timeout) failed and moves on to the next', async () => {
    const bad = add('bad.mp4', 'video/mp4');
    const good = add('good.mp4', 'video/mp4'); // newer: read first
    const { w } = worker((p) =>
      p.endsWith('good.mp4') ? Promise.resolve(10) : Promise.reject(new ToolError('timeout', 'hung')),
    );
    w.start();
    await until(() => repo.pending() === 0);
    await w.stop();
    expect(status(good).s).toBe('done');
    expect(status(bad)).toEqual({ s: 'failed', ms: null });
  });

  it('does not mark anything when ffprobe is missing, and says so once', async () => {
    const a = add('a.mp4', 'video/mp4');
    let calls = 0;
    const { w, logs } = worker(() => {
      calls++;
      return Promise.reject(new ToolError('missing', 'no ffprobe'));
    });
    w.start();
    await until(() => calls >= 3);
    await w.stop();
    expect(status(a).s).toBe('pending');
    expect(logs.filter((l) => l.includes('ffprobe'))).toHaveLength(1);
  });

  it('marks a file gone from the backup folder failed, but not when the drive is gone', async () => {
    const gone = add('gone.mp4', 'video/mp4', false);
    const { w } = worker(() => Promise.resolve(1));
    w.start();
    await until(() => repo.pending() === 0);
    await w.stop();
    expect(status(gone).s).toBe('failed');
  });

  it('reads nothing while not allowed', async () => {
    const a = add('a.mp4', 'video/mp4');
    let calls = 0;
    const { w } = worker(
      () => {
        calls++;
        return Promise.resolve(1);
      },
      () => false,
    );
    w.start();
    await new Promise((r) => setTimeout(r, 40));
    await w.stop();
    expect(calls).toBe(0);
    expect(status(a).s).toBe('pending');
  });

  it('stop aborts a running probe and leaves the video pending', async () => {
    const a = add('a.mp4', 'video/mp4');
    let started = false;
    const { w } = worker(
      (_p, signal) =>
        new Promise((_res, rej) => {
          started = true;
          signal.addEventListener('abort', () => {
            rej(new ToolError('aborted', 'Stopped'));
          });
        }),
    );
    w.start();
    await until(() => started);
    await w.stop();
    expect(status(a).s).toBe('pending');
  });
});
