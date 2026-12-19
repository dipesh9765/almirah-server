import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { open, stat, type FileHandle } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { Readable } from 'node:stream';
import {
  MAX_CHUNK_BYTES,
  categoryFor,
  type CheckItem,
  type CreateUploadRequest,
  type UploadState,
} from '@almirah/shared';
import type { Db } from '../db/database.js';
import type { FilesRepo } from '../db/filesRepo.js';
import type { Upload, UploadsRepo } from '../db/uploadsRepo.js';
import { AppError, insufficientStorage, notFound, offsetMismatch } from '../errors.js';
import { uniquePath, safeFileName } from '../storage/fileNames.js';
import { renameWithRetry } from '../storage/fsRetry.js';
import { hashFile } from '../storage/hashFile.js';
import type { StorageLayout } from '../storage/layout.js';
import { toSecondIso } from '../time.js';

/** Free space that must remain after an upload, so the drive never fills completely. */
const FREE_SPACE_MARGIN = 1024 ** 3;

export interface UploadServiceDeps {
  db: Db;
  layout: StorageLayout;
  files: FilesRepo;
  uploads: UploadsRepo;
  freeBytes: () => Promise<number>;
  now: () => Date;
}

interface ActiveWrite {
  abort: AbortController;
  done: Promise<void>;
}

/** The only code that creates, writes, finalises or removes `.part` files. */
export class UploadService {
  private readonly active = new Map<string, ActiveWrite>();

  constructor(private readonly deps: UploadServiceDeps) {}

  /** Items the server provably has: same name, size and taken-at second, and the file is still on disk. */
  knownItems(items: readonly CheckItem[]): string[] {
    const { files, layout } = this.deps;
    return items
      .filter(
        (item) =>
          item.takenAt !== null &&
          files
            .findByNameSizeTakenAt(item.name, item.size, toSecondIso(item.takenAt))
            .some((f) => existsSync(layout.absolute(f.storedPath))),
      )
      .map((item) => item.key);
  }

  /** Idempotent on (device, assetKey, size, modifiedAt): a repeat returns the same upload and its progress. */
  async create(deviceId: string, req: CreateUploadRequest): Promise<UploadState> {
    const modifiedAt = toSecondIso(req.modifiedAt);
    const free = await this.deps.freeBytes();
    // No await from here to the insert, so two concurrent creates for one asset can't both insert.
    const existing = this.deps.uploads.findByAsset(deviceId, req.assetKey, req.size, modifiedAt);
    if (existing) return this.state(deviceId, existing.id);
    if (free < req.size + FREE_SPACE_MARGIN) throw insufficientStorage();
    const id = randomUUID();
    this.deps.uploads.insert(
      {
        id,
        deviceId,
        assetKey: req.assetKey,
        modifiedAt,
        name: req.name,
        size: req.size,
        mime: req.mime,
        takenAt: req.takenAt === null ? null : toSecondIso(req.takenAt),
        phonePath: req.phonePath,
      },
      this.nowIso(),
    );
    writeFileSync(this.deps.layout.partFile(id), '');
    return { uploadId: id, complete: false, received: 0 };
  }

  /** Current progress. A fully received upload whose finalise was interrupted is finalised now. */
  async state(deviceId: string, id: string): Promise<UploadState> {
    const upload = this.owned(deviceId, id);
    if (upload.fileId !== null || upload.received < upload.size) return stateOf(upload);
    // Fully received but not finalised: finalise under the same lock as writes, without preempting them.
    return this.exclusive(id, false, () => this.finalise(id));
  }

  /**
   * Writes one chunk at `offset`. An empty body at offset == size retries finalise.
   * A newer request for the same upload preempts an older one still streaming (half-open connection).
   */
  async append(
    deviceId: string,
    id: string,
    offset: number,
    body: Readable | undefined,
  ): Promise<UploadState> {
    this.owned(deviceId, id);
    return this.exclusive(id, true, (signal) =>
      this.appendExclusive(this.owned(deviceId, id), offset, body, signal),
    );
  }

