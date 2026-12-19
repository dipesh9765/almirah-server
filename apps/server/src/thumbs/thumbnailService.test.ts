import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { tempRoot } from '../testing/harness.js';
import { ThumbnailError, type ThumbnailGenerator } from './thumbnailGenerator.js';
import { ThumbnailService } from './thumbnailService.js';

/** Let pending promise callbacks and fs callbacks run until `cond` holds (no timers, no sleeps). */
async function until(cond: () => boolean): Promise<void> {
  for (let i = 0; i < 1000 && !cond(); i++) await new Promise((r) => setImmediate(r));
  if (!cond()) throw new Error('condition never became true');
}

const sha = (n: number) => n.toString(16).padStart(64, '0');

class FakeGenerator implements ThumbnailGenerator {
  calls: string[] = [];
  active = 0;
  maxActive = 0;
  /** When set, generate() waits for this before finishing. */
  gate: Promise<void> | null = null;
  fail: ThumbnailError | Error | null = null;
  /** Fail only for sources ending with this name. */
  failOnly: string | null = null;
  supports = (mime: string) => mime.startsWith('image/');
  async generate(source: string, _mime: string, dest: string): Promise<void> {
    this.calls.push(source);
    this.active++;
    this.maxActive = Math.max(this.maxActive, this.active);
    try {
      if (this.gate) await this.gate;
      if (this.fail && (this.failOnly === null || source.endsWith(this.failOnly))) throw this.fail;
      writeFileSync(dest, 'JPEG');
    } finally {
      this.active--;
    }
  }
}

function setup(opts: { concurrency?: number; maxQueue?: number } = {}) {
  const dir = tempRoot();
  const generator = new FakeGenerator();
  const service = new ThumbnailService({ dir, generator, ...opts });
  // Originals must exist: a missing one is reported as a transient failure.
  const origins = join(dir, '..', 'originals');
  mkdirSync(origins, { recursive: true });
  const src = (n: number, mime = 'image/jpeg') => {
    const path = join(origins, String(n));
    writeFileSync(path, 'x');
    return { sha256: sha(n), path, mime };
  };
  return { dir, generator, service, src };
}

