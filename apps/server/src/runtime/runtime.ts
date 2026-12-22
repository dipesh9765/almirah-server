import type { App } from '../app.js';
import type { Config } from '../config.js';
import { SettingsRepo } from '../db/settingsRepo.js';
import type { RemoteStatus } from '../net/remoteAccess.js';
import type { ResourceMonitor } from '../platform/resourceMonitor.js';
import type { DesktopShell } from '../platform/shell.js';
import type { TrayController } from '../platform/tray.js';
import { BackupDriveMissingError } from '../storage/layout.js';
import { INITIAL_AUTO_PAUSE, nextAutoPause, type AutoPauseState } from './autoPausePolicy.js';
import { PauseController, type ServerStateSnapshot } from './pauseController.js';
import { trayView, type RuntimeStatus, type TrayAction } from './trayView.js';

const MINUTE = 60_000;
const DRIVE_RETRY_MS = 30_000;
const HOUSEKEEPING_MS = 60 * MINUTE;
/** Setting: '1' while the user wants phones to reach this laptop from outside the home network. */
const REMOTE_KEY = 'remote';

/** The tunnel to the internet (see net/remoteAccess.ts). Off until the user switches it on in the tray. */
export interface RemoteSwitch {
  start(): void;
  stop(): void;
  status(): RemoteStatus;
}

export interface RuntimeDeps {
  config: Config;
  tray: TrayController;
  shell: DesktopShell;
  monitor: ResourceMonitor;
  lanAddress: () => Promise<string>;
  remote: RemoteSwitch;
  /** Builds the app (storage, DB, recovery, HTTP). Throws BackupDriveMissingError if the drive is absent. */
  createApp: (serverState: () => ServerStateSnapshot) => Promise<App>;
  now: () => Date;
  log: (message: string, err?: unknown) => void;
  exit: (code: number) => void;
}

/** The long-running laptop process: tray, HTTP server, auto-pause sampling and housekeeping. */
export class Runtime {
  private app: App | undefined;
  private pause: PauseController | undefined;
  private settings: SettingsRepo | undefined;
  private autoPause: AutoPauseState = INITIAL_AUTO_PAUSE;
  private address = '';
  private readonly timers: NodeJS.Timeout[] = [];
  private retryTimer: NodeJS.Timeout | undefined;
  private stopping = false;
  private driveMissing = false;

  constructor(private readonly deps: RuntimeDeps) {}

  async start(): Promise<void> {
    this.address = await this.deps.lanAddress();
    await this.deps.tray.start(
      this.view(),
      (action) => {
        this.onAction(action).catch((err: unknown) => {
          this.deps.log(`tray action ${action} failed`, err);
        });
      },
      () => {
        // Without a tray there is no way to pause or quit: stop rather than run invisibly.
        this.deps.log('tray closed unexpectedly; stopping');
        void this.stop(1);
      },
    );
    await this.startServing();
  }

  async stop(code = 0): Promise<void> {
    if (this.stopping) return;
    this.stopping = true;
    this.timers.forEach(clearInterval);
    clearTimeout(this.retryTimer);
    this.deps.remote.stop();
    try {
      await this.app?.close();
    } catch (err) {
      this.deps.log('closing the server failed', err);
    }
    try {
      await this.deps.tray.close();
    } finally {
      this.deps.exit(code);
    }
  }

  /** Current status, for the tray. */
  status(): RuntimeStatus {
    if (this.pause && this.app) {
      return { kind: 'serving', snapshot: this.pause.snapshot(), text: this.app.ocr.progress() };
    }
    return this.driveMissing ? { kind: 'driveMissing', root: this.deps.config.root } : { kind: 'starting' };
  }

  /** One auto-pause sample. Also refreshes the tray, which is how a timed pause's end shows up. */
  tick(): void {
    if (!this.pause) return;
    this.autoPause = nextAutoPause(this.autoPause, this.deps.monitor.sample(), this.deps.config.autoPause);
    this.pause.setBusy(this.autoPause.busy);
    this.refresh();
  }

