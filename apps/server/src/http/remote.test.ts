import { RemoteResponse } from '@almirah/shared';
import { describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { makeHarness, tempRoot } from '../testing/harness.js';

describe('GET /remote', () => {
  it('needs a paired phone', async () => {
    const h = await makeHarness();
    expect((await h.call('GET', '/remote', { token: null })).status).toBe(401);
    expect((await h.call('GET', '/remote', { token: 'wrong' })).status).toBe(401);
  });

  it('is null while internet access is off', async () => {
    const h = await makeHarness();
    const res = await h.call('GET', '/remote');
    expect(res.status).toBe(200);
    expect(RemoteResponse.parse(res.body)).toEqual({ url: null });
  });

  it('gives the current address, following changes', async () => {
    let url: string | null = null;
    const app = await createApp({
      root: tempRoot(),
      serverState: () => ({ state: 'running', pausedUntil: null }),
      pairingTarget: () => Promise.resolve({ host: '192.168.1.50', port: 47322 }),
      remoteUrl: () => url,
    });
    try {
      const code = app.pairing.issueCode();
      const paired = await app.server.inject({
        method: 'POST',
        url: '/pair',
        payload: { code, deviceName: 'Phone' },
      });
      const { token } = paired.json<{ token: string }>();
      const get = async () =>
        RemoteResponse.parse(
          (
            await app.server.inject({
              method: 'GET',
              url: '/remote',
              headers: { authorization: `Bearer ${token}` },
            })
          ).json(),
        );
      expect(await get()).toEqual({ url: null });
      url = 'https://quiet-river.trycloudflare.com';
      expect(await get()).toEqual({ url });
    } finally {
      await app.close();
    }
  });
});

describe('requests that arrive through the internet tunnel', () => {
  // The tunnel program runs on the laptop, so these arrive from 127.0.0.1 like someone sitting there.
  const tunnelled = { 'cf-connecting-ip': '203.0.113.9', 'x-forwarded-for': '203.0.113.9', 'cf-ray': 'abc' };

  it('cannot see the pairing page, even with a local-looking Host', async () => {
    const h = await makeHarness();
    const local = { host: '127.0.0.1:47322' };
    const direct = await h.app.server.inject({
      method: 'GET',
      url: '/pairing',
      headers: local,
      remoteAddress: '127.0.0.1',
    });
    expect(direct.statusCode).toBe(200);
    for (const [name, value] of Object.entries(tunnelled)) {
      const res = await h.app.server.inject({
        method: 'GET',
        url: '/pairing',
        headers: { ...local, [name]: value },
        remoteAddress: '127.0.0.1',
      });
      expect(res.statusCode, name).toBe(404);
    }
  });

  it('cannot pair a phone, even with a valid code', async () => {
    const h = await makeHarness();
    const code = h.app.pairing.issueCode();
    const res = await h.call('POST', '/pair', {
      token: null,
      headers: tunnelled,
      payload: { code, deviceName: 'Stranger' },
    });
    expect(res.status).toBe(404);
    // the code was not used up, so the real phone at home can still pair with it
    const ok = await h.call('POST', '/pair', { token: null, payload: { code, deviceName: 'Phone' } });
    expect(ok.status).toBe(200);
  });

  it('still serves a paired phone, and still refuses everyone else', async () => {
    const h = await makeHarness();
    expect((await h.call('GET', '/status', { headers: tunnelled })).status).toBe(200);
    expect((await h.call('GET', '/status', { token: null, headers: tunnelled })).status).toBe(401);
    expect((await h.call('GET', '/hello', { token: null, headers: tunnelled })).status).toBe(200);
  });
});
