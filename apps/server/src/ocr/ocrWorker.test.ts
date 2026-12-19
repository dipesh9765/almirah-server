import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { HIGHLIGHT_START, ListFilesResponse } from '@almirah/shared';
import { describe, expect, it, vi } from 'vitest';
import { FilesRepo } from '../db/filesRepo.js';
import { extractDocumentText } from '../documents/extract.js';
import { TextRepo } from '../db/textRepo.js';
import { ToolError, runTool } from '../media/tool.js';
import { StorageLayout } from '../storage/layout.js';
import { makeHarness, tempRoot, type Harness } from '../testing/harness.js';
import type { OcrEngine } from './ocrEngine.js';
import { OcrWorker } from './ocrWorker.js';

const hasFfmpeg = await runTool('ffmpeg', ['-version'], { timeoutMs: 10_000 }).then(
  () => true,
  () => false,
);

let counter = 0;
interface Fix {
  h: Harness;
  texts: TextRepo;
  layout: StorageLayout;
  worker: OcrWorker;
  engineCalls: string[];
  allow: { value: boolean };
  problemLog: unknown[];
  /** Insert a row; writes a real tiny PNG as the original unless `file: false`. */
  add(over?: { category?: 'camera' | 'screenshots'; file?: boolean; name?: string }): Promise<number>;
  /** Write (or replace) the stored original of a row. */
  place(id: number, bytes?: string): Promise<void>;
  rowOf(id: number): { s: string; a: number };
}

async function setup(
  engine: OcrEngine,
  extra: { ffmpeg?: string; backoffMs?: number; root?: string } = {},
): Promise<Fix> {
  const h = await makeHarness();
  const layout = new StorageLayout(h.root);
  const texts = new TextRepo(h.app.db);
  const allow = { value: true };
  const problemLog: unknown[] = [];
  const engineCalls: string[] = [];
  const worker = new OcrWorker({
    texts,
    documentText: extractDocumentText,
    root: extra.root ?? h.root,
    engine: {
      recognize: (img, layoutMode, signal) => {
        engineCalls.push(layoutMode);
        return engine.recognize(img, layoutMode, signal);
      },
    },
    ffmpeg: extra.ffmpeg ?? 'ffmpeg',
    absolute: (s) => layout.absolute(s),
    tempDir: `${tempRoot()}-ocr`,
    allowed: () => allow.value,
    log: (m, e) => problemLog.push([m, e]),
    idleMs: 60_000,
    backoffMs: extra.backoffMs ?? 60_000,
  });
  const pngFile = (path: string) => {
    mkdirSync(dirname(path), { recursive: true });
    return runTool(
      'ffmpeg',
      ['-v', 'error', '-f', 'lavfi', '-i', 'color=white:s=16x16', '-frames:v', '1', '-y', path],
      {
        timeoutMs: 20_000,
      },
    );
  };
  const fix: Fix = {
    h,
    texts,
    layout,
    worker,
    engineCalls,
    allow,
    problemLog,
    async add(over = {}) {
      counter++;
      const stored = `originals/x/img${counter}${over.name ?? ''}.png`;
      if (over.file !== false) await pngFile(layout.absolute(stored));
      return new FilesRepo(h.app.db).insert({
        sha256: counter.toString(16).padStart(64, '0'),
        originalName: `IMG ${counter}${over.name ?? ''}.png`,
        phonePath: null,
        storedPath: stored,
        mime: 'image/png',
        size: 10,
        category: over.category ?? 'screenshots',
        takenAt: null,
        uploadedAt: '2024-06-15T12:00:00.000Z',
        sourceDeviceId: null,
      });
    },
    async place(id, content) {
      const path = layout.absolute(
        h.app.db.prepare('SELECT stored_path FROM files WHERE id = ?').pluck().get(id) as string,
      );
      if (content === undefined) await pngFile(path);
      else {
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, content);
      }
    },
    rowOf: (id) =>
      h.app.db.prepare('SELECT text_status s, text_attempts a FROM files WHERE id = ?').get(id) as never,
  };
  return fix;
}
const f0 = () => tempRoot();
const say = (text: string): OcrEngine => ({ recognize: () => Promise.resolve(text) });

