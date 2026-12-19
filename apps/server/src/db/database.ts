import Database from 'better-sqlite3';
import { DOCUMENT_MIME_LIST } from './kind.js';

export type Db = Database.Database;

// Append-only: each entry runs once, in order, tracked by PRAGMA user_version.
const MIGRATIONS: readonly string[] = [
  `CREATE TABLE devices (
     id TEXT PRIMARY KEY,
     name TEXT NOT NULL,
     token_hash TEXT NOT NULL UNIQUE,
     paired_at TEXT NOT NULL,
     last_seen_at TEXT
   );
   CREATE TABLE files (
     id INTEGER PRIMARY KEY,
     sha256 TEXT NOT NULL UNIQUE,
     original_name TEXT NOT NULL,
     phone_path TEXT,
     stored_path TEXT NOT NULL UNIQUE,
     mime TEXT NOT NULL,
     size INTEGER NOT NULL,
     category TEXT NOT NULL,
     taken_at TEXT,
     uploaded_at TEXT NOT NULL,
     source_device_id TEXT REFERENCES devices(id) ON DELETE SET NULL
   );
   CREATE INDEX files_check ON files(original_name, size, taken_at);
   CREATE TABLE uploads (
     id TEXT PRIMARY KEY,
     device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
     asset_key TEXT NOT NULL,
     modified_at TEXT NOT NULL,
     name TEXT NOT NULL,
     size INTEGER NOT NULL,
     mime TEXT NOT NULL,
     taken_at TEXT,
     phone_path TEXT NOT NULL,
     received INTEGER NOT NULL DEFAULT 0,
     file_id INTEGER REFERENCES files(id),
     duplicate INTEGER NOT NULL DEFAULT 0,
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL,
     UNIQUE (device_id, asset_key, size, modified_at)
   );
   CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);`,
  // M5: favourites, newest-first browsing and search. Trigram: substring matches in any script; M6 fills `text`.
  `ALTER TABLE files ADD COLUMN favorite INTEGER NOT NULL DEFAULT 0;
   CREATE INDEX files_by_date ON files(coalesce(taken_at, uploaded_at) DESC, id DESC);
   CREATE VIRTUAL TABLE file_search USING fts5(name, path, text, tokenize = 'trigram');
   INSERT INTO file_search(rowid, name, path, text)
     SELECT id, original_name, coalesce(phone_path, ''), '' FROM files;
   CREATE TRIGGER files_search_insert AFTER INSERT ON files BEGIN
     INSERT INTO file_search(rowid, name, path, text) VALUES (new.id, new.original_name, coalesce(new.phone_path, ''), '');
   END;
   CREATE TRIGGER files_search_delete AFTER DELETE ON files BEGIN
     DELETE FROM file_search WHERE rowid = old.id;
   END;`,
  // M6: text inside images. 'na' = not an image, so the partial index holds exactly the OCR queue.
  `ALTER TABLE files ADD COLUMN text_status TEXT NOT NULL DEFAULT 'pending'; -- pending | done | failed | na
   ALTER TABLE files ADD COLUMN text_attempts INTEGER NOT NULL DEFAULT 0;
   UPDATE files SET text_status = 'na' WHERE mime NOT LIKE 'image/%';
   CREATE INDEX files_text_queue ON files(id) WHERE text_status = 'pending';
   CREATE TRIGGER files_text_na AFTER INSERT ON files WHEN new.mime NOT LIKE 'image/%' BEGIN
     UPDATE files SET text_status = 'na' WHERE id = new.id;
   END;`,
  // M10: video lengths. Same shape as text_status: 'na' = not a video, so the partial index is exactly the queue.
  `ALTER TABLE files ADD COLUMN duration_ms INTEGER;
   ALTER TABLE files ADD COLUMN duration_status TEXT NOT NULL DEFAULT 'pending'; -- pending | done | failed | na
   UPDATE files SET duration_status = 'na' WHERE mime NOT LIKE 'video/%';
   CREATE INDEX files_duration_queue ON files(id) WHERE duration_status = 'pending';
   CREATE TRIGGER files_duration_na AFTER INSERT ON files WHEN new.mime NOT LIKE 'video/%' BEGIN
     UPDATE files SET duration_status = 'na' WHERE id = new.id;
   END;`,
  // M13: documents join the text queue, including those backed up earlier.
  `DROP TRIGGER files_text_na;
   UPDATE files SET text_status = 'pending', text_attempts = 0 WHERE mime IN (${DOCUMENT_MIME_LIST});
   CREATE TRIGGER files_text_na AFTER INSERT ON files
     WHEN new.mime NOT LIKE 'image/%' AND new.mime NOT IN (${DOCUMENT_MIME_LIST}) BEGIN
     UPDATE files SET text_status = 'na' WHERE id = new.id;
   END;`,
];

export function openDatabase(file: string): Db {
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = FULL'); // a committed row must survive power loss: the phone treats it as backed up
  db.pragma('foreign_keys = ON');
  migrate(db);
  return db;
}

function migrate(db: Db): void {
  const current = db.pragma('user_version', { simple: true }) as number;
  MIGRATIONS.slice(current).forEach((sql, i) => {
    db.transaction(() => {
      db.exec(sql);
      db.pragma(`user_version = ${current + i + 1}`);
    })();
  });
}
