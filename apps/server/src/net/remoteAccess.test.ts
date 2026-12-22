import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RemoteAccess, type SpawnTunnel } from './remoteAccess.js';

class FakeChild extends EventEmitter {
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  kill = vi.fn(() => true);
  say(text: string) {
    this.stderr.emit('data', Buffer.from(text));
  }
}

function setup(over: { named?: { tunnelToken: string; publicUrl: string }; commands?: string[] } = {}) {
  const children: FakeChild[] = [];
  const calls: Array<{ command: string; args: string[]; env: NodeJS.ProcessEnv }> = [];
  const missing = new Set<string>();
  const spawnTunnel: SpawnTunnel = (command, args, env) => {
    calls.push({ command, args, env });
    const child = new FakeChild();
    children.push(child);
    if (missing.has(command)) {
      queueMicrotask(() => child.emit('error', Object.assign(new Error('nope'), { code: 'ENOENT' })));
    }
    return child as unknown as ChildProcess;
  };
  const log = vi.fn();
  const remote = new RemoteAccess({
    port: 47322,
    commands: over.commands ?? ['cloudflared'],
    named: over.named,
    log,
    spawnTunnel,
  });
  return { remote, children, calls, missing, log, last: () => children[children.length - 1]! };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

const BANNER = `2026-12-22T10:00:00Z INF |  Your quick Tunnel has been created! Visit it at:
|  https://quiet-river-lamp-cake.trycloudflare.com                    |`;

describe('RemoteAccess (quick tunnel)', () => {
  it('is off until started, then forwards to the local port and reports the address from cloudflared', () => {
    const s = setup();
    expect(s.remote.status()).toEqual({ state: 'off' });
    expect(s.remote.url()).toBeNull();
    s.remote.start();
    expect(s.remote.status()).toEqual({ state: 'starting' });
    expect(s.calls[0]?.args).toEqual(['tunnel', '--no-autoupdate', '--url', 'http://127.0.0.1:47322']);
    s.last().say('INF Requesting new quick Tunnel on trycloudflare.com...');
    expect(s.remote.url()).toBeNull();
    s.last().say(BANNER);
    expect(s.remote.status()).toEqual({
      state: 'on',
      url: 'https://quiet-river-lamp-cake.trycloudflare.com',
    });
    expect(s.remote.url()).toBe('https://quiet-river-lamp-cake.trycloudflare.com');
  });

  it('ignores the error message that names Cloudflare itself, and an address split across chunks', () => {
    const s = setup();
    s.remote.start();
    s.last().say('ERR failed to request quick Tunnel: Post "https://api.trycloudflare.com/tunnel": EOF');
    expect(s.remote.url()).toBeNull();
    s.last().say('|  https://quiet-riv');
    expect(s.remote.url()).toBeNull();
    s.last().say('er-lamp-cake.trycloudflare.com   |');
    expect(s.remote.url()).toBe('https://quiet-river-lamp-cake.trycloudflare.com');
  });

  it('does not start a second program when started twice', () => {
    const s = setup();
    s.remote.start();
    s.remote.start();
    expect(s.children).toHaveLength(1);
  });

  it('stop ends the program and the address stops being offered', () => {
    const s = setup();
    s.remote.start();
    s.last().say(BANNER);
    const child = s.last();
    s.remote.stop();
    expect(child.kill).toHaveBeenCalled();
    expect(s.remote.status()).toEqual({ state: 'off' });
    expect(s.remote.url()).toBeNull();
    child.emit('exit', 0); // a late exit must not bring it back
    vi.advanceTimersByTime(10 * 60_000);
    expect(s.children).toHaveLength(1);
  });

  it('restarts after a crash with growing waits, dropping the dead address meanwhile', () => {
    const s = setup();
    s.remote.start();
    s.last().say(BANNER);
    s.last().emit('exit', 1);
    expect(s.remote.url()).toBeNull();
    expect(s.remote.status()).toEqual({ state: 'starting' });
    vi.advanceTimersByTime(4_999);
    expect(s.children).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(s.children).toHaveLength(2);
    s.last().emit('exit', 1); // died at once: wait twice as long
    vi.advanceTimersByTime(9_999);
    expect(s.children).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(s.children).toHaveLength(3);
    s.last().say(BANNER.replace('quiet-river', 'new-name'));
    expect(s.remote.url()).toBe('https://new-name-lamp-cake.trycloudflare.com');
  });

  it('starts the wait over after a long healthy run', () => {
    const s = setup();
    s.remote.start();
    s.last().emit('exit', 1);
    vi.advanceTimersByTime(5_000);
    s.last().emit('exit', 1);
    vi.advanceTimersByTime(10_000);
    expect(s.children).toHaveLength(3);
    s.last().say(BANNER);
    vi.advanceTimersByTime(5 * 60_000);
    s.last().emit('exit', 1);
    vi.advanceTimersByTime(5_000);
    expect(s.children).toHaveLength(4);
  });

  it('restarts a program that never printed an address', () => {
    const s = setup();
    s.remote.start();
    const first = s.last();
    vi.advanceTimersByTime(90_000);
    expect(first.kill).toHaveBeenCalled();
  });

  it('tries the next place when cloudflared is not where the first command says', async () => {
    const s = setup({ commands: ['cloudflared', 'C:\\cf\\cloudflared.exe'] });
    s.missing.add('cloudflared');
    s.remote.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(s.calls.map((c) => c.command)).toEqual(['cloudflared', 'C:\\cf\\cloudflared.exe']);
    s.last().say(BANNER);
    expect(s.remote.status().state).toBe('on');
  });

  it('says cloudflared is missing when no place has it, and does not keep retrying', async () => {
    const s = setup({ commands: ['cloudflared', 'C:\\cf\\cloudflared.exe'] });
    s.missing.add('cloudflared').add('C:\\cf\\cloudflared.exe');
    s.remote.start();
    await vi.advanceTimersByTimeAsync(0);
    const status = s.remote.status();
    expect(status.state).toBe('problem');
    expect(status.state === 'problem' && status.problem).toContain('cloudflared');
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(s.children).toHaveLength(2);
    // switching it off and on again looks once more (the user may have installed it meanwhile)
    s.remote.stop();
    s.missing.clear();
    s.remote.start();
    expect(s.calls).toHaveLength(3);
  });
});

describe('RemoteAccess (fixed address)', () => {
  const named = { tunnelToken: 'secret-token', publicUrl: 'https://almirah.example.com' };

  it('runs the named tunnel with its token in the environment, never on the command line', () => {
    const s = setup({ named });
    s.remote.start();
    expect(s.calls[0]?.args).toEqual(['tunnel', '--no-autoupdate', 'run']);
    expect(s.calls[0]?.args.join(' ')).not.toContain('secret-token');
    expect(s.calls[0]?.env.TUNNEL_TOKEN).toBe('secret-token');
  });

  it('offers the fixed address once cloudflared has connected, and not before', () => {
    const s = setup({ named });
    s.remote.start();
    s.last().say('INF Starting tunnel');
    expect(s.remote.url()).toBeNull();
    s.last().say('INF Registered tunnel connection connIndex=0');
    expect(s.remote.url()).toBe('https://almirah.example.com');
  });
});
