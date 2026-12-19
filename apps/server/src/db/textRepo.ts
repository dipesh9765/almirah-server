import type { Category, FileKind } from '@almirah/shared';
import type { Db } from './database.js';
import { kindCondition } from './kind.js';

export interface TextJob {
  id: number;
  storedPath: string;
  category: Category;
  mime: string;
}

/** Screenshots, chats and downloads hold most of the text people search for; camera photos last. */
const PRIORITY = `CASE WHEN mime NOT LIKE 'image/%' THEN 0 -- documents: quick to read
  ELSE CASE category WHEN 'screenshots' THEN 1 WHEN 'whatsapp' THEN 1 WHEN 'downloads' THEN 1
  WHEN 'camera' THEN 3 ELSE 2 END END`;

/** The OCR queue: `files.text_status` plus the text column of the search index. */
export class TextRepo {
  constructor(
    private readonly db: Db,
    private readonly maxAttempts = 3,
  ) {}

  /** Next image to read, or undefined when the queue is empty. */
  next(): TextJob | undefined {
    return this.db
      .prepare(
        `SELECT id, stored_path AS storedPath, category, mime FROM files WHERE text_status = 'pending'
         ORDER BY ${PRIORITY}, id DESC LIMIT 1`,
      )
      .get() as TextJob | undefined;
  }

  /**
   * Counted before the work starts, so an image that crashes the process can't be retried forever.
   * Past the limit the image is marked failed instead, and the queue moves on.
   */
  begin(id: number): boolean {
    return this.db.transaction(() => {
      this.db.prepare('UPDATE files SET text_attempts = text_attempts + 1 WHERE id = ?').run(id);
      const failed = this.db
        .prepare(`UPDATE files SET text_status = 'failed' WHERE id = ? AND text_attempts > ?`)
        .run(id, this.maxAttempts).changes;
      return failed === 0;
    })();
  }

  /** The attempt didn't count (stopped, original missing, tool missing): give it back. */
  release(id: number): void {
    this.db.prepare('UPDATE files SET text_attempts = max(0, text_attempts - 1) WHERE id = ?').run(id);
  }

  /** The original is gone from the backup folder: nothing to read. */
  markMissing(id: number): void {
    this.db.prepare(`UPDATE files SET text_status = 'failed' WHERE id = ?`).run(id);
  }

  save(id: number, text: string): void {
    this.db.transaction(() => {
      this.db.prepare('UPDATE file_search SET text = ? WHERE rowid = ?').run(text, id);
      this.db.prepare(`UPDATE files SET text_status = 'done' WHERE id = ?`).run(id);
    })();
  }

  /** Files still to be read, optionally only those a kind of listing shows. */
  pending(kind?: FileKind): number {
    const only = kind ? `AND ${kindCondition(kind, 'files')}` : '';
    return this.db
      .prepare(`SELECT count(*) FROM files WHERE text_status = 'pending' ${only}`)
      .pluck()
      .get() as number;
  }
}
