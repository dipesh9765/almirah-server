import { mkdir, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { renameWithRetry } from '../storage/fsRetry.js';
import { pathExists } from '../storage/pathExists.js';
import type { Db } from './database.js';

const KEEP = 7;
const COPY = /^index-\d{4}-\d{2}-\d{2}\.sqlite$/;
const PARTIAL = '.partial';

/**
 * One copy of the database per laptop-local day, newest `KEEP` kept. SQLite's online backup, so uploads can
 * carry on; written under a temporary name so a half-written or damaged copy never counts as that day's.
 * Returns false when today's copy already exists.
 */
export async function backupDatabase(db: Db, dir: string, now: Date): Promise<boolean> {
  await mkdir(dir, { recursive: true });
  const day = [now.getFullYear(), now.getMonth() + 1, now.getDate()]
    .map((n) => String(n).padStart(2, '0'))
    .join('-');
  const dest = join(dir, `index-${day}.sqlite`);
  if (await pathExists(dest)) return false;
  // Leftovers of any day: a logoff mid-copy leaves one behind.
  for (const name of await readdir(dir)) {
    if (name.includes(PARTIAL)) await rm(join(dir, name), { force: true });
  }
  const partial = dest + PARTIAL;
  await db.backup(partial);
  const files = inspect(partial);
  const older = (await readdir(dir)).filter((name) => COPY.test(name)).sort();
  const last = older.at(-1);
  // A database that lost most of its rows (replaced by an empty one, say) must not push the good copies out.
  const shrunk = last !== undefined && files < inspect(join(dir, last)) / 2;
  renameWithRetry(partial, dest);
  if (!shrunk) {
    // A locked old copy is simply removed another day.
    for (const old of [...older, `index-${day}.sqlite`].slice(0, -KEEP)) {
      await rm(join(dir, old), { force: true }).catch(() => undefined);
    }
  }
  return true;
}

/** Number of files the copy knows about; throws if SQLite finds it damaged. */
function inspect(file: string): number {
  const copy = new Database(file, { fileMustExist: true });
  try {
    const result = copy.pragma('quick_check', { simple: true });
    if (result !== 'ok') throw new Error(`Database copy ${file} is damaged: ${String(result)}`);
    return Number(copy.prepare('SELECT count(*) FROM files').pluck().get());
  } finally {
    copy.close();
  }
}
