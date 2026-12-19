import type { Db } from './database.js';

export interface Device {
  id: string;
  name: string;
}

export class DevicesRepo {
  constructor(private readonly db: Db) {}

  findByTokenHash(tokenHash: string): Device | undefined {
    return this.db.prepare('SELECT id, name FROM devices WHERE token_hash = ?').get(tokenHash) as
      Device | undefined;
  }

  tokenHashOf(id: string): string | undefined {
    const row = this.db.prepare('SELECT token_hash FROM devices WHERE id = ?').get(id) as
      { token_hash: string } | undefined;
    return row?.token_hash;
  }

  exists(id: string): boolean {
    return this.db.prepare('SELECT 1 FROM devices WHERE id = ?').get(id) !== undefined;
  }

  insert(id: string, name: string, tokenHash: string, now: string): void {
    this.db
      .prepare('INSERT INTO devices (id, name, token_hash, paired_at) VALUES (?, ?, ?, ?)')
      .run(id, name, tokenHash, now);
  }

  replaceToken(id: string, name: string, tokenHash: string, now: string): void {
    this.db
      .prepare('UPDATE devices SET name = ?, token_hash = ?, paired_at = ? WHERE id = ?')
      .run(name, tokenHash, now, id);
  }

  touch(id: string, now: string): void {
    this.db.prepare('UPDATE devices SET last_seen_at = ? WHERE id = ?').run(now, id);
  }
}
