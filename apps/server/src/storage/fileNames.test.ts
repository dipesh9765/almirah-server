import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { tempRoot } from '../testing/harness.js';
import { safeFileName, uniquePath } from './fileNames.js';

describe('safeFileName', () => {
  it('keeps a normal name', () => {
    expect(safeFileName('IMG_2024.jpg')).toBe('IMG_2024.jpg');
  });

  it.each(['CON', 'con', 'PRN', 'AUX', 'NUL', 'COM1', 'com9', 'LPT1', 'lpt9'])(
    'prefixes reserved name %s',
    (n) => {
      expect(safeFileName(n)).toBe(`_${n}`);
    },
  );
  it.each(['CON.txt', 'nul.tar.gz', 'COM3.jpg'])('prefixes reserved name with extension %s', (n) => {
    expect(safeFileName(n)).toBe(`_${n}`);
  });
  it('does not prefix names that merely start like a reserved one', () => {
    expect(safeFileName('console.txt')).toBe('console.txt');
    expect(safeFileName('COM10.txt')).toBe('COM10.txt');
    expect(safeFileName('COM0')).toBe('COM0');
  });

  it('strips trailing dots and spaces', () => {
    expect(safeFileName('a.jpg. . ')).toBe('a.jpg');
    expect(safeFileName('a   ')).toBe('a');
    expect(safeFileName('name...')).toBe('name');
  });
  it('reserved name hidden behind trailing dot is still caught', () => {
    expect(safeFileName('CON.')).toBe('_CON');
  });

  it('removes invalid and control characters', () => {
    expect(safeFileName('a<b>c:d"e/f\\g|h?i*j.txt')).toBe('abcdefghij.txt');
    expect(safeFileName('a\u0000b\u001fc\u007fd.txt')).toBe('abcd.txt');
    expect(safeFileName('a\nb\tc.txt')).toBe('abc.txt');
  });
  it('neutralises path traversal', () => {
    for (const evil of ['../../evil.txt', '..\\..\\evil.txt', '/etc/passwd', 'C:\\Windows\\x.dll', '..']) {
      const out = safeFileName(evil);
      expect(out).not.toMatch(/[\\/:]/);
      expect(out).not.toBe('..');
      expect(out.startsWith('.')).toBe(false);
    }
  });

  it('keeps Devanagari and normalises to NFC', () => {
    const nfd = 'क\u0942.jpg'.normalize('NFD');
    expect(safeFileName('फोटो_१.jpg')).toBe('फोटो_१.jpg');
    expect(safeFileName('कृषि दस्तावेज़.pdf')).toBe('कृषि दस्तावेज़.pdf'.normalize('NFC'));
    expect(safeFileName('é'.normalize('NFD'))).toBe('é'.normalize('NFC'));
    expect(safeFileName(nfd)).toBe(nfd.normalize('NFC'));
  });

  it('limits length to 150 code units and keeps the extension', () => {
    const out = safeFileName(`${'a'.repeat(400)}.jpeg`);
    expect(out).toHaveLength(150);
    expect(out.endsWith('.jpeg')).toBe(true);
    expect(safeFileName('a'.repeat(150))).toHaveLength(150);
    const hindi = safeFileName(`${'अ'.repeat(300)}.pdf`);
    expect(hindi.length).toBeLessThanOrEqual(150);
    expect(hindi.endsWith('.pdf')).toBe(true);
  });
  it('does not leave a trailing dot/space when truncating', () => {
    const out = safeFileName(`${'a'.repeat(145)}. . .png`);
    expect(out).not.toMatch(/[. ]$/);
    expect(out.endsWith('.png')).toBe(true);
  });

  it.each(['', '   ', '.', '..', '...', ' . '])(
    'empty or dot-only %j becomes a non-empty, non-dot name',
    (n) => {
      const out = safeFileName(n);
      expect(out.length).toBeGreaterThan(0);
      expect(out.startsWith('.')).toBe(false);
    },
  );
  it('empty becomes "file"', () => {
    expect(safeFileName('')).toBe('file');
  });
  it('hidden-file style names get a prefix', () => {
    expect(safeFileName('.hidden')).toBe('file.hidden');
  });
});

describe('uniquePath', () => {
  it('numbers duplicates before the extension', () => {
    const dir = tempRoot();
    mkdirSync(dir, { recursive: true });
    expect(uniquePath(dir, 'a.jpg')).toBe(join(dir, 'a.jpg'));
    writeFileSync(join(dir, 'a.jpg'), 'x');
    expect(uniquePath(dir, 'a.jpg')).toBe(join(dir, 'a (1).jpg'));
    writeFileSync(join(dir, 'a (1).jpg'), 'x');
    expect(uniquePath(dir, 'a.jpg')).toBe(join(dir, 'a (2).jpg'));
  });
  it('fills no gaps beyond the first free number and handles no extension / unicode', () => {
    const dir = tempRoot();
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'फोटो'), 'x');
    expect(uniquePath(dir, 'फोटो')).toBe(join(dir, 'फोटो (1)'));
    writeFileSync(join(dir, 'a.tar.gz'), 'x');
    expect(uniquePath(dir, 'a.tar.gz')).toBe(join(dir, 'a.tar (1).gz'));
  });
});
