/* eslint-disable @typescript-eslint/unbound-method -- asserting on vi mocks of interface methods */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, type App } from '../app.js';
import type { Config } from '../config.js';
import type { ResourceMonitor } from '../platform/resourceMonitor.js';
import type { DesktopShell } from '../platform/shell.js';
import type { TrayController } from '../platform/tray.js';
import { BackupDriveMissingError } from '../storage/layout.js';
import { GB, T0, tempRoot } from '../testing/harness.js';
import type { RemoteStatus } from '../net/remoteAccess.js';
import { Runtime } from './runtime.js';
import type { TrayAction, TrayView } from './trayView.js';

const MIN = 60_000;
const CALM = { freeBytes: 8 * GB, cpuPercent: 5 };
const LOADED = { freeBytes: 0.5 * GB, cpuPercent: 99 };

const config: Config = {
  root: 'unused',
  port: 50123,
  tools: { ffmpeg: 'ffmpeg', tesseract: 'tesseract', cloudflared: 'cloudflared' },
  autoPause: {
    sampleSeconds: 10,
    enterFreeBytes: 1.5 * GB,
    enterCpuPercent: 80,
    enterSamples: 3,
    exitFreeBytes: 2 * GB,
    exitCpuPercent: 50,
    exitSamples: 6,
  },
};

const apps: App[] = [];
afterEach(async () => {
  for (const a of apps.splice(0)) await a.close().catch(() => undefined);
});

/** A real app (real SQLite and layout on a temp root) whose HTTP listen is stubbed. */
async function realApp(): Promise<App> {
  const app = await createApp({
    root: tempRoot(),
    serverState: () => ({ state: 'running', pausedUntil: null }),
    pairingTarget: () => Promise.resolve({ host: '192.168.1.50', port: 47322 }),
  });
  vi.spyOn(app.server, 'listen').mockResolvedValue(undefined);
  vi.spyOn(app, 'expireUploads');
  vi.spyOn(app, 'backupDatabase').mockResolvedValue(undefined);
  apps.push(app);
  return app;
}

