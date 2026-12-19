import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { openTempDb, tempRoot, ensureParent } from '../testing/harness.js';
import { join } from 'node:path';

/** The version-1 schema (files only: the migration touches nothing else). */
const V1 = `CREATE TABLE devices (id TEXT PRIMARY KEY, name TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, paired_at TEXT NOT NULL, last_seen_at TEXT);
CREATE TABLE files (id INTEGER PRIMARY KEY, sha256 TEXT NOT NULL UNIQUE, original_name TEXT NOT NULL, phone_path TEXT,
  stored_path TEXT NOT NULL UNIQUE, mime TEXT NOT NULL, size INTEGER NOT NULL, category TEXT NOT NULL, taken_at TEXT,
  uploaded_at TEXT NOT NULL, source_device_id TEXT REFERENCES devices(id) ON DELETE SET NULL);`;

function makeV1(): string {
  const root = tempRoot();
  ensureParent(root);
  const file = join(root, '..', 'v1.db');
  const old = new Database(file);
  old.exec(V1);
  const ins = old.prepare(
    `INSERT INTO files (sha256, original_name, phone_path, stored_path, mime, size, category, uploaded_at)
     VALUES (?, ?, ?, ?, 'image/jpeg', 1, 'camera', '2024-01-01T00:00:00.000Z')`,
  );
  ins.run('a', 'IMG_2025_beach.jpg', 'DCIM/Camera/IMG_2025_beach.jpg', 'o/a');
  ins.run('b', 'छुट्टी.jpg', null, 'o/b'); // no phone path
  old.pragma('user_version = 1');
  old.close();
  return file;
}

const matching = (db: Database.Database, term: string) =>
  (
    db.prepare('SELECT rowid FROM file_search WHERE file_search MATCH ? ORDER BY rowid').all(`"${term}"`) as {
      rowid: number;
    }[]
  ).map((r) => r.rowid);

describe('migration 2 (favourites + search)', () => {
  it('upgrades a version-1 database with rows and backfills the search index', () => {
    const { db } = openTempDb(makeV1());
    expect(db.pragma('user_version', { simple: true })).toBe(5);
    expect(db.prepare('SELECT count(*) FROM files WHERE favorite = 0').pluck().get()).toBe(2);
    expect(matching(db, 'beach')).toEqual([1]);
    expect(matching(db, 'camera')).toEqual([1]); // via the path column
    expect(matching(db, 'छुट्टी')).toEqual([2]);
    expect(db.prepare('SELECT count(*) FROM file_search').pluck().get()).toBe(2);
  });
  it('triggers keep the index in sync for new and deleted rows', () => {
    const { db } = openTempDb(makeV1());
    db.prepare(
      `INSERT INTO files (sha256, original_name, stored_path, mime, size, category, uploaded_at)
       VALUES ('c', 'newfile.png', 'o/c', 'image/png', 1, 'other', '2024-01-01T00:00:00.000Z')`,
    ).run();
    expect(matching(db, 'newfile')).toEqual([3]);
    db.prepare('DELETE FROM files WHERE id = 1').run();
    expect(matching(db, 'beach')).toEqual([]);
  });
  it('reopening an already migrated database does not re-run or duplicate', () => {
    const file = makeV1();
    openTempDb(file).db.close();
    const { db } = openTempDb(file);
    expect(db.pragma('user_version', { simple: true })).toBe(5);
    expect(db.prepare('SELECT count(*) FROM file_search').pluck().get()).toBe(2);
  });
  it('a fresh database reaches the same version', () => {
    expect(openTempDb().db.pragma('user_version', { simple: true })).toBe(5);
  });
});

describe('migration 4 (video lengths)', () => {
  const insert = (db: Database.Database, sha: string, mime: string) =>
    db
      .prepare(
        `INSERT INTO files (sha256, original_name, stored_path, mime, size, category, uploaded_at)
         VALUES (?, ?, ?, ?, 1, 'camera', '2024-01-01T00:00:00.000Z')`,
      )
      .run(sha, sha, `o/${sha}`, mime);
  const statuses = (db: Database.Database) =>
    db.prepare('SELECT sha256, duration_status s FROM files ORDER BY id').all();

  it('new videos are pending and everything else is na', () => {
    const { db } = openTempDb();
    insert(db, 'v', 'video/mp4');
    insert(db, 'p', 'image/jpeg');
    insert(db, 'd', 'application/pdf');
    expect(statuses(db)).toEqual([
      { sha256: 'v', s: 'pending' },
      { sha256: 'p', s: 'na' },
      { sha256: 'd', s: 'na' },
    ]);
  });
  it('backfills: videos already backed up become pending, photos na', () => {
    const file = makeV1();
    const old = new Database(file);
    old
      .prepare(
        `INSERT INTO files (sha256, original_name, stored_path, mime, size, category, uploaded_at)
         VALUES ('vid', 'a.mp4', 'o/vid', 'video/mp4', 1, 'camera', '2024-01-01T00:00:00.000Z')`,
      )
      .run();
    old.close();
    const { db } = openTempDb(file);
    expect(statuses(db)).toEqual([
      { sha256: 'a', s: 'na' },
      { sha256: 'b', s: 'na' },
      { sha256: 'vid', s: 'pending' },
    ]);
  });
});
