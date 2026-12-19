import type { Db } from './database.js';

export interface Upload {
  id: string;
  deviceId: string;
  assetKey: string;
  modifiedAt: string;
  name: string;
  size: number;
  mime: string;
  takenAt: string | null;
  phonePath: string;
  received: number;
  fileId: number | null;
  duplicate: boolean;
  updatedAt: string;
}

export type NewUpload = Omit<Upload, 'received' | 'fileId' | 'duplicate' | 'updatedAt'>;

const COLUMNS = `id, device_id AS deviceId, asset_key AS assetKey, modified_at AS modifiedAt, name, size, mime,
  taken_at AS takenAt, phone_path AS phonePath, received, file_id AS fileId, duplicate, updated_at AS updatedAt`;

type Row = Omit<Upload, 'duplicate'> & { duplicate: number };
const toUpload = (row: Row | undefined): Upload | undefined =>
  row && { ...row, duplicate: row.duplicate === 1 };

export class UploadsRepo {
  constructor(private readonly db: Db) {}

  get(id: string): Upload | undefined {
    return toUpload(
      this.db.prepare(`SELECT ${COLUMNS} FROM uploads WHERE id = ?`).get(id) as Row | undefined,
    );
  }

  findByAsset(deviceId: string, assetKey: string, size: number, modifiedAt: string): Upload | undefined {
    return toUpload(
      this.db
        .prepare(
          `SELECT ${COLUMNS} FROM uploads
           WHERE device_id = ? AND asset_key = ? AND size = ? AND modified_at = ?`,
        )
        .get(deviceId, assetKey, size, modifiedAt) as Row | undefined,
    );
  }

  all(): Upload[] {
    return (this.db.prepare(`SELECT ${COLUMNS} FROM uploads`).all() as Row[]).map(
      (r) => toUpload(r) as Upload,
    );
  }

  insert(upload: NewUpload, now: string): void {
    this.db
      .prepare(
        `INSERT INTO uploads (id, device_id, asset_key, modified_at, name, size, mime, taken_at, phone_path,
                              created_at, updated_at)
         VALUES (@id, @deviceId, @assetKey, @modifiedAt, @name, @size, @mime, @takenAt, @phonePath, @now, @now)`,
      )
      .run({ ...upload, now });
  }

  setReceived(id: string, received: number, now: string): void {
    this.db.prepare('UPDATE uploads SET received = ?, updated_at = ? WHERE id = ?').run(received, now, id);
  }

  markFinished(id: string, fileId: number, duplicate: boolean, now: string): void {
    this.db
      .prepare('UPDATE uploads SET file_id = ?, duplicate = ?, updated_at = ? WHERE id = ?')
      .run(fileId, duplicate ? 1 : 0, now, id);
  }

  /**
   * Many writes as one commit. The database syncs to disk on every commit, so thousands of single deletes
   * (a laptop that was off for a day has thousands of stale rows) took minutes at startup.
   */
  inTransaction<T>(work: () => T): T {
    return this.db.transaction(work)();
  }

  delete(id: string): void {
    this.db.prepare('DELETE FROM uploads WHERE id = ?').run(id);
  }
}
