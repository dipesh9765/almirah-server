import { readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { openTempDb } from '../testing/harness.js';
import { backupDatabase } from './backup.js';

const day = (d: number) => new Date(2026, 0, d, 12);
const setup = () => {
  const { db, file } = openTempDb();
  return { db, dir: join(dirname(file), 'backups') };
};

describe('backupDatabase', () => {
  it('writes a readable copy with the data, once per day', async () => {
    const { db, dir } = setup();
    db.prepare("INSERT INTO settings (key, value) VALUES ('k', 'v')").run();
    expect(await backupDatabase(db, dir, day(1))).toBe(true);
    expect(await backupDatabase(db, dir, day(1))).toBe(false);
    expect(readdirSync(dir)).toEqual(['index-2026-01-01.sqlite']);
    const copy = new Database(join(dir, 'index-2026-01-01.sqlite'), { readonly: true });
    expect(copy.prepare("SELECT value FROM settings WHERE key = 'k'").pluck().get()).toBe('v');
    copy.close();
  });
  it('keeps the newest seven and leaves other files alone', async () => {
    const { db, dir } = setup();
    await backupDatabase(db, dir, day(1));
    writeFileSync(join(dir, 'my-own-copy.sqlite'), 'x');
    for (let d = 2; d <= 9; d++) await backupDatabase(db, dir, day(d));
    const names = readdirSync(dir).sort();
    expect(names).toContain('my-own-copy.sqlite');
    expect(names.filter((n) => n.startsWith('index-'))).toEqual(
      [3, 4, 5, 6, 7, 8, 9].map((d) => `index-2026-01-0${String(d)}.sqlite`),
    );
  });
  it('replaces a half-written copy left by a crash', async () => {
    const { db, dir } = setup();
    await backupDatabase(db, dir, day(1));
    writeFileSync(join(dir, 'index-2026-01-02.sqlite.partial'), 'garbage');
    expect(await backupDatabase(db, dir, day(2))).toBe(true);
    expect(readdirSync(dir).filter((n) => n.endsWith('.partial'))).toEqual([]);
  });
  it('keeps the older copies when the database has suddenly lost most of its files', async () => {
    const { db, dir } = setup();
    const add = db.prepare(
      `INSERT INTO files (sha256, original_name, stored_path, mime, size, category, uploaded_at)
       VALUES (?, 'a', ?, 'image/jpeg', 1, 'camera', '2026-01-01T00:00:00.000Z')`,
    );
    for (let i = 0; i < 10; i++) add.run(String(i), String(i));
    for (let d = 1; d <= 7; d++) await backupDatabase(db, dir, day(d));
    db.prepare('DELETE FROM files').run();
    await backupDatabase(db, dir, day(8));
    expect(readdirSync(dir).filter((n) => n.startsWith('index-'))).toHaveLength(8);
  });
  it('removes partial files left from earlier days', async () => {
    const { db, dir } = setup();
    await backupDatabase(db, dir, day(1));
    writeFileSync(join(dir, 'index-2025-12-30.sqlite.partial'), 'junk');
    await backupDatabase(db, dir, day(2));
    expect(readdirSync(dir).filter((n) => n.includes('partial'))).toEqual([]);
  });
});
