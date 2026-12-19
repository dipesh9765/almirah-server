import { createHash } from 'node:crypto';
import { HelloResponse, helloProofInput } from '@almirah/shared';
import { describe, expect, it } from 'vitest';
import { makeHarness } from '../testing/harness.js';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const NONCE = 'ab'.repeat(16);

describe('GET /hello', () => {
  it('works with no token and no query, and carries no proof', async () => {
    const h = await makeHarness();
    const res = await h.call('GET', '/hello', { token: null });
    expect(res.status).toBe(200);
    const body = HelloResponse.parse(res.body);
    expect(body).toEqual({ app: 'almirah', apiVersion: body.apiVersion });
    expect(Object.keys(body).sort()).toEqual(['apiVersion', 'app']);
  });
  it('proves knowledge of the token hash for a paired device, without a token', async () => {
    const h = await makeHarness();
    const res = await h.call('GET', `/hello?device=${h.deviceId}&nonce=${NONCE}`, { token: null });
    expect(res.status).toBe(200);
    const body = HelloResponse.parse(res.body);
    expect(body.proof).toBe(sha(helloProofInput(sha(h.token), NONCE)));
    expect(Object.keys(body).sort()).toEqual(['apiVersion', 'app', 'proof']);
    expect(JSON.stringify(res.body)).not.toContain(h.token);
  });
  it('a different nonce gives a different proof', async () => {
    const h = await makeHarness();
    const a = await h.call('GET', `/hello?device=${h.deviceId}&nonce=${NONCE}`, { token: null });
    const b = await h.call('GET', `/hello?device=${h.deviceId}&nonce=${'cd'.repeat(16)}`, { token: null });
    expect(a.body.proof).not.toBe(b.body.proof);
  });
  it('no proof for an unknown device or a missing nonce or a missing device', async () => {
    const h = await makeHarness();
    for (const url of [
      `/hello?device=nobody&nonce=${NONCE}`,
      `/hello?device=${h.deviceId}`,
      `/hello?nonce=${NONCE}`,
    ]) {
      const res = await h.call('GET', url, { token: null });
      expect(res.status).toBe(200);
      expect(res.body.proof).toBeUndefined();
    }
  });
  it('after the device re-pairs with a new token the old token no longer matches', async () => {
    const h = await makeHarness();
    const again = await h.pairDevice('Test Phone', h.deviceId);
    expect(again.deviceId).toBe(h.deviceId);
    expect(again.token).not.toBe(h.token);
    const res = await h.call('GET', `/hello?device=${h.deviceId}&nonce=${NONCE}`, { token: null });
    expect(res.body.proof).not.toBe(sha(helloProofInput(sha(h.token), NONCE)));
    expect(res.body.proof).toBe(sha(helloProofInput(sha(again.token), NONCE)));
  });
  it.each(['abcd', 'AB'.repeat(16), 'ab'.repeat(17), 'zz'.repeat(16), ''])(
    'invalid nonce %j -> 400',
    async (n) => {
      const h = await makeHarness();
      const res = await h.call('GET', `/hello?device=${h.deviceId}&nonce=${n}`, { token: null });
      expect(res.status).toBe(400);
      expect(res.body.error).toBeDefined();
      expect(res.body.proof).toBeUndefined();
    },
  );
});
