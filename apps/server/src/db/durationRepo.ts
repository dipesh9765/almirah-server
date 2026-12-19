import type { Db } from './database.js';

export interface DurationJob {
  id: number;
  storedPath: string;
}

/** The video-length queue: `files.duration_status` and `files.duration_ms`. */
export class DurationRepo {
  constructor(private readonly db: Db) {}

  /** Newest video first (what the user is looking at), or undefined when nothing is left. */
  next(): DurationJob | undefined {
    return this.db
      .prepare(
        `SELECT id, stored_path AS storedPath FROM files WHERE duration_status = 'pending'
         ORDER BY id DESC LIMIT 1`,
      )
      .get() as DurationJob | undefined;
  }

  save(id: number, ms: number): void {
    this.db.prepare(`UPDATE files SET duration_ms = ?, duration_status = 'done' WHERE id = ?`).run(ms, id);
  }

  /** The file can't be read (corrupt, gone, hangs the tool): don't try again, and let the queue move on. */
  markFailed(id: number): void {
    this.db.prepare(`UPDATE files SET duration_status = 'failed' WHERE id = ?`).run(id);
  }

  pending(): number {
    return this.db
      .prepare(`SELECT count(*) FROM files WHERE duration_status = 'pending'`)
      .pluck()
      .get() as number;
  }
}
