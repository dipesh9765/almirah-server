import { describe, expect, it } from 'vitest';
import { PollingLoop } from './pollingLoop.js';

const until = async (f: () => boolean) => {
  for (let i = 0; i < 200 && !f(); i++) await new Promise((r) => setTimeout(r, 5));
};

describe('PollingLoop', () => {
  it('keeps going after a step throws, waiting the failure time and logging', async () => {
    let calls = 0;
    const logs: string[] = [];
    const loop = new PollingLoop(
      () => {
        calls++;
        return calls === 1 ? Promise.reject(new Error('disk')) : Promise.resolve(1);
      },
      (m) => logs.push(m),
      'x',
      () => 1,
    );
    loop.start();
    await until(() => calls >= 3);
    await loop.stop();
    expect(calls).toBeGreaterThanOrEqual(3);
    expect(logs[0]).toBe('x failed; trying again later');
  });
  it('stop ends a long sleep at once, and a second start is a no-op', async () => {
    let calls = 0;
    const loop = new PollingLoop(
      () => {
        calls++;
        return Promise.resolve(60_000);
      },
      () => undefined,
      'x',
      () => 1,
    );
    loop.start();
    loop.start();
    await until(() => calls >= 1);
    const t = Date.now();
    await loop.stop();
    expect(Date.now() - t).toBeLessThan(1000);
    expect(calls).toBe(1);
  });
});
