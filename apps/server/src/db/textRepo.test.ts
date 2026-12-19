import { describe, expect, it } from 'vitest';
import type { Db } from './database.js';
import { TextRepo } from './textRepo.js';
import { openTempDb } from '../testing/harness.js';

let n = 0;
function add(db: Db, over: { mime?: string; category?: string } = {}): number {
  n++;
  return Number(
    db
      .prepare(
        `INSERT INTO files (sha256, original_name, stored_path, mime, size, category, uploaded_at)
         VALUES (?, ?, ?, ?, 1, ?, '2024-01-01T00:00:00.000Z')`,
      )
      .run(`h${n}`, `f${n}.jpg`, `o/${n}`, over.mime ?? 'image/jpeg', over.category ?? 'camera')
      .lastInsertRowid,
  );
}
const row = (db: Db, id: number) =>
  db.prepare('SELECT text_status s, text_attempts a FROM files WHERE id = ?').get(id) as {
    s: string;
    a: number;
  };

describe('TextRepo', () => {
  it('non-images are na on insert (trigger); images pending', () => {
    const { db } = openTempDb();
    const img = add(db);
    const pdf = add(db, { mime: 'application/zip' });
    const vid = add(db, { mime: 'video/mp4' });
    expect([row(db, img).s, row(db, pdf).s, row(db, vid).s]).toEqual(['pending', 'na', 'na']);
    const repo = new TextRepo(db);
    expect(repo.pending()).toBe(1);
    expect(repo.next()?.id).toBe(img);
  });
  it('empty queue: next undefined, pending 0', () => {
    const repo = new TextRepo(openTempDb().db);
    expect(repo.next()).toBeUndefined();
    expect(repo.pending()).toBe(0);
  });
  it('priority: screenshots/whatsapp/downloads, then other, then camera; newest first within', () => {
    const { db } = openTempDb();
    const cam = add(db, { category: 'camera' });
    const oth = add(db, { category: 'other' });
    const shot1 = add(db, { category: 'screenshots' });
    const wa = add(db, { category: 'whatsapp' });
    const dl = add(db, { category: 'downloads' });
    const cam2 = add(db, { category: 'camera' });
    const repo = new TextRepo(db);
    const order: number[] = [];
    for (let j = repo.next(); j; j = repo.next()) {
      order.push(j.id);
      repo.save(j.id, 'x');
    }
    expect(order).toEqual([dl, wa, shot1, oth, cam2, cam]);
  });
  it('begin counts attempts; the attempt after the 3rd marks failed and the queue moves on', () => {
    const { db } = openTempDb();
    const a = add(db);
    const b = add(db, { category: 'screenshots' });
    const repo = new TextRepo(db);
    expect([repo.begin(a), repo.begin(a), repo.begin(a)]).toEqual([true, true, true]);
    expect(row(db, a)).toEqual({ s: 'pending', a: 3 });
    expect(repo.begin(a)).toBe(false);
    expect(row(db, a).s).toBe('failed');
    expect(repo.next()?.id).toBe(b);
    repo.save(b, 't');
    expect(repo.next()).toBeUndefined();
    expect(repo.pending()).toBe(0);
  });
  it('release gives an attempt back and never goes below zero', () => {
    const { db } = openTempDb();
    const a = add(db);
    const repo = new TextRepo(db);
    repo.begin(a);
    repo.release(a);
    repo.release(a);
    expect(row(db, a).a).toBe(0);
  });
  it('save writes the search text (Hindi too) and done status atomically', () => {
    const { db } = openTempDb();
    const a = add(db);
    const repo = new TextRepo(db);
    repo.save(a, 'भुगतान प्राप्त');
    expect(row(db, a).s).toBe('done');
    expect(db.prepare('SELECT text FROM file_search WHERE rowid = ?').pluck().get(a)).toBe('भुगतान प्राप्त');
    expect(
      db.prepare('SELECT rowid FROM file_search WHERE file_search MATCH ?').pluck().all('"प्राप्त"'),
    ).toEqual([a]);
  });
  it('migration 3 marks existing non-images na on upgrade', () => {
    const { db, file } = openTempDb();
    const pdf = add(db, { mime: 'application/zip' });
    const img = add(db);
    // Rewind to a version-2 database.
    db.exec(`DROP TRIGGER files_text_na; DROP INDEX files_text_queue;
      DROP TRIGGER files_duration_na; DROP INDEX files_duration_queue;
      ALTER TABLE files DROP COLUMN duration_status; ALTER TABLE files DROP COLUMN duration_ms;
      ALTER TABLE files DROP COLUMN text_status; ALTER TABLE files DROP COLUMN text_attempts;`);
    db.pragma('user_version = 2');
    db.close();
    const again = openTempDb(file).db;
    expect([row(again, pdf).s, row(again, img).s]).toEqual(['na', 'pending']);
  });
});
