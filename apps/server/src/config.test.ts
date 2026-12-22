import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_PORT } from '@almirah/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { configPath, loadConfig } from './config.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function file(content: string): string {
  const d = mkdtempSync(join(tmpdir(), 'almirah-cfg-'));
  dirs.push(d);
  const p = join(d, 'config.json');
  writeFileSync(p, content);
  return p;
}
const missing = () => join(mkdtempSync(join(tmpdir(), 'almirah-cfg-')), 'nope.json');

describe('loadConfig', () => {
  it('missing file gives all defaults', () => {
    const p = missing();
    dirs.push(join(p, '..'));
    expect(loadConfig(p)).toEqual({
      root: 'D:\\Almirah',
      port: DEFAULT_PORT,
      autoPause: {
        sampleSeconds: 10,
        enterRamPercent: 90,
        enterCpuPercent: 80,
        enterSamples: 3,
        exitRamPercent: 85,
        exitCpuPercent: 50,
        exitSamples: 6,
      },
      tools: {
        ffmpeg: 'ffmpeg',
        tesseract: 'C:\\Program Files\\Tesseract-OCR\\tesseract.exe',
        cloudflared: 'cloudflared',
      },
    });
  });
  it('pause and resume levels can be set, with 90% RAM as the default way to pause', () => {
    expect(loadConfig(file('{}')).autoPause).toMatchObject({ enterRamPercent: 90, exitRamPercent: 85 });
    const c = loadConfig(file(JSON.stringify({ autoPause: { enterRamPercent: 95, exitRamPercent: 70 } })));
    expect(c.autoPause).toMatchObject({ enterRamPercent: 95, exitRamPercent: 70, enterCpuPercent: 80 });
  });
  it.each([
    { enterRamPercent: 0 },
    { enterRamPercent: 101 },
    { exitRamPercent: 0 },
    { exitRamPercent: 91 }, // resume level above the default pause level would flap
    { enterRamPercent: 80 }, // below the default resume level
    { exitCpuPercent: 90 },
    { enterFreeBytes: 1 }, // replaced by enterRamPercent
  ])('rejects bad pause levels %j', (autoPause) => {
    expect(() => loadConfig(file(JSON.stringify({ autoPause })))).toThrow(/invalid/);
  });
  it('a fixed internet address needs both its token and an https address', () => {
    const remote = { tunnelToken: 't', publicUrl: 'https://almirah.example.com' };
    expect(loadConfig(file(JSON.stringify({ remote }))).remote).toEqual(remote);
    expect(loadConfig(file('{}')).remote).toBeUndefined();
    for (const bad of [
      { tunnelToken: 't' },
      { publicUrl: remote.publicUrl },
      { ...remote, publicUrl: 'http://almirah.example.com' },
      { ...remote, publicUrl: 'not a url' },
      { ...remote, extra: 1 },
    ]) {
      expect(() => loadConfig(file(JSON.stringify({ remote: bad })))).toThrow(/invalid/);
    }
  });
  it('empty object gives defaults', () => {
    expect(loadConfig(file('{}')).autoPause.enterSamples).toBe(3);
  });
  it('partial autoPause merges with defaults', () => {
    const c = loadConfig(file(JSON.stringify({ root: 'E:\\B', autoPause: { enterSamples: 5 } })));
    expect(c.root).toBe('E:\\B');
    expect(c.autoPause).toMatchObject({ enterSamples: 5, exitSamples: 6, enterCpuPercent: 80 });
  });
  it('unicode root is kept', () => {
    expect(loadConfig(file(JSON.stringify({ root: 'D:\\परिवार\\फोटो' }))).root).toBe('D:\\परिवार\\फोटो');
  });
  it('rejects unknown keys at top level and in autoPause', () => {
    expect(() => loadConfig(file('{"rooot":"x"}'))).toThrow(/invalid/);
    expect(() => loadConfig(file('{"autoPause":{"bogus":1}}'))).toThrow(/invalid/);
  });
  it('rejects bad JSON, naming the file', () => {
    const p = file('{not json');
    expect(() => loadConfig(p)).toThrow(/not valid JSON/);
  });
  it.each([80, 1023, 65536, 4.5, '47321', null])('rejects bad port %s', (port) => {
    expect(() => loadConfig(file(JSON.stringify({ port })))).toThrow(/invalid/);
  });
  it('accepts port boundaries 1024 and 65535', () => {
    expect(loadConfig(file('{"port":1024}')).port).toBe(1024);
    expect(loadConfig(file('{"port":65535}')).port).toBe(65535);
  });
  it('rejects empty root, wrong types, out-of-range thresholds', () => {
    for (const bad of [
      { root: '' },
      { root: 5 },
      { autoPause: { enterCpuPercent: 101 } },
      { autoPause: { enterSamples: 0 } },
      { autoPause: { sampleSeconds: 0 } },
      { autoPause: 'x' },
    ]) {
      expect(() => loadConfig(file(JSON.stringify(bad)))).toThrow();
    }
  });
  it('rethrows non-ENOENT read errors (path is a directory)', () => {
    const d = mkdtempSync(join(tmpdir(), 'almirah-cfg-'));
    dirs.push(d);
    mkdirSync(join(d, 'sub'));
    expect(() => loadConfig(join(d, 'sub'))).toThrow();
  });
});

describe('configPath', () => {
  it('ALMIRAH_CONFIG wins', () => {
    expect(configPath({ ALMIRAH_CONFIG: 'X:\\c.json' }, 'H')).toBe('X:\\c.json');
  });
  it('defaults to ~/.almirah/config.json', () => {
    expect(configPath({}, join('H', 'u'))).toBe(join('H', 'u', '.almirah', 'config.json'));
  });
});
