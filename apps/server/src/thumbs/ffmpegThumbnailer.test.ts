import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { tempRoot } from '../testing/harness.js';
import { FfmpegThumbnailer } from './ffmpegThumbnailer.js';
import { THUMB_SIZE, ThumbnailError } from './thumbnailGenerator.js';

const HAS_FFMPEG = spawnSync('ffmpeg', ['-version']).status === 0;

/** Width and height from the first SOF marker of a JPEG. */
function jpegSize(file: string): { w: number; h: number } {
  const b = readFileSync(file);
  expect(b[0]).toBe(0xff);
  expect(b[1]).toBe(0xd8);
  for (let i = 2; i < b.length - 9;) {
    if (b[i] !== 0xff) throw new Error('bad marker');
    const marker = b[i + 1] ?? 0;
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
      return { h: b.readUInt16BE(i + 5), w: b.readUInt16BE(i + 7) };
    i += 2 + b.readUInt16BE(i + 2);
  }
  throw new Error('no SOF');
}

describe.skipIf(!HAS_FFMPEG)('FfmpegThumbnailer (real ffmpeg)', () => {
  const t = new FfmpegThumbnailer('ffmpeg');
  let dir = '';
  const make = (name: string, args: string[]) => {
    const out = join(dir, name);
    const r = spawnSync('ffmpeg', ['-v', 'error', '-y', ...args, out]);
    if (r.status !== 0) throw new Error(`fixture failed: ${r.stderr.toString()}`);
    return out;
  };
  beforeEach(() => {
    dir = join(tempRoot(), '..', 'media');
    mkdirSync(dir, { recursive: true });
  });

  it('supports image/* and video/* only', () => {
    expect(t.supports('image/heic')).toBe(true);
    expect(t.supports('video/mp4')).toBe(true);
    expect(t.supports('application/pdf')).toBe(false);
    expect(t.supports('')).toBe(false);
  });
  it('image: JPEG with the long side scaled to 320, aspect kept', async () => {
    const src = make('wide.png', ['-f', 'lavfi', '-i', 'color=c=red:s=1280x640', '-frames:v', '1']);
    const dest = join(dir, 'wide.jpg');
    await t.generate(src, 'image/png', dest);
    expect(jpegSize(dest)).toEqual({ w: THUMB_SIZE, h: THUMB_SIZE / 2 });
  });
  it('image: a tall one scales by height', async () => {
    const src = make('tall.png', ['-f', 'lavfi', '-i', 'color=c=blue:s=200x800', '-frames:v', '1']);
    const dest = join(dir, 'tall.jpg');
    await t.generate(src, 'image/png', dest);
    expect(jpegSize(dest)).toEqual({ w: 80, h: THUMB_SIZE });
  });
  it('video: a frame from a clip longer than 1 s', async () => {
    const src = make('long.mp4', ['-f', 'lavfi', '-i', 'testsrc=d=3:s=640x360:r=10', '-c:v', 'mpeg4']);
    const dest = join(dir, 'long.jpg');
    await t.generate(src, 'video/mp4', dest);
    expect(jpegSize(dest)).toEqual({ w: THUMB_SIZE, h: 180 });
  });
  it('video: a clip shorter than 1 s falls back to the first frame', async () => {
    const src = make('short.mp4', ['-f', 'lavfi', '-i', 'testsrc=d=0.4:s=640x360:r=10', '-c:v', 'mpeg4']);
    const dest = join(dir, 'short.jpg');
    await t.generate(src, 'video/mp4', dest);
    expect(jpegSize(dest).w).toBe(THUMB_SIZE);
  });
  it('a corrupt file is a permanent ThumbnailError and leaves no output', async () => {
    const src = join(dir, 'corrupt.jpg');
    writeFileSync(src, Buffer.from('this is not an image at all'));
    const dest = join(dir, 'corrupt-out.jpg');
    const err = await t.generate(src, 'image/jpeg', dest).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ThumbnailError);
    expect((err as ThumbnailError).permanent).toBe(true);
    expect(existsSync(dest)).toBe(false);
  });
  it('a corrupt video is permanent too', async () => {
    const src = join(dir, 'corrupt.mp4');
    writeFileSync(src, Buffer.alloc(2048, 7));
    const err = await t.generate(src, 'video/mp4', join(dir, 'cv.jpg')).catch((e: unknown) => e);
    expect(err).toMatchObject({ name: 'ThumbnailError', permanent: true });
  });
  it('a zero-byte file is permanent', async () => {
    const src = join(dir, 'zero.png');
    writeFileSync(src, '');
    await expect(t.generate(src, 'image/png', join(dir, 'z.jpg'))).rejects.toMatchObject({ permanent: true });
  });
  it('a file name with spaces and Devanagari works', async () => {
    const src = make('मेरी फोटो.png', ['-f', 'lavfi', '-i', 'color=c=green:s=400x400', '-frames:v', '1']);
    const dest = join(dir, 'हिंदी out.jpg');
    await t.generate(src, 'image/png', dest);
    expect(jpegSize(dest)).toEqual({ w: THUMB_SIZE, h: THUMB_SIZE });
  });
});

describe('FfmpegThumbnailer without ffmpeg', () => {
  it('a missing binary is a non-permanent ThumbnailError (so it is retried, not remembered)', async () => {
    const t = new FfmpegThumbnailer(join(tempRoot(), 'no-such-ffmpeg'));
    for (const mime of ['image/jpeg', 'video/mp4']) {
      const err = await t.generate('whatever', mime, 'out.jpg').catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ThumbnailError);
      expect((err as ThumbnailError).permanent).toBe(false);
    }
  });
});
