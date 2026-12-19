import type { DurationJob, DurationRepo } from '../db/durationRepo.js';
import { pathExists } from '../storage/pathExists.js';
import { PollingLoop } from './pollingLoop.js';
import { ToolError } from './tool.js';

export interface DurationWorkerDeps {
  durations: DurationRepo;
  /** Length in ms; rejects with ToolError (see ffprobeDuration). */
  probe: (path: string, signal: AbortSignal) => Promise<number>;
  absolute: (storedPath: string) => string;
  /** Backup root: when it is there but a file isn't, the file is gone (not the drive). */
  root: string;
  /** False while paused or the laptop is busy: no new job starts. */
  allowed: () => boolean;
  log: (message: string, err?: unknown) => void;
  idleMs?: number;
  backoffMs?: number;
}

/** Reads the length of each backed-up video, one at a time, newest first. */
export class DurationWorker {
  private readonly loop: PollingLoop;
  private warnedMissingTool = false;

  constructor(private readonly deps: DurationWorkerDeps) {
    this.loop = new PollingLoop(
      (signal) => this.step(signal),
      deps.log,
      'video length reading',
      () => this.backoff,
    );
  }

  start(): void {
    this.loop.start();
  }

  stop(): Promise<void> {
    return this.loop.stop();
  }

  private get backoff(): number {
    return this.deps.backoffMs ?? 60_000;
  }

  private async step(signal: AbortSignal): Promise<number> {
    const job = this.deps.allowed() ? this.deps.durations.next() : undefined;
    if (!job) return this.deps.idleMs ?? 30_000;
    return (await this.read(job, signal)) ? 0 : this.backoff;
  }

  /** False when the laptop (not the file) is the problem and the worker should wait before the next job. */
  private async read(job: DurationJob, signal: AbortSignal): Promise<boolean> {
    const { durations } = this.deps;
    const source = this.deps.absolute(job.storedPath);
    if (!(await pathExists(source))) {
      if (await pathExists(this.deps.root)) {
        durations.markFailed(job.id); // gone from the backup folder: nothing to read
        return true;
      }
      return false; // the drive isn't there
    }
    try {
      durations.save(job.id, await this.deps.probe(source, signal));
      return true;
    } catch (err) {
      if (err instanceof ToolError && (err.kind === 'aborted' || err.kind === 'missing')) {
        if (err.kind === 'missing' && !this.warnedMissingTool) {
          this.warnedMissingTool = true;
          this.deps.log('video lengths need ffprobe on the laptop (it comes with ffmpeg)', err);
        }
        return err.kind === 'aborted';
      }
      // The file itself, including one that hangs the tool: marked, or it would block every video behind it.
      this.deps.log(`could not read the length of file ${String(job.id)}`, err);
      durations.markFailed(job.id);
      return true;
    }
  }
}
