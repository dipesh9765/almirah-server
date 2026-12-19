import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ensureParent, tempRoot } from '../testing/harness.js';
import { BackupDriveMissingError, StorageLayout } from './layout.js';

describe('StorageLayout', () => {
  it('ensureRoot creates the tree and marker, and is idempotent', () => {
    const root = tempRoot();
    ensureParent(root);
    const layout = new StorageLayout(root);
    layout.ensureRoot();
    for (const d of [layout.originals, layout.tmp, layout.logs, join(root, 'db')])
      expect(existsSync(d)).toBe(true);
    const marker = join(root, '.almirah-root');
    expect(existsSync(marker)).toBe(true);
    writeFileSync(marker, 'custom');
    layout.ensureRoot();
    expect(readFileSync(marker, 'utf8')).toBe('custom');
  });

  it('throws BackupDriveMissingError when the root and its parent are missing, creating nothing', () => {
    const root = join(tempRoot(), 'nested', 'root'); // parent "nested" does not exist
    ensureParent(join(root, '..', '..')); // temp dir exists, nested does not
    expect(() => {
      new StorageLayout(root).ensureRoot();
    }).toThrow(BackupDriveMissingError);
    expect(existsSync(join(root, '..'))).toBe(false);
  });

  it('accepts an existing root whose contents were emptied', () => {
    const root = tempRoot();
    mkdirSync(root, { recursive: true });
    expect(() => {
      new StorageLayout(root).ensureRoot();
    }).not.toThrow();
  });

  it('converts between stored (forward-slash) and absolute paths', () => {
    const layout = new StorageLayout(tempRoot());
    const abs = layout.absolute('originals/2024/06/फोटो.jpg');
    expect(abs).toBe(join(layout.root, 'originals', '2024', '06', 'फोटो.jpg'));
    expect(layout.stored(abs)).toBe('originals/2024/06/फोटो.jpg');
  });

  it('monthFolder zero-pads the month', () => {
    const layout = new StorageLayout(tempRoot());
    expect(layout.monthFolder(new Date(2023, 0, 5))).toBe(join(layout.originals, '2023', '01'));
    expect(layout.monthFolder(new Date(2023, 11, 31))).toBe(join(layout.originals, '2023', '12'));
  });
});
