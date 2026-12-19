import { describe, expect, it } from 'vitest';
import { ffprobeNextTo, parseDurationMs } from './ffprobe.js';

describe('parseDurationMs', () => {
  it.each([
    ['25.043000\n', 25_043],
    ['0.5', 500],
    ['3', 3000],
  ])('%j -> %i', (out, ms) => {
    expect(parseDurationMs(out)).toBe(ms);
  });
  it.each(['', 'N/A', '-1', 'NaN', 'Infinity', '1e5', '25.0\nextra', '99999999'])('rejects %j', (out) => {
    expect(parseDurationMs(out)).toBeNull();
  });
});

describe('ffprobeNextTo', () => {
  it('swaps the program name and keeps the folder', () => {
    expect(ffprobeNextTo('ffmpeg')).toBe('ffprobe');
    expect(ffprobeNextTo('my-ffmpeg')).toBe('ffprobe');
    expect(ffprobeNextTo('C:\\tools\\ff.exe')).toBe('ffprobe');
    expect(ffprobeNextTo('C:\\tools\\bin\\ffmpeg.exe')).toBe('C:\\tools\\bin\\ffprobe.exe');
  });
});
