import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathExists } from '../storage/pathExists.js';
import { ThumbnailError, type ThumbnailGenerator } from './thumbnailGenerator.js';

const TEMP_SUFFIX = '.tmp.jpg';

export interface ThumbSource {
  sha256: string;
  /** Absolute path of the original. */
  path: string;
  mime: string;
}

export interface ThumbnailServiceDeps {
  dir: string;
  generator: ThumbnailGenerator;
  /** ffmpeg processes at once: enough to fill a screen quickly without loading the laptop. */
  concurrency?: number;
  /** Requests waiting for a slot beyond this are turned away (fast scrolling over thousands of photos). */
  maxQueue?: number;
}

/**
 * Thumbnails on demand, cached at `<dir>/<sha[0:2]>/<sha>.jpg`. A file that cannot be thumbnailed gets a
 * `<sha>.none` marker so it is not retried on every scroll; a missing tool or a timeout is not remembered.
 */
export class ThumbnailService {
  private readonly inFlight = new Map<string, Promise<string | null>>();
  private readonly waiting: (() => void)[] = [];
  private running = 0;
  private readonly concurrency: number;
  private readonly maxQueue: number;

  constructor(private readonly deps: ThumbnailServiceDeps) {
    this.concurrency = deps.concurrency ?? 2;
    this.maxQueue = deps.maxQueue ?? 60;
  }

  /**
   * Path of the JPEG, or null if this file has no thumbnail. Rejects with a non-permanent ThumbnailError
   * (tool missing, timeout, busy, cancelled). `cancelled` is checked when the job's turn comes: a tile
   * scrolled past before then costs nothing.
   */
  get(source: ThumbSource, cancelled: () => boolean = () => false): Promise<string | null> {
    const pending = this.inFlight.get(source.sha256);
    if (pending) return pending;
    // Callers share this promise; it is removed once settled so a failed attempt can be retried.
    const work = this.make(source, cancelled).finally(() => this.inFlight.delete(source.sha256));
    this.inFlight.set(source.sha256, work);
    return work;
  }

  /** Temp files left by a crash mid-write. */
  removeLeftovers(): void {
    if (!existsSync(this.deps.dir)) return;
    for (const sub of readdirSync(this.deps.dir, { withFileTypes: true })) {
      if (!sub.isDirectory()) continue;
      const folder = join(this.deps.dir, sub.name);
      for (const name of readdirSync(folder)) {
        if (name.endsWith(TEMP_SUFFIX)) rmSync(join(folder, name), { force: true });
      }
    }
  }

  private async make({ sha256, path, mime }: ThumbSource, cancelled: () => boolean): Promise<string | null> {
    const folder = join(this.deps.dir, sha256.slice(0, 2));
    const dest = join(folder, `${sha256}.jpg`);
    const none = join(folder, `${sha256}.none`);
    if (await pathExists(dest)) return dest;
    if ((await pathExists(none)) || !this.deps.generator.supports(mime)) return null;
    // A missing original (drive unplugged) is not the file's fault: never mark it as having no thumbnail.
    if (!(await pathExists(path))) throw new ThumbnailError('Original file is not available', false);
    await this.slot();
    try {
      if (cancelled()) throw new ThumbnailError('Cancelled', false);
      await mkdir(folder, { recursive: true });
      const temp = join(folder, `${sha256}.${randomUUID()}${TEMP_SUFFIX}`);
      try {
        await this.deps.generator.generate(path, mime, temp);
      } catch (err) {
        await rm(temp, { force: true });
        if (err instanceof ThumbnailError && err.permanent) {
          await writeFile(none, `${err.message}\n`);
          return null;
        }
        throw err;
      }
      try {
        await rename(temp, dest);
      } catch (err) {
        // Windows refuses to replace a file someone is reading; an existing thumbnail is just as good.
        await rm(temp, { force: true });
        if (!(await pathExists(dest))) throw err;
      }
      return dest;
    } finally {
      this.release();
    }
  }

  private slot(): Promise<void> {
    if (this.running < this.concurrency) {
      this.running++;
      return Promise.resolve();
    }
    if (this.waiting.length >= this.maxQueue) return Promise.reject(new ThumbnailError('Busy', false));
    return new Promise((resolve) => this.waiting.push(resolve));
  }

  private release(): void {
    const next = this.waiting.shift();
    if (next) next();
    else this.running--;
  }
}