function setup(createAppImpl: () => Promise<App>) {
  const views: TrayView[] = [];
  let onAction: (a: TrayAction) => void = () => undefined;
  const tray: TrayController = {
    start: vi.fn((view: TrayView, cb: (a: TrayAction) => void) => {
      views.push(view);
      onAction = cb;
      return Promise.resolve();
    }),
    show: vi.fn((view: TrayView) => {
      views.push(view);
    }),
    close: vi.fn(() => Promise.resolve()),
  };
  const shell: DesktopShell = { open: vi.fn() };
  const sample = { value: CALM };
  const monitor: ResourceMonitor = { sample: () => sample.value };
  const exit = vi.fn();
  const log = vi.fn();
  const clock = { ms: T0 };
  const createAppFn = vi.fn(createAppImpl);
  const tunnel = { status: { state: 'off' } as RemoteStatus };
  const remote = {
    start: vi.fn(() => {
      tunnel.status = { state: 'starting' };
    }),
    stop: vi.fn(() => {
      tunnel.status = { state: 'off' };
    }),
    status: () => tunnel.status,
  };
  const rt = new Runtime({
    config,
    remote,
    tray,
    shell,
    monitor,
    lanAddress: () => Promise.resolve('192.168.1.9'),
    createApp: createAppFn,
    now: () => new Date(clock.ms),
    log,
    exit,
  });
  return {
    rt,
    tray,
    shell,
    exit,
    log,
    views,
    sample,
    clock,
    createAppFn,
    remote,
    tunnel,
    last: () => views[views.length - 1],
    act: async (a: TrayAction) => {
      onAction(a);
      await vi.advanceTimersByTimeAsync(0);
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Runtime', () => {
  it('reports starting (not drive missing) before the app is up', () => {
    const s = setup(() => new Promise<never>(() => undefined));
    expect(s.rt.status()).toEqual({ kind: 'starting' });
  });

  it('starts serving: listens on 0.0.0.0 at the configured port and shows Running', async () => {
    const app = await realApp();
    const s = setup(() => Promise.resolve(app));
    await s.rt.start();
    expect(app.server.listen).toHaveBeenCalledWith({ host: '0.0.0.0', port: 50123 });
    expect(s.last()).toMatchObject({ tone: 'running', tooltip: 'Almirah: Running\n192.168.1.9:50123' });
    expect(s.rt.status()).toMatchObject({ kind: 'serving' });
  });

  it('tray pause/resume actions drive the pause controller and refresh the tray', async () => {
    const app = await realApp();
    const s = setup(() => Promise.resolve(app));
    await s.rt.start();
    await s.act('pause30');
    expect(s.last()).toMatchObject({ tone: 'paused' });
    expect(s.last()?.label).toMatch(/Paused until/);
    await s.act('pauseUntilResumed');
    expect(s.last()?.label).toBe('Paused until you resume');
    await s.act('resume');
    expect(s.last()?.tone).toBe('running');
    await s.act('pause60');
    expect(s.rt.status()).toMatchObject({
      snapshot: { state: 'paused', pausedUntil: new Date(T0 + 60 * MIN) },
    });
  });

  it('a timed pause ends on its own and the tray shows it at the next tick', async () => {
    const app = await realApp();
    const s = setup(() => Promise.resolve(app));
    await s.rt.start();
    await s.act('pause30');
    s.clock.ms += 31 * MIN;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(s.last()?.tone).toBe('running');
  });

  it('pair opens the loopback pairing page; openFolder opens the originals folder', async () => {
    const app = await realApp();
    const s = setup(() => Promise.resolve(app));
    await s.rt.start();
    await s.act('pair');
    expect(s.shell.open).toHaveBeenCalledWith('http://127.0.0.1:50123/pairing');
    await s.act('openFolder');
    expect(s.shell.open).toHaveBeenLastCalledWith(app.layout.originals);
  });

  it('internet access is off until the tray switch is used, and the choice survives a restart', async () => {
    const root = tempRoot();
    const open = () =>
      createApp({
        root,
        serverState: () => ({ state: 'running', pausedUntil: null }),
        pairingTarget: () => Promise.resolve({ host: '192.168.1.50', port: 47322 }),
      }).then((app) => {
        vi.spyOn(app.server, 'listen').mockResolvedValue(undefined);
        vi.spyOn(app, 'backupDatabase').mockResolvedValue(undefined);
        apps.push(app);
        return app;
      });
    const first = setup(open);
    await first.rt.start();
    expect(first.remote.start).not.toHaveBeenCalled();
    expect(first.last()?.remoteOn).toBe(false);

    await first.act('toggleRemote');
    expect(first.remote.start).toHaveBeenCalledTimes(1);
    expect(first.last()?.remoteOn).toBe(true);
    await apps.pop()?.close();

    const second = setup(open);
    await second.rt.start();
    expect(second.remote.start).toHaveBeenCalledTimes(1); // switched on by the saved choice

    await second.act('toggleRemote');
    expect(second.remote.stop).toHaveBeenCalledTimes(1);
    expect(second.last()?.remoteOn).toBe(false);
    await apps.pop()?.close();

    const third = setup(open);
    await third.rt.start();
    expect(third.remote.start).not.toHaveBeenCalled();
  });

  it('shows why internet access is not working, and stops the tunnel on quit', async () => {
    const app = await realApp();
    const s = setup(() => Promise.resolve(app));
    await s.rt.start();
    s.tunnel.status = { state: 'problem', problem: 'Internet access needs cloudflared.' };
    await vi.advanceTimersByTimeAsync(10_000);
    expect(s.last()).toMatchObject({ detail: 'Internet access needs cloudflared.', remoteOn: true });
    await s.rt.stop();
    expect(s.remote.stop).toHaveBeenCalled();
  });

  it('quit closes the app and the tray, then exits 0, once', async () => {
    const app = await realApp();
    const closeSpy = vi.spyOn(app, 'close');
    const s = setup(() => Promise.resolve(app));
    await s.rt.start();
    await s.act('quit');
    await s.rt.stop();
    // Closing waits for the text worker to finish its real disk work first.
    await vi.waitFor(() => {
      expect(s.exit).toHaveBeenCalled();
    });
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(s.tray.close).toHaveBeenCalledTimes(1);
    expect(s.exit).toHaveBeenCalledTimes(1);
    expect(s.exit).toHaveBeenCalledWith(0);
    // timers are cleared: no more samples after quitting
    const shows = vi.mocked(s.tray.show).mock.calls.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(vi.mocked(s.tray.show).mock.calls.length).toBe(shows);
  });

  it('logs, still closes the tray and exits if app.close throws', async () => {
    const app = await realApp();
    vi.spyOn(app, 'close').mockRejectedValueOnce(new Error('boom'));
    const s = setup(() => Promise.resolve(app));
    await s.rt.start();
    await s.rt.stop(3);
    expect(s.tray.close).toHaveBeenCalled();
    expect(s.exit).toHaveBeenCalledWith(3);
  });

  it('drive missing: error tray view, actions are inert, retry after 30 s succeeds', async () => {
    const app = await realApp();
    let drive = false;
    const s = setup(() =>
      drive ? Promise.resolve(app) : Promise.reject(new BackupDriveMissingError('E:\\A')),
    );
    await s.rt.start();
    expect(s.last()).toMatchObject({ tone: 'error', ready: false });
    expect(s.rt.status()).toEqual({ kind: 'driveMissing', root: 'unused' });
    await s.act('pair');
    await s.act('openFolder');
    await s.act('pause30');
    expect(s.shell.open).not.toHaveBeenCalled();
    expect(s.last()?.tone).toBe('error');

    await vi.advanceTimersByTimeAsync(29_999);
    expect(s.createAppFn).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(s.createAppFn).toHaveBeenCalledTimes(2); // still missing: retried, failed again
    expect(s.last()?.tone).toBe('error');

    drive = true;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(s.createAppFn).toHaveBeenCalledTimes(3);
    expect(app.server.listen).toHaveBeenCalledTimes(1);
    expect(s.last()?.tone).toBe('running');
    expect(s.exit).not.toHaveBeenCalled();
  });

  it('quitting while waiting for the drive stops the retry', async () => {
    const s = setup(() => Promise.reject(new BackupDriveMissingError('E:\\A')));
    await s.rt.start();
    await s.act('quit');
    await vi.advanceTimersByTimeAsync(120_000);
    expect(s.createAppFn).toHaveBeenCalledTimes(1);
    expect(s.exit).toHaveBeenCalledWith(0);
  });

  it('a non-drive createApp error is fatal: start rejects', async () => {
    const s = setup(() => Promise.reject(new Error('corrupt db')));
    await expect(s.rt.start()).rejects.toThrow('corrupt db');
  });

  it('a listen failure (port in use) is logged and exits 1', async () => {
    const app = await realApp();
    vi.spyOn(app.server, 'listen').mockRejectedValue(new Error('EADDRINUSE'));
    const s = setup(() => Promise.resolve(app));
    await s.rt.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(s.log).toHaveBeenCalledWith('Almirah stopped', expect.any(Error));
    expect(s.exit).toHaveBeenCalledWith(1);
  });

  it('tick before serving is a no-op', async () => {
    const s = setup(() => Promise.reject(new BackupDriveMissingError('x')));
    await s.rt.start();
    const shows = vi.mocked(s.tray.show).mock.calls.length;
    expect(() => {
      s.rt.tick();
    }).not.toThrow();
    expect(vi.mocked(s.tray.show).mock.calls.length).toBe(shows);
  });

  it('tick feeds the policy: busy after 3 overloaded samples, calm again after 6, never overriding a pause', async () => {
    const app = await realApp();
    const s = setup(() => Promise.resolve(app));
    await s.rt.start();
    s.sample.value = LOADED;
    s.rt.tick();
    s.rt.tick();
    expect(s.last()?.tone).toBe('running');
    s.rt.tick();
    expect(s.last()?.tone).toBe('busy');
    await s.act('pause30');
    expect(s.last()?.tone).toBe('paused'); // paused beats busy
    await s.act('resume');
    expect(s.last()?.tone).toBe('busy');
    s.sample.value = CALM;
    for (let i = 0; i < 5; i++) s.rt.tick();
    expect(s.last()?.tone).toBe('busy');
    s.rt.tick();
    expect(s.last()?.tone).toBe('running');
  });

  it('the sampling interval fires every sampleSeconds and auto-pause can enter mid-job', async () => {
    const app = await realApp();
    const s = setup(() => Promise.resolve(app));
    await s.rt.start();
    s.sample.value = LOADED;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(s.last()?.tone).toBe('running');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(s.last()?.tone).toBe('busy');
  });

  it('housekeeping expires uploads hourly', async () => {
    const app = await realApp();
    const s = setup(() => Promise.resolve(app));
    await s.rt.start();
    await vi.advanceTimersByTimeAsync(59 * MIN);
    expect(app.expireUploads).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(MIN);
    expect(app.expireUploads).toHaveBeenCalledTimes(1);
  });

  it('copies the database at start and then with the hourly housekeeping', async () => {
    const app = await realApp();
    const s = setup(() => Promise.resolve(app));
    await s.rt.start();
    expect(app.backupDatabase).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60 * MIN);
    expect(app.backupDatabase).toHaveBeenCalledTimes(2);
  });

  it('a tray action that throws is logged, not crashed', async () => {
    const app = await realApp();
    const s = setup(() => Promise.resolve(app));
    await s.rt.start();
    vi.mocked(s.shell.open).mockImplementation(() => {
      throw new Error('no explorer');
    });
    await s.act('pair');
    expect(s.log).toHaveBeenCalledWith('tray action pair failed', expect.any(Error));
  });
});
