import { describe, expect, it } from 'vitest';
import type { TrayTone } from '../runtime/trayView.js';
import { trayIcon } from './trayIcon.js';

interface Decoded {
  size: number;
  /** BGRA at (x, y), top row first. */
  px: (x: number, y: number) => number[];
}

function decode(base64: string): Decoded[] {
  const buf = Buffer.from(base64, 'base64');
  expect(buf.readUInt16LE(0)).toBe(0);
  expect(buf.readUInt16LE(2)).toBe(1);
  const count = buf.readUInt16LE(4);
  return Array.from({ length: count }, (_, i) => {
    const e = 6 + 16 * i;
    const size = buf.readUInt8(e);
    const bytes = buf.readUInt32LE(e + 8);
    const offset = buf.readUInt32LE(e + 12);
    expect(buf.readUInt16LE(e + 6)).toBe(32);
    expect(buf.readUInt32LE(offset)).toBe(40);
    expect(buf.readInt32LE(offset + 4)).toBe(size);
    expect(buf.readInt32LE(offset + 8)).toBe(size * 2);
    expect(offset + bytes).toBeLessThanOrEqual(buf.length);
    expect(bytes).toBe(40 + size * size * 4 + Math.ceil(size / 32) * 4 * size);
    const px = (x: number, y: number) => {
      const p = offset + 40 + ((size - 1 - y) * size + x) * 4;
      return [...buf.subarray(p, p + 4)];
    };
    return { size, px };
  });
}

describe('trayIcon', () => {
  it('is a valid ICO with every tray size, back to back', () => {
    const images = decode(trayIcon('running'));
    expect(images.map((i) => i.size)).toEqual([16, 20, 24, 32]);
    const buf = Buffer.from(trayIcon('running'), 'base64');
    const end = 6 + 16 * 3;
    expect(buf.readUInt32LE(end + 8) + buf.readUInt32LE(end + 12)).toBe(buf.length);
  });

  it.each<[TrayTone, number[]]>([
    ['running', [67, 160, 46]],
    ['paused', [140, 140, 140]],
    ['busy', [20, 150, 214]],
    ['error', [50, 50, 200]],
  ])('%s: the status dot has the tone colour and is opaque', (tone, bgr) => {
    for (const { size, px } of decode(trayIcon(tone))) {
      const c = Math.round(size * 0.75);
      expect(px(c, c)).toEqual([...bgr, 255]);
    }
  });

  it('corners are transparent, the cupboard body is opaque', () => {
    for (const { size, px } of decode(trayIcon('running'))) {
      expect(px(size - 1, 0)[3]).toBe(0);
      expect(px(0, size - 1)[3]).toBe(0);
      expect(px(Math.floor(size * 0.25), Math.floor(size * 0.2))[3]).toBe(255);
    }
  });

  it('only the dot differs between tones', () => {
    const a = decode(trayIcon('running'));
    const b = decode(trayIcon('error'));
    const size = 32;
    const ia = a.find((i) => i.size === size);
    const ib = b.find((i) => i.size === size);
    expect(ia && ib).toBeTruthy();
    expect(ia?.px(8, 8)).toEqual(ib?.px(8, 8));
    expect(ia?.px(24, 24)).not.toEqual(ib?.px(24, 24));
  });
});
