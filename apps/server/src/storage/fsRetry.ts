import { renameSync } from 'node:fs';

const RETRYABLE = new Set(['EBUSY', 'EPERM', 'EACCES']);
const DELAYS_MS = [100, 200, 400, 800, 1600];
const sleeper = new Int32Array(new SharedArrayBuffer(4));

/**
 * Synchronous rename that retries while Windows (antivirus, indexer) briefly locks a fresh file.
 * Synchronous on purpose: it runs inside a SQLite transaction that must not yield (see uniquePath).
 */
export function renameWithRetry(from: string, to: string, rename: typeof renameSync = renameSync): void {
  for (let attempt = 0; ; attempt++) {
    try {
      rename(from, to);
      return;
    } catch (err) {
      const delay = DELAYS_MS[attempt];
      if (delay === undefined || !RETRYABLE.has((err as NodeJS.ErrnoException).code ?? '')) throw err;
      Atomics.wait(sleeper, 0, 0, delay);
    }
  }
}
