import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { CREATE_DEFAULTS, GB, bytes, makeHarness } from '../testing/harness.js';

describe('POST /pair', () => {
  it('pairs with a valid code and the token then works', async () => {
    const h = await makeHarness();
    const res = await h.pairDevice('मेरा फोन');
    expect(res.token.length).toBeGreaterThan(20);
    expect((await h.call('GET', '/status', { token: res.token })).status).toBe(200);
  });
  it('401 for a wrong code, 400 for malformed bodies', async () => {
    const h = await makeHarness();
    const code = 'Z'.repeat(32);
    expect((await h.call('POST', '/pair', { token: null, payload: { code, deviceName: 'p' } })).status).toBe(
      401,
    );
    for (const payload of [
      {},
      { code: 'short', deviceName: 'p' },
      { code, deviceName: '' },
      { code, deviceName: 5 },
      'text',
    ]) {
      const res = await h.call('POST', '/pair', { token: null, payload });
      expect(res.status).toBe(400);
      expect(res.body.error).toBe('invalid_request');
    }
  });
  it('a code cannot be reused over HTTP', async () => {
    const h = await makeHarness();
    const code = h.app.pairing.issueCode();
    const ok = await h.call('POST', '/pair', { token: null, payload: { code, deviceName: 'p' } });
    const again = await h.call('POST', '/pair', { token: null, payload: { code, deviceName: 'p' } });
    expect([ok.status, again.status]).toEqual([200, 401]);
  });
  it('429 with Retry-After once the per-IP limit is hit', async () => {
    const h = await makeHarness(); // harness already used 1 request
    let last = await h.call('POST', '/pair', {
      token: null,
      payload: { code: 'Q'.repeat(32), deviceName: 'p' },
    });
    for (let i = 0; i < 9; i++)
      last = await h.call('POST', '/pair', {
        token: null,
        payload: { code: 'Q'.repeat(32), deviceName: 'p' },
      });
    expect(last.status).toBe(429);
    expect(last.body).toMatchObject({ error: 'rate_limited', retryAfterSeconds: 60 });
    expect(last.headers['retry-after']).toBe('60');
  });
  it('re-pair with deviceId keeps the id and invalidates the old token over HTTP', async () => {
    const h = await makeHarness();
    const re = await h.pairDevice('Phone', h.deviceId);
    expect(re.deviceId).toBe(h.deviceId);
    expect((await h.call('GET', '/status')).status).toBe(401); // old token
    expect((await h.call('GET', '/status', { token: re.token })).status).toBe(200);
  });
});

describe('authentication on every protected route', () => {
  const routes: Array<['GET' | 'POST' | 'PUT', string]> = [
    ['GET', '/status'],
    ['POST', '/files/check'],
    ['POST', '/uploads'],
    ['GET', '/uploads/abc'],
    ['PUT', '/uploads/abc'],
  ];
  it.each(routes)('%s %s -> 401 without or with a bad token', async (method, url) => {
    const h = await makeHarness();
    const headers = { 'content-type': 'application/octet-stream', 'upload-offset': '0' };
    for (const token of [null, 'wrong-token', '']) {
      const res = await h.call(method, url, {
        token,
        headers,
        payload: method === 'GET' ? undefined : Buffer.alloc(0),
      });
      expect(res.status).toBe(401);
      expect(res.body.error).toBe('unauthorized');
    }
    for (const authorization of ['Bearer', 'Bearer ', 'Basic abc', 'abc']) {
      const res = await h.call(method, url, { token: null, headers: { ...headers, authorization } });
      expect(res.status).toBe(401);
    }
  });
});

describe('GET /status', () => {
  it('reports running state, free space and server time', async () => {
    const h = await makeHarness();
    h.free.bytes = 12345;
    const res = await h.call('GET', '/status');
    expect(res.body).toEqual({
      apiVersion: 1,
      state: 'running',
      pausedUntil: null,
      freeBytes: 12345,
      serverTime: new Date(h.clock.ms).toISOString(),
    });
  });
  it('still answers while paused', async () => {
    const h = await makeHarness();
    h.state.value = { state: 'paused', pausedUntil: new Date(h.clock.ms + 60_000) };
    const res = await h.call('GET', '/status');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      state: 'paused',
      pausedUntil: new Date(h.clock.ms + 60_000).toISOString(),
    });
  });
});

