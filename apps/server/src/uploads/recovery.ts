import { existsSync, readdirSync, rmSync, statSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { categoryFor, mimeFromName } from '@almirah/shared';
import type { FilesRepo } from '../db/filesRepo.js';
import type { UploadsRepo } from '../db/uploadsRepo.js';
import { hashFile } from '../storage/hashFile.js';
import type { StorageLayout } from '../storage/layout.js';

const UPLOAD_TTL_MS = 24 * 60 * 60 * 1000;

export interface RecoveryDeps {
  layout: StorageLayout;
  files: FilesRepo;
  uploads: UploadsRepo;
  now: () => Date;
}

export interface RecoveryReport {
  uploadsRemoved: number;
  uploadsRewound: number;
  partsRemoved: number;
  filesIndexed: number;
  /** Unindexed files whose content is already backed up elsewhere (e.g. moved by the user). Left untouched. */
  filesAlreadyKnown: number;
  /** Unindexed files that could not be read (locked, no permission). Skipped, retried next start. */
  filesUnreadable: number;
  /** Indexed files no longer on disk. They are reported, never "repaired" by deleting rows. */
  filesMissing: number;
}

/**
 * Startup reconciliation between the database, `.tmp` and `originals/`.
 * Never deletes or moves anything under `originals/`: those are the user's files.
 */
export async function recover(deps: RecoveryDeps): Promise<RecoveryReport> {
  const report: RecoveryReport = {
    uploadsRemoved: 0,
    uploadsRewound: 0,
    partsRemoved: 0,
    filesIndexed: 0,
    filesAlreadyKnown: 0,
    filesUnreadable: 0,
    filesMissing: 0,
  };
  reconcileUploads(deps, report);
  removeOrphanParts(deps, report);
  await indexUnknownOriginals(deps, report);
  return report;
}

/**
 * Runtime housekeeping (hourly): drops upload rows untouched for 24 h and their parts. Finished rows only
 * exist to answer a lost final response; an unfinished one that old is abandoned, and the phone, which
 * still has the file, simply starts it again.
 */
export function expireUploads({ layout, uploads, now }: Omit<RecoveryDeps, 'files'>): number {
  const cutoff = now().getTime() - UPLOAD_TTL_MS;
  return uploads.inTransaction(() => {
    let removed = 0;
    for (const upload of uploads.all()) {
      if (Date.parse(upload.updatedAt) >= cutoff) continue;
      try {
        rmSync(layout.partFile(upload.id), { force: true });
      } catch {
        continue; // locked (antivirus, indexer): keep the row and try again next hour
      }
      uploads.delete(upload.id);
      removed++;
    }
    return removed;
  });
}

function reconcileUploads(deps: RecoveryDeps, report: RecoveryReport): void {
  const cutoff = deps.now().getTime() - UPLOAD_TTL_MS;
  const { uploads } = deps;
  uploads.inTransaction(() => {
    reconcileEach(deps, report, cutoff);
  });
}

function reconcileEach({ layout, uploads, now }: RecoveryDeps, report: RecoveryReport, cutoff: number): void {
  for (const upload of uploads.all()) {
    const part = layout.partFile(upload.id);
    const stale = Date.parse(upload.updatedAt) < cutoff;
    const partSize = existsSync(part) ? statSync(part).size : null;
    if (upload.fileId !== null || partSize === null || stale) {
      // Finished rows are kept 24 h so a lost final response can still be answered.
      if (upload.fileId === null || stale) {
        uploads.delete(upload.id);
        report.uploadsRemoved++;
      }
      if (partSize !== null) {
        rmSync(part, { force: true });
        report.partsRemoved++;
      }
    } else if (partSize < upload.received) {
      uploads.setReceived(upload.id, partSize, now().toISOString());
      report.uploadsRewound++;
    }
  }
}

function removeOrphanParts({ layout, uploads }: RecoveryDeps, report: RecoveryReport): void {
  for (const name of readdirSync(layout.tmp)) {
    if (!name.endsWith('.part')) continue;
    const upload = uploads.get(basename(name, '.part'));
    if (upload?.fileId === null) continue;
    rmSync(join(layout.tmp, name), { force: true });
    report.partsRemoved++;
  }
}

async function indexUnknownOriginals({ layout, files, now }: RecoveryDeps, report: RecoveryReport) {
  const indexed = new Set(files.allStoredPaths());
  const entries = await readdir(layout.originals, { recursive: true, withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const absolute = join(entry.parentPath, entry.name);
    const stored = layout.stored(absolute);
    if (indexed.delete(stored)) continue;

    let sha256: string;
    let size: number;
    try {
      size = statSync(absolute).size;
      sha256 = await hashFile(absolute);
    } catch {
      // One locked or unreadable file must not stop the server from starting.
      report.filesUnreadable++;
      continue;
    }
    if (files.findBySha(sha256)) {
      report.filesAlreadyKnown++;
      continue;
    }
    const mime = mimeFromName(entry.name);
    files.insert({
      sha256,
      originalName: entry.name,
      phonePath: null,
      storedPath: stored,
      mime,
      size,
      category: categoryFor(stored, mime),
      takenAt: null,
      uploadedAt: now().toISOString(),
      sourceDeviceId: null,
    });
    report.filesIndexed++;
  }
  // Whatever is left in `indexed` was not found on disk.
  report.filesMissing = indexed.size;
}