  /**
   * Runs `work` as the only operation on this upload. With `preempt`, operations already holding it are
   * aborted (a half-open connection must not lock out the phone's retry); otherwise they are awaited.
   */
  private async exclusive<T>(id: string, preempt: boolean, work: (signal: AbortSignal) => Promise<T>) {
    // Loop: several waiters may wake together; only the one that finds the slot free proceeds.
    for (let holder = this.active.get(id); holder; holder = this.active.get(id)) {
      if (preempt) holder.abort.abort();
      await holder.done;
    }
    let release = () => {};
    const entry: ActiveWrite = { abort: new AbortController(), done: new Promise((r) => (release = r)) };
    this.active.set(id, entry); // synchronous with the loop's last check: no other caller can slip in
    try {
      return await work(entry.abort.signal);
    } finally {
      this.active.delete(id);
      release();
    }
  }

  private async appendExclusive(
    upload: Upload,
    offset: number,
    body: Readable | undefined,
    signal: AbortSignal,
  ): Promise<UploadState> {
    if (upload.fileId !== null) {
      body?.destroy();
      return stateOf(upload);
    }
    const onDisk = await this.partSize(upload);
    if (onDisk < upload.received) {
      // The part lost bytes the database counted (power loss before a flush): trust the disk.
      this.deps.uploads.setReceived(upload.id, onDisk, this.nowIso());
      throw offsetMismatch(onDisk);
    }
    if (offset !== upload.received) throw offsetMismatch(upload.received);

    const limit = Math.min(MAX_CHUNK_BYTES, upload.size - upload.received);
    const written = body
      ? await writeAt(this.deps.layout.partFile(upload.id), offset, body, limit, signal)
      : 0;
    const received = upload.received + written;
    if (written > 0) this.deps.uploads.setReceived(upload.id, received, this.nowIso());
    if (received === upload.size) return this.finalise(upload.id);
    return { uploadId: upload.id, complete: false, received };
  }

  /** Idempotent: hashes the part, then stores it (or records the duplicate) in one synchronous transaction. */
  private async finalise(id: string): Promise<UploadState> {
    const upload = this.deps.uploads.get(id);
    if (!upload) throw notFound('Upload');
    if (upload.fileId !== null) return stateOf(upload);

    const part = this.deps.layout.partFile(id);
    const onDisk = await this.partSize(upload);
    if (onDisk !== upload.size) {
      // Shorter: resume from what is really there. Longer cannot happen by construction; start over.
      const received = onDisk < upload.size ? onDisk : 0;
      if (received === 0) writeFileSync(part, '');
      this.deps.uploads.setReceived(id, received, this.nowIso());
      throw offsetMismatch(received);
    }
    const sha256 = await hashFile(part);

    const duplicate = this.deps.db.transaction((): boolean => {
      // Re-read: another request may have finalised this upload while we were hashing.
      const current = this.deps.uploads.get(id);
      if (!current) throw notFound('Upload');
      if (current.fileId !== null) return current.duplicate;
      if (!existsSync(part)) throw new AppError('internal', 500, 'Upload data went missing; retry');
      return this.storeOrDedupe(current, part, sha256);
    })();
    if (duplicate) rmSync(part, { force: true });
    return stateOf(this.owned(upload.deviceId, id));
  }

