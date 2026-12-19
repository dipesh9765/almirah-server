import { describe, expect, it } from 'vitest';
import { runTool, ToolError } from './tool.js';

const node = (code: string, opts: Partial<Parameters<typeof runTool>[2]> = {}) =>
  runTool(process.execPath, ['-e', code], { timeoutMs: 20_000, ...opts });
const kindOf = async (p: Promise<unknown>) => {
  const err: unknown = await p.catch((e: unknown) => e);
  expect(err).toBeInstanceOf(ToolError);
  return (err as ToolError).kind;
};

describe('runTool', () => {
  it('returns stdout (unicode intact)', async () => {
    expect(await node(`process.stdout.write('hi छुट्टी')`)).toBe('hi छुट्टी');
  });
  it('non-zero exit is failed, with stderr in the message', async () => {
    const err: unknown = await node(`console.error('boom'); process.exit(3)`).catch((e: unknown) => e);
    expect((err as ToolError).kind).toBe('failed');
    expect((err as ToolError).message).toContain('boom');
  });
  it('a missing binary is missing', async () => {
    expect(await kindOf(runTool('almirah-no-such-tool-xyz', [], { timeoutMs: 5000 }))).toBe('missing');
  });
  it('a hung process times out', async () => {
    expect(await kindOf(node('setInterval(() => {}, 1000)', { timeoutMs: 200 }))).toBe('timeout');
  });
  it('already-aborted signal never starts the process', async () => {
    expect(await kindOf(node('process.exit(0)', { signal: AbortSignal.abort() }))).toBe('aborted');
  });
  it('abort during the run kills it', async () => {
    const c = new AbortController();
    const p = node(`console.log('up'); setInterval(() => {}, 1000)`, { signal: c.signal });
    queueMicrotask(() =>
      setTimeout(() => {
        c.abort();
      }, 300),
    );
    expect(await kindOf(p)).toBe('aborted');
  });
  it('env is merged over the parent environment', async () => {
    const out = await node(`process.stdout.write(process.env.ALM_X + ':' + (process.env.PATH ? 'p' : ''))`, {
      env: { ALM_X: '1' },
    });
    expect(out).toBe('1:p');
  });
});