  async onAction(action: TrayAction): Promise<void> {
    const { pause, deps } = this;
    switch (action) {
      case 'pause30':
        pause?.pauseFor(30 * MINUTE);
        break;
      case 'pause60':
        pause?.pauseFor(60 * MINUTE);
        break;
      case 'pauseUntilResumed':
        pause?.pauseUntilResumed();
        break;
      case 'resume':
        pause?.resume();
        break;
      case 'pair':
        if (this.app) deps.shell.open(`http://127.0.0.1:${deps.config.port}/pairing`);
        break;
      case 'toggleRemote':
        if (this.settings) this.setRemote(this.deps.remote.status().state === 'off');
        break;
      case 'openFolder':
        if (this.app) deps.shell.open(this.app.layout.originals);
        break;
      case 'quit':
        await this.stop(0);
        return;
    }
    this.refresh();
  }

  private async startServing(): Promise<void> {
    if (this.stopping) return;
    let app: App;
    try {
      // Requests can only arrive after listen(), by which time `pause` is set.
      app = await this.deps.createApp(() => this.pause?.snapshot() ?? IDLE);
    } catch (err) {
      if (!(err instanceof BackupDriveMissingError)) throw err;
      this.driveMissing = true;
      // Never create an empty backup in the drive's place: wait for it to come back.
      this.refresh();
      this.retryTimer = setTimeout(() => {
        this.startServing().catch((e: unknown) => {
          this.fail(e);
        });
      }, DRIVE_RETRY_MS);
      return;
    }
    this.app = app;
    this.driveMissing = false;
    this.settings = new SettingsRepo(app.db);
    this.pause = new PauseController(this.settings, this.deps.now);
    try {
      await app.server.listen({ host: '0.0.0.0', port: this.deps.config.port });
    } catch (err) {
      // Usually EADDRINUSE: another copy is already running.
      this.fail(err);
      return;
    }
    // Quit while the port was opening: the database may already be closed, so start no background work.
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- stop() can run during the await
    if (this.stopping) return;
    // The tunnel forwards to the port that is now open, and only on the user's say-so (kept across restarts).
    if (this.settings.get(REMOTE_KEY) === '1') this.deps.remote.start();
    app.ocr.start();
    app.durations.start();
    const backUp = () => {
      app.backupDatabase().catch((err: unknown) => {
        this.deps.log('database backup failed', err);
      });
    };
    backUp();
    this.timers.push(
      setInterval(() => {
        this.guarded('auto-pause sample', () => {
          this.tick();
        });
        // The task starts at logon, often before Wi-Fi is up: keep the shown address current.
        this.deps.lanAddress().then(
          (address) => (this.address = address),
          () => undefined,
        );
      }, this.deps.config.autoPause.sampleSeconds * 1000),
      setInterval(() => {
        this.guarded('upload housekeeping', () => app.expireUploads());
        backUp();
      }, HOUSEKEEPING_MS),
    );
    this.refresh();
  }

  private setRemote(on: boolean): void {
    if (on) {
      this.settings?.set(REMOTE_KEY, '1');
      this.deps.remote.start();
    } else {
      this.settings?.delete(REMOTE_KEY);
      this.deps.remote.stop();
    }
  }

  /** A throw inside a timer callback would be an uncaught exception and stop the whole server. */
  private guarded(what: string, work: () => unknown): void {
    try {
      work();
    } catch (err) {
      this.deps.log(`${what} failed`, err);
    }
  }

  private refresh(): void {
    this.deps.tray.show(this.view());
  }

  private view() {
    return trayView(
      this.status(),
      `${this.address}:${this.deps.config.port}`,
      undefined,
      this.deps.remote.status(),
    );
  }

  private fail(err: unknown): void {
    this.deps.log('Almirah stopped', err);
    void this.stop(1);
  }
}

const IDLE: ServerStateSnapshot = { state: 'running', pausedUntil: null };
