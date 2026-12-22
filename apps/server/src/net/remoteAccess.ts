import { spawn, type ChildProcess } from 'node:child_process';

/** Where the winget package puts it; the logon task may not have seen the new PATH yet. */
export const FALLBACK_CLOUDFLARED = 'C:\\Program Files (x86)\\cloudflared\\cloudflared.exe';

// Not api.trycloudflare.com, which cloudflared names in its error messages when it cannot get an address.
const QUICK_URL = /https:\/\/(?!api\.)[a-z0-9-]+\.trycloudflare\.com/;
const NAMED_READY = /Registered tunnel connection/;
const RESTART_MIN_MS = 5_000;
const RESTART_MAX_MS = 5 * 60_000;
/** A tunnel that stayed up this long was healthy, so the next failure starts the backoff over. */
const HEALTHY_MS = 60_000;
/** Cloudflare gives up on a quick tunnel that never answers; so do we. */
const URL_TIMEOUT_MS = 90_000;

export type RemoteStatus =
  | { state: 'off' }
  | { state: 'starting' }
  | { state: 'on'; url: string }
  | { state: 'problem'; problem: string };

/**
 * A tunnel with a fixed address, made once in the Cloudflare dashboard. Without it every restart of the
 * laptop gets a new random address, which a phone that is away from home cannot learn.
 */
export interface NamedTunnel {
  tunnelToken: string;
  publicUrl: string;
}

export interface RemoteOptions {
  /** The laptop's own address the tunnel forwards to. */
  port: number;
  /** Tried in order: the configured program, then the usual install folder. */
  commands: string[];
  named?: NamedTunnel | undefined;
  log: (message: string, err?: unknown) => void;
  spawnTunnel?: SpawnTunnel;
}

export type SpawnTunnel = (command: string, args: string[], env: NodeJS.ProcessEnv) => ChildProcess;

const realSpawn: SpawnTunnel = (command, args, env) =>
  spawn(command, args, { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });

/**
 * Makes this laptop reachable from the internet over HTTPS by running Cloudflare's `cloudflared` program,
 * which dials OUT to Cloudflare: no router setting, no open port. Phones then use the tunnel's address
 * exactly as they use the local one. Restarts the program if it dies.
 */
export class RemoteAccess {
  private child: ChildProcess | undefined;
  private current: RemoteStatus = { state: 'off' };
  private wanted = false;
  private commandIndex = 0;
  private delay = RESTART_MIN_MS;
  private startedAt = 0;
  /** The last of cloudflared's output: the address can arrive split across two chunks. */
  private tail = '';
  private restartTimer: NodeJS.Timeout | undefined;
  private urlTimer: NodeJS.Timeout | undefined;

  constructor(private readonly options: RemoteOptions) {}

  status(): RemoteStatus {
    return this.current;
  }

  /** The address phones can use right now, if any. */
  url(): string | null {
    return this.current.state === 'on' ? this.current.url : null;
  }

  start(): void {
    if (this.wanted) return;
    this.wanted = true;
    this.commandIndex = 0;
    this.delay = RESTART_MIN_MS;
    this.launch();
  }

  stop(): void {
    this.wanted = false;
    clearTimeout(this.restartTimer);
    clearTimeout(this.urlTimer);
    const child = this.child;
    this.child = undefined;
    child?.kill();
    this.set({ state: 'off' });
  }

  private launch(): void {
    const { options } = this;
    const command = options.commands[this.commandIndex];
    if (command === undefined) {
      this.set({
        state: 'problem',
        problem: 'Internet access needs cloudflared. Run setup.bat again to install it.',
      });
      return;
    }
    this.set({ state: 'starting' });
    // The token goes in the environment: command lines are visible to every program on the laptop.
    const args = options.named
      ? ['tunnel', '--no-autoupdate', 'run']
      : ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${options.port}`];
    const env = options.named ? { ...process.env, TUNNEL_TOKEN: options.named.tunnelToken } : process.env;
    let child: ChildProcess;
    try {
      child = (options.spawnTunnel ?? realSpawn)(command, args, env);
    } catch (err) {
      this.onSpawnError(command, err);
      return;
    }
    this.child = child;
    this.tail = '';
    this.startedAt = Date.now();
    const onText = (chunk: Buffer | string) => {
      if (this.child === child) this.onOutput(String(chunk));
    };
    child.stdout?.on('data', onText);
    child.stderr?.on('data', onText);
    child.once('error', (err) => {
      if (this.child !== child) return;
      this.child = undefined;
      this.onSpawnError(command, err);
    });
    child.once('exit', (code) => {
      if (this.child !== child) return; // stop() or a replacement already moved on
      this.child = undefined;
      options.log(`cloudflared exited with code ${String(code)}`);
      this.scheduleRestart();
    });
    clearTimeout(this.urlTimer);
    this.urlTimer = setTimeout(() => {
      if (this.child === child && this.current.state === 'starting') {
        options.log('cloudflared gave no address in time; restarting it');
        child.kill();
      }
    }, URL_TIMEOUT_MS);
  }

  private onOutput(text: string): void {
    if (this.current.state !== 'starting') return;
    this.tail = (this.tail + text).slice(-500);
    const url = this.options.named
      ? NAMED_READY.test(this.tail)
        ? this.options.named.publicUrl
        : undefined
      : QUICK_URL.exec(this.tail)?.[0];
    if (url === undefined) return;
    clearTimeout(this.urlTimer);
    this.set({ state: 'on', url });
  }

  private onSpawnError(command: string, err: unknown): void {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      this.commandIndex += 1; // not installed there: try the next place
      this.launch();
      return;
    }
    this.options.log(`could not start ${command}`, err);
    this.scheduleRestart();
  }

  private scheduleRestart(): void {
    clearTimeout(this.urlTimer);
    if (!this.wanted) return;
    if (Date.now() - this.startedAt >= HEALTHY_MS) this.delay = RESTART_MIN_MS;
    this.set({ state: 'starting' }); // the old address is dead
    this.restartTimer = setTimeout(() => {
      if (this.wanted) this.launch();
    }, this.delay);
    this.delay = Math.min(this.delay * 2, RESTART_MAX_MS);
  }

  private set(next: RemoteStatus): void {
    this.current = next;
  }
}