describe('POST /files/check', () => {
  const T = '2023-03-15T12:00:00Z';
  const item = (over: object = {}) => ({ key: 'k', name: 'photo.jpg', size: 10, takenAt: T, ...over });
  const check = (h: Awaited<ReturnType<typeof makeHarness>>, items: object[]) =>
    h.call('POST', '/files/check', { payload: { items } });

  it('empty list -> nothing known', async () => {
    const h = await makeHarness();
    expect((await check(h, [])).body).toEqual({ known: [] });
  });
  it('is conservative: only name + size + second-precision takenAt + file on disk', async () => {
    const h = await makeHarness();
    await h.uploadAll(bytes(10));
    const res = await check(h, [
      item({ key: 'exact' }),
      item({ key: 'millis', takenAt: '2023-03-15T12:00:00.987Z' }),
      item({ key: 'offset-tz', takenAt: '2023-03-15T17:30:00+05:30' }),
      item({ key: 'other-second', takenAt: '2023-03-15T12:00:01Z' }),
      item({ key: 'null-taken', takenAt: null }),
      item({ key: 'other-size', size: 11 }),
      item({ key: 'other-name', name: 'Photo.jpg' }),
    ]);
    expect(res.body.known).toEqual(['exact', 'millis', 'offset-tz']);
  });
  it('null takenAt is never known, even when the stored row has a null takenAt', async () => {
    const h = await makeHarness();
    await h.uploadAll(bytes(10), { takenAt: null });
    expect((await check(h, [item({ takenAt: null })])).body.known).toEqual([]);
  });
  it('a row whose file is missing from disk is not known', async () => {
    const h = await makeHarness();
    await h.uploadAll(bytes(10));
    const { rmSync } = await import('node:fs');
    const row = h.app.db.prepare('SELECT stored_path FROM files').get() as { stored_path: string };
    rmSync(h.app.layout.absolute(row.stored_path));
    expect((await check(h, [item()])).body.known).toEqual([]);
  });
  it('handles Devanagari names', async () => {
    const h = await makeHarness();
    await h.uploadAll(bytes(10), { name: 'फोटो.jpg' });
    expect((await check(h, [item({ name: 'फोटो.jpg' })])).body.known).toEqual(['k']);
  });
  it('400 for malformed bodies', async () => {
    const h = await makeHarness();
    for (const payload of [
      {},
      { items: 'x' },
      { items: [{ key: 'k' }] },
      { items: [item({ size: 0 })] },
      'garbage',
    ]) {
      expect((await h.call('POST', '/files/check', { payload })).status).toBe(400);
    }
  });
});

describe('POST /uploads', () => {
  it('400 on missing or wrongly typed fields and non-JSON', async () => {
    const h = await makeHarness();
    for (const payload of [
      {},
      { ...CREATE_DEFAULTS, size: 0 },
      { ...CREATE_DEFAULTS, size: '10' },
      { ...CREATE_DEFAULTS, name: '' },
      { ...CREATE_DEFAULTS, modifiedAt: 'yesterday' },
      { ...CREATE_DEFAULTS, takenAt: undefined },
    ]) {
      const res = await h.call('POST', '/uploads', { payload });
      expect(res.status).toBe(400);
      expect(res.body.error).toBe('invalid_request');
    }
    const res = await h.call('POST', '/uploads', {
      headers: { 'content-type': 'application/json' },
      payload: '{broken',
    });
    expect(res.status).toBe(400);
  });
  it('413 too_large for an oversized JSON body', async () => {
    const h = await makeHarness();
    const res = await h.call('POST', '/uploads', {
      payload: { ...CREATE_DEFAULTS, name: 'x'.repeat(2 * 1024 * 1024) },
    });
    expect(res.status).toBe(413);
    expect(res.body.error).toBe('too_large');
  });
  it('accepts a file of simulated terabyte size when space allows, 507 otherwise', async () => {
    const h = await makeHarness();
    const size = 4 * 1024 ** 4;
    h.free.bytes = 5 * 1024 ** 4;
    expect((await h.create({ size })).body).toMatchObject({ complete: false, received: 0 });
    h.free.bytes = 1024 ** 4;
    const res = await h.create({ size, assetKey: 'other' });
    expect(res.status).toBe(507);
    expect(res.body.error).toBe('insufficient_storage');
  });
  it('507 when free < size + 1 GB, accepted at exactly size + 1 GB', async () => {
    const h = await makeHarness();
    h.free.bytes = 10 + GB - 1;
    expect((await h.create()).status).toBe(507);
    h.free.bytes = 10 + GB;
    expect((await h.create()).status).toBe(200);
  });
  it('does not leave a row behind after a 507', async () => {
    const h = await makeHarness();
    h.free.bytes = 0;
    await h.create();
    expect(h.app.db.prepare('SELECT COUNT(*) AS n FROM uploads').get()).toEqual({ n: 0 });
  });
});