describe('ThumbnailService', () => {
  it('generates once, caches under <sha[0:2]>/<sha>.jpg, and reuses the cache', async () => {
    const { dir, generator, service, src } = setup();
    const path = await service.get(src(0xab));
    expect(path).toBe(join(dir, '00', `${sha(0xab)}.jpg`));
    expect(existsSync(path ?? '')).toBe(true);
    expect(await service.get(src(0xab))).toBe(path);
    expect(generator.calls).toHaveLength(1);
    expect(readdirSync(join(dir, '00')).filter((f) => f.endsWith('.tmp.jpg'))).toEqual([]);
  });
  it('concurrent requests for one file share one generate', async () => {
    const { generator, service, src } = setup();
    let release!: () => void;
    generator.gate = new Promise((r) => (release = r));
    const all = [service.get(src(1)), service.get(src(1)), service.get(src(1))];
    await until(() => generator.active === 1);
    release();
    const paths = await Promise.all(all);
    expect(new Set(paths).size).toBe(1);
    expect(generator.calls).toHaveLength(1);
  });
  it('never runs more than the cap at once, and finishes every request (default cap is 2)', async () => {
    for (const cap of [undefined, 2, 3]) {
      const { generator, service, src } = setup(cap === undefined ? {} : { concurrency: cap });
      const expected = cap ?? 2;
      let release!: () => void;
      generator.gate = new Promise((r) => (release = r));
      const all = Array.from({ length: 6 }, (_, i) => service.get(src(i + 1)));
      await until(() => generator.active === expected);
      await new Promise((r) => setImmediate(r)); // give an over-eager implementation the chance to exceed the cap
      expect(generator.active).toBe(expected);
      release();
      const paths = await Promise.all(all);
      expect(paths.every((p) => p !== null && existsSync(p))).toBe(true);
      expect(generator.maxActive).toBe(expected);
      expect(generator.calls).toHaveLength(6);
    }
  });
  it('a failing job releases its slot so queued jobs still run', async () => {
    const { generator, service, src } = setup({ concurrency: 1 });
    generator.fail = new Error('boom');
    generator.failOnly = '1';
    const first = service.get(src(1));
    const second = service.get(src(2));
    await expect(first).rejects.toThrow('boom');
    expect(await second).not.toBeNull();
  });
  it('permanent failure writes .none, returns null, and is not retried', async () => {
    const { dir, generator, service, src } = setup();
    generator.fail = new ThumbnailError('corrupt', true);
    expect(await service.get(src(5))).toBeNull();
    expect(existsSync(join(dir, '00', `${sha(5)}.none`))).toBe(true);
    expect(readdirSync(join(dir, '00')).filter((f) => f.endsWith('.tmp.jpg'))).toEqual([]);
    expect(await service.get(src(5))).toBeNull();
    expect(generator.calls).toHaveLength(1);
  });
  it('transient failure rejects, leaves no marker, and is retried', async () => {
    const { dir, generator, service, src } = setup();
    generator.fail = new ThumbnailError('no ffmpeg', false);
    await expect(service.get(src(6))).rejects.toThrow('no ffmpeg');
    expect(existsSync(join(dir, '00', `${sha(6)}.none`))).toBe(false);
    generator.fail = null;
    expect(await service.get(src(6))).not.toBeNull();
    expect(generator.calls).toHaveLength(2);
  });
  it('unsupported mime returns null without calling the generator', async () => {
    const { generator, service, src } = setup();
    expect(await service.get(src(7, 'application/pdf'))).toBeNull();
    expect(generator.calls).toEqual([]);
  });
  it('a missing original is a transient failure: no marker, and works once it is back', async () => {
    const { dir, generator, service, src } = setup();
    const s = src(9);
    rmSync(s.path);
    await expect(service.get(s)).rejects.toMatchObject({ permanent: false });
    expect(existsSync(join(dir, '00', `${sha(9)}.none`))).toBe(false);
    expect(generator.calls).toEqual([]);
    writeFileSync(s.path, 'x');
    expect(await service.get(s)).not.toBeNull();
  });
  it('requests beyond maxQueue are turned away as non-permanent Busy; queued ones still finish', async () => {
    const { generator, service, src } = setup({ concurrency: 1, maxQueue: 1 });
    let release!: () => void;
    generator.gate = new Promise((r) => (release = r));
    const running = service.get(src(1));
    await until(() => generator.active === 1);
    const queued = service.get(src(2));
    const turnedAway = service.get(src(3));
    await expect(turnedAway).rejects.toMatchObject({ message: 'Busy', permanent: false });
    release();
    expect(await running).not.toBeNull();
    expect(await queued).not.toBeNull();
    expect(generator.calls).toHaveLength(2);
  });
  it('a request cancelled before its turn never calls the generator and is not remembered', async () => {
    const { generator, service, src } = setup({ concurrency: 1 });
    let release!: () => void;
    generator.gate = new Promise((r) => (release = r));
    const running = service.get(src(1));
    await until(() => generator.active === 1);
    let gone = false;
    const queued = service.get(src(2), () => gone);
    await new Promise((r) => setImmediate(r)); // let it reach the queue
    gone = true;
    release();
    await running;
    await expect(queued).rejects.toMatchObject({ message: 'Cancelled', permanent: false });
    expect(generator.calls).toHaveLength(1);
    generator.gate = null;
    expect(await service.get(src(2))).not.toBeNull();
  });
  it('removeLeftovers deletes crash temp files only', () => {
    const { dir, service } = setup();
    mkdirSync(join(dir, 'ab'), { recursive: true });
    writeFileSync(join(dir, 'ab', 'x.tmp.jpg'), 'half');
    writeFileSync(join(dir, 'ab', `${sha(1)}.jpg`), 'ok');
    writeFileSync(join(dir, 'stray.txt'), 'file at top level is ignored');
    service.removeLeftovers();
    expect(readdirSync(join(dir, 'ab'))).toEqual([`${sha(1)}.jpg`]);
    expect(existsSync(join(dir, 'stray.txt'))).toBe(true);
  });
  it('removeLeftovers on a missing folder is a no-op', () => {
    const { service } = setup();
    expect(() => {
      service.removeLeftovers();
    }).not.toThrow();
  });
});
