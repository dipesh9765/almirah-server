import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';

const MARKER = '.almirah-root';

export class BackupDriveMissingError extends Error {
  constructor(root: string) {
    super(`Backup location ${root} is not available (is the drive connected?)`);
    this.name = 'BackupDriveMissingError';
  }
}

/** Every path under the backup root. Stored paths are root-relative with forward slashes. */
export class StorageLayout {
  readonly originals: string;
  readonly tmp: string;
  readonly dbFile: string;
  readonly dbBackups: string;
  readonly logs: string;
  readonly thumbs: string;

  constructor(readonly root: string) {
    this.originals = join(root, 'originals');
    this.tmp = join(root, '.tmp');
    this.dbFile = join(root, 'db', 'index.sqlite');
    this.dbBackups = join(root, 'db', 'backups');
    this.logs = join(root, 'logs');
    this.thumbs = join(root, 'thumbs');
  }

  /**
   * Creates the root on first run. Refuses to start if the root's parent is missing (e.g. D: unplugged),
   * so an absent drive can never look like an empty backup. That missing parent is the only "drive lost"
   * signal; the marker file just labels the folder for people. Enough, because nothing ever deletes
   * files under originals/.
   */
  ensureRoot(): void {
    if (!existsSync(this.root) && !existsSync(dirname(this.root)))
      throw new BackupDriveMissingError(this.root);
    for (const dir of [this.root, this.originals, this.tmp, dirname(this.dbFile), this.logs, this.thumbs]) {
      mkdirSync(dir, { recursive: true });
    }
    const marker = join(this.root, MARKER);
    if (!existsSync(marker)) writeFileSync(marker, 'Almirah backup root. Do not delete.\n');
  }

  partFile(uploadId: string): string {
    return join(this.tmp, `${uploadId}.part`);
  }

  /** Absolute path for a stored (root-relative, forward-slash) path. */
  absolute(storedPath: string): string {
    return join(this.root, ...storedPath.split('/'));
  }

  /** Root-relative, forward-slash path for an absolute path inside the root. */
  stored(absolutePath: string): string {
    return relative(this.root, absolutePath).split(sep).join('/');
  }

  /** Folder for a file taken (or modified) at `date`: originals/YYYY/MM in laptop-local time. */
  monthFolder(date: Date): string {
    const month = String(date.getMonth() + 1).padStart(2, '0');
    return join(this.originals, String(date.getFullYear()), month);
  }
}
