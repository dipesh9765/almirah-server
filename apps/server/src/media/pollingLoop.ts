/**
 * A background loop that repeatedly runs one step and waits as long as the step says. Shared by the workers
 * (text reading, video lengths) so start/stop and the abortable sleep exist once.
 */
export class PollingLoop {
  private stopping = new AbortController();
  private loop: Promise<void> | null = null;

  constructor(
    /** One unit of work. Resolves with how long to wait before the next one (0 = straight away). */
    private readonly step: (signal: AbortSignal) => Promise<number>,
    private readonly log: (message: string, err?: unknown) => void,
    /** What the loop is called in the log, and how long to wait after a step throws. */
    private readonly name: string,
    private readonly failureWaitMs: () => number,
  ) {}

  start(): void {
    if (this.loop) return;
    this.stopping = new AbortController();
    this.loop = this.run().catch((err: unknown) => {
      this.log(`${this.name} stopped`, err);
    });
  }

  /** Aborts the running step and waits for it, so nothing writes after the database is closed. */
  async stop(): Promise<void> {
    this.stopping.abort();
    await this.loop;
    this.loop = null;
  }

  private async run(): Promise<void> {
    const { signal } = this.stopping;
    while (!signal.aborted) {
      let wait: number;
      try {
        wait = await this.step(signal);
      } catch (err) {
        // A database or disk error must not end the loop until the next restart.
        this.log(`${this.name} failed; trying again later`, err);
        wait = this.failureWaitMs();
      }
      if (wait > 0) await sleep(wait, signal);
    }
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
    function done() {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    }
  });
}