describe.skipIf(!hasFfmpeg)('OcrWorker', { timeout: 60_000 }, () => {
  it('reads the text, saves it, and search finds it with a highlighted snippet', async () => {
    const f = await setup(say('Payment  received\n2025 रक्‍कम'));
    const id = await f.add({ name: 'x' });
    f.worker.start();
    await vi.waitFor(
      () => {
        expect(f.rowOf(id).s).toBe('done');
      },
      { timeout: 20_000 },
    );
    await f.worker.stop();
    const res = ListFilesResponse.parse((await f.h.call('GET', '/files?q=received')).body);
    expect(res.items.map((i) => i.id)).toEqual([id]);
    expect(res.items[0]?.snippet).toContain(HIGHLIGHT_START);
    expect(res.items[0]?.snippet).toContain('Payment received 2025 रक्कम'.slice(0, 8));
    expect(res.textPending).toBe(0);
    expect((await f.h.call('GET', '/files?q=रक्कम')).body.items).toHaveLength(1);
    expect(f.worker.progress()).toEqual({ left: 0, problem: null });
  });
  it('camera photos use auto layout, screenshots block', async () => {
    const f = await setup(say('t'));
    const a = await f.add({ category: 'camera' });
    const b = await f.add({ category: 'screenshots' });
    f.worker.start();
    await vi.waitFor(
      () => {
        expect(f.texts.pending()).toBe(0);
      },
      { timeout: 20_000 },
    );
    await f.worker.stop();
    expect(f.engineCalls).toEqual(['block', 'auto']);
    expect([a, b]).toHaveLength(2);
  });
  it('allowed() false: nothing is processed', async () => {
    const f = await setup(say('t'));
    f.allow.value = false;
    const id = await f.add();
    f.worker.start();
    await f.worker.stop();
    expect(f.engineCalls).toEqual([]);
    expect(f.rowOf(id)).toEqual({ s: 'pending', a: 0 });
  });
  it('stop() during a job aborts it; the file stays pending with the attempt given back', async () => {
    let started!: () => void;
    const running = new Promise<void>((r) => (started = r));
    const f = await setup({
      recognize: (_i, _l, signal) =>
        new Promise((_, reject) => {
          started();
          signal.addEventListener('abort', () => {
            reject(new ToolError('aborted', 'Stopped'));
          });
        }),
    });
    const id = await f.add();
    f.worker.start();
    await running;
    await f.worker.stop();
    expect(f.rowOf(id)).toEqual({ s: 'pending', a: 0 });
    expect(f.worker.progress().left).toBe(1);
  });
  it('a missing original with the backup folder present is marked failed, no attempt, and the queue moves on', async () => {
    const f = await setup(say('hello'));
    const gone = await f.add({ file: false, category: 'screenshots' });
    const ok = await f.add({ category: 'camera' });
    f.worker.start();
    await vi.waitFor(
      () => {
        expect(f.rowOf(ok).s).toBe('done');
      },
      { timeout: 20_000 },
    );
    await f.worker.stop();
    expect(f.rowOf(gone)).toEqual({ s: 'failed', a: 0 });
  });
  it('backup folder missing: problem set, no attempt; the problem clears after a later success', async () => {
    const f = await setup(say('hello'), { backoffMs: 5, root: `${f0()}-nodrive` });
    const id = await f.add({ file: false });
    f.worker.start();
    await vi.waitFor(
      () => {
        expect(f.worker.progress().problem).toMatch(/backup folder/);
      },
      { timeout: 20_000 },
    );
    expect(f.rowOf(id)).toEqual({ s: 'pending', a: 0 });
    expect(f.engineCalls).toEqual([]);
    await f.place(id); // drive plugged back in
    await vi.waitFor(
      () => {
        expect(f.rowOf(id).s).toBe('done');
      },
      { timeout: 20_000 },
    );
    await f.worker.stop();
    expect(f.worker.progress().problem).toBeNull();
  });
  it('engine failures count; after 3 the file is failed and the queue moves on', async () => {
    let calls = 0;
    const f = await setup({
      recognize: (_i, _l, _s) => {
        calls++;
        return Promise.reject(new ToolError('failed', 'bad image'));
      },
    });
    const bad = await f.add({ category: 'screenshots' });
    f.worker.start();
    await vi.waitFor(
      () => {
        expect(f.rowOf(bad).s).toBe('failed');
      },
      { timeout: 20_000 },
    );
    await f.worker.stop();
    expect(calls).toBe(3);
    expect(f.worker.progress().left).toBe(0);
  });
  it('a corrupt image (ffmpeg fails) is counted too, and does not set a laptop problem', async () => {
    const f = await setup(say('t'));
    const id = await f.add({ file: false });
    await f.place(id, 'not an image');
    f.worker.start();
    await vi.waitFor(
      () => {
        expect(f.rowOf(id).s).toBe('failed');
      },
      { timeout: 30_000 },
    );
    await f.worker.stop();
    expect(f.worker.progress().problem).toBeNull();
  });
  it('a missing tool sets a problem and gives the attempt back', async () => {
    const f = await setup(say('t'), { ffmpeg: 'almirah-no-ffmpeg-xyz' });
    const id = await f.add();
    f.worker.start();
    await vi.waitFor(
      () => {
        expect(f.worker.progress().problem).toMatch(/Tesseract and ffmpeg/);
      },
      {
        timeout: 20_000,
      },
    );
    await f.worker.stop();
    expect(f.rowOf(id)).toEqual({ s: 'pending', a: 0 });
  });
});