  /** Runs inside the finalise transaction. Everything here is synchronous (see uniquePath). Returns "duplicate". */
  private storeOrDedupe(upload: Upload, part: string, sha256: string): boolean {
    const { files, uploads, layout } = this.deps;
    const now = this.nowIso();
    const existing = files.findBySha(sha256);
    if (existing) {
      const target = layout.absolute(existing.storedPath);
      if (existsSync(target)) {
        uploads.markFinished(upload.id, existing.id, true, now);
        return true;
      }
      // Known content whose file was lost from disk: restore it at its recorded path.
      mkdirSync(dirname(target), { recursive: true });
      uploads.markFinished(upload.id, existing.id, false, now);
      renameWithRetry(part, target);
      return false;
    }
    const dir = layout.monthFolder(new Date(upload.takenAt ?? upload.modifiedAt));
    mkdirSync(dir, { recursive: true });
    const target = uniquePath(dir, safeFileName(upload.name));
    const fileId = files.insert({
      sha256,
      originalName: upload.name,
      phonePath: upload.phonePath,
      storedPath: layout.stored(target),
      mime: upload.mime,
      size: upload.size,
      category: categoryFor(upload.phonePath, upload.mime),
      takenAt: upload.takenAt,
      uploadedAt: now,
      sourceDeviceId: upload.deviceId,
    });
    uploads.markFinished(upload.id, fileId, false, now);
    renameWithRetry(part, target); // throws → transaction rolls back; the complete part is kept for a retry
    return false;
  }

  /** Size of the part on disk; a missing part is recreated empty. */
  private async partSize(upload: Upload): Promise<number> {
    const part = this.deps.layout.partFile(upload.id);
    try {
      return (await stat(part)).size;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      writeFileSync(part, '');
      return 0;
    }
  }

  private owned(deviceId: string, id: string): Upload {
    const upload = this.deps.uploads.get(id);
    if (upload?.deviceId !== deviceId) throw notFound('Upload');
    return upload;
  }

  private nowIso(): string {
    return this.deps.now().toISOString();
  }
}

function stateOf(upload: Upload): UploadState {
  return upload.fileId === null
    ? { uploadId: upload.id, complete: false, received: upload.received }
    : {
        uploadId: upload.id,
        complete: true,
        received: upload.size,
        fileId: upload.fileId,
        duplicate: upload.duplicate,
      };
}

const isNoSpace = (err: unknown) => (err as NodeJS.ErrnoException).code === 'ENOSPC';

/**
 * Streams `body` into `path` at `position`, refusing more than `limit` bytes, then fsyncs.
 * After a too-large or disk-full error the rest of the body is drained, not destroyed, so the phone
 * receives the 413/507 instead of a connection reset. Only preemption destroys the stream.
 */
async function writeAt(
  path: string,
  position: number,
  body: Readable,
  limit: number,
  signal: AbortSignal,
): Promise<number> {
  const onAbort = () => body.destroy(new AppError('upload_busy', 409, 'Superseded by a newer request'));
  signal.addEventListener('abort', onAbort, { once: true });
  if (signal.aborted) onAbort();
  const handle = await open(path, 'r+');
  let total = 0;
  let failure: AppError | undefined;
  try {
    for await (const chunk of body) {
      const bytes = chunk as Buffer;
      if (failure) continue;
      if (total + bytes.length > limit) {
        failure = new AppError('too_large', 413, `Chunk exceeds ${limit} bytes`);
        continue;
      }
      try {
        await writeFully(handle, bytes, position + total);
      } catch (err) {
        if (!isNoSpace(err)) throw err;
        failure = insufficientStorage();
        continue;
      }
      total += bytes.length;
    }
    if (failure) throw failure;
    await handle.sync();
    return total;
  } catch (err) {
    throw isNoSpace(err) ? insufficientStorage() : err;
  } finally {
    signal.removeEventListener('abort', onAbort);
    await handle.close();
  }
}

/** `FileHandle.write` may write fewer bytes than asked; loop so a short write never leaves a hole. */
async function writeFully(handle: FileHandle, bytes: Buffer, position: number): Promise<void> {
  for (let offset = 0; offset < bytes.length;) {
    const { bytesWritten } = await handle.write(bytes, offset, bytes.length - offset, position + offset);
    offset += bytesWritten;
  }
}