describe('pause', () => {
  it('503 with remaining seconds and Retry-After for a timed pause (POST and PUT)', async () => {
    const h = await makeHarness();
    const { uploadId } = await h.createState();
    h.state.value = { state: 'paused', pausedUntil: new Date(h.clock.ms + 90_500) };
    for (const res of [await h.create({ assetKey: 'new' }), await h.put(uploadId, 0, bytes(10))]) {
      expect(res.status).toBe(503);
      expect(res.body).toMatchObject({ error: 'paused', retryAfterSeconds: 91 });
      expect(res.headers['retry-after']).toBe('91');
    }
  });
  it('indefinite pause -> 900 seconds', async () => {
    const h = await makeHarness();
    h.state.value = { state: 'paused', pausedUntil: null };
    const res = await h.create();
    expect(res.status).toBe(503);
    expect(res.body.retryAfterSeconds).toBe(900);
    expect(res.headers['retry-after']).toBe('900');
  });
  it('a pause that already ended but is still reported gives at least 1 second', async () => {
    const h = await makeHarness();
    h.state.value = { state: 'paused', pausedUntil: new Date(h.clock.ms - 5000) };
    expect((await h.create()).body.retryAfterSeconds).toBe(1);
  });
  it('GET /uploads/:id and /files/check keep working while paused', async () => {
    const h = await makeHarness();
    const { uploadId } = await h.createState();
    h.state.value = { state: 'paused', pausedUntil: null };
    expect((await h.call('GET', `/uploads/${uploadId}`)).status).toBe(200);
    expect((await h.call('POST', '/files/check', { payload: { items: [] } })).status).toBe(200);
  });
  it('a chunk already streaming when the pause starts is finished; the next chunk is refused', async () => {
    const h = await makeHarness();
    const { uploadId } = await h.createState({ size: 10 });
    const src = new Readable({ read() {} });
    src.push(bytes(4));
    const inflight = h.put(uploadId, 0, src);
    const { statSync } = await import('node:fs');
    const { vi } = await import('vitest');
    await vi.waitFor(() => {
      expect(statSync(h.app.layout.partFile(uploadId)).size).toBe(4);
    });
    h.state.value = { state: 'paused', pausedUntil: null };
    src.push(bytes(10).subarray(4));
    src.push(null);
    const done = await inflight;
    expect(done.status).toBe(200);
    expect(done.body).toMatchObject({ complete: true });
    expect((await h.put(uploadId, 0)).status).toBe(503);
  });
});

describe('PUT /uploads/:id validation', () => {
  it.each([[undefined], ['abc'], ['-1'], ['1.5'], ['1e400'], ['']])(
    'bad Upload-Offset %j -> 400',
    async (offset) => {
      const h = await makeHarness();
      const { uploadId } = await h.createState();
      const headers: Record<string, string> = { 'content-type': 'application/octet-stream' };
      if (offset !== undefined) headers['upload-offset'] = offset;
      const res = await h.call('PUT', `/uploads/${uploadId}`, { headers, payload: bytes(3) });
      expect(res.status).toBe(400);
      expect(res.body.error).toBe('invalid_request');
    },
  );
  it('400 for a JSON body (not a raw stream) and a 4xx for an unsupported content type', async () => {
    const h = await makeHarness();
    const { uploadId } = await h.createState();
    const json = await h.call('PUT', `/uploads/${uploadId}`, {
      headers: { 'content-type': 'application/json', 'upload-offset': '0' },
      payload: '{"a":1}',
    });
    expect(json.status).toBe(400);
    const text = await h.call('PUT', `/uploads/${uploadId}`, {
      headers: { 'content-type': 'text/plain', 'upload-offset': '0' },
      payload: 'hello',
    });
    expect(text.status).toBeGreaterThanOrEqual(400);
    expect(text.status).toBeLessThan(500);
    expect(text.body.error).toBe('invalid_request');
  });
  it('404 for an unknown upload id', async () => {
    const h = await makeHarness();
    expect((await h.put('does-not-exist', 0, bytes(1))).status).toBe(404);
    expect((await h.call('GET', '/uploads/does-not-exist')).body.error).toBe('not_found');
  });
  it('another device gets 404 for GET and PUT and cannot disturb the upload', async () => {
    const h = await makeHarness();
    const { uploadId } = await h.createState();
    const other = await h.pairDevice('Other');
    expect((await h.call('GET', `/uploads/${uploadId}`, { token: other.token })).status).toBe(404);
    expect((await h.put(uploadId, 0, bytes(10), other.token)).status).toBe(404);
    expect((await h.call('GET', `/uploads/${uploadId}`)).body).toMatchObject({
      received: 0,
      complete: false,
    });
  });
  it('the same asset on two devices gets two independent uploads', async () => {
    const h = await makeHarness();
    const other = await h.pairDevice('Other');
    const a = await h.createState();
    const b = await h.createState({}, other.token);
    expect(a.uploadId).not.toBe(b.uploadId);
  });
});
