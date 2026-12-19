import { readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FilesRepo, type NewFile } from '../db/filesRepo.js';
import { bytes, makeHarness, type Harness } from '../testing/harness.js';
import { ThumbnailError, type ThumbnailGenerator } from '../thumbs/thumbnailGenerator.js';

let counter = 0;
/** Insert a row directly so dates (equal, mixed formats) are exact. */
function seed(h: Harness, over: Partial<NewFile> = {}): number {
  counter++;
  return new FilesRepo(h.app.db).insert({
    sha256: counter.toString(16).padStart(64, '0'),
    originalName: `file${counter}.jpg`,
    phonePath: `DCIM/Camera/file${counter}.jpg`,
    storedPath: `originals/x/file${counter}.jpg`,
    mime: 'image/jpeg',
    size: 10,
    category: 'camera',
    takenAt: '2024-05-10T12:00:00Z',
    uploadedAt: '2024-06-15T12:00:00.000Z',
    sourceDeviceId: null,
    ...over,
  });
}

const list = async (h: Harness, qs = '') => {
  const res = await h.call('GET', `/files${qs}`);
  expect(res.status).toBe(200);
  return res.body as {
    items: { id: number; name: string; favorite: boolean; folder: string | null }[];
    nextCursor: string | null;
  };
};
const ids = (r: { items: { id: number }[] }) => r.items.map((i) => i.id);

describe('GET /files paging', () => {
  it('empty library', async () => {
    const h = await makeHarness();
    expect(await list(h)).toEqual({ items: [], nextCursor: null, textPending: 0 });
  });
  it('newest first, folder derived from phone path, null when there is no directory', async () => {
    const h = await makeHarness();
    const a = seed(h, { takenAt: '2024-01-01T12:00:00Z', phonePath: 'file.jpg' });
    const b = seed(h, { takenAt: '2024-02-01T12:00:00Z', phonePath: 'DCIM/Camera/b.jpg' });
    const c = seed(h, { takenAt: null, uploadedAt: '2024-03-01T12:00:00.000Z', phonePath: null });
    const r = await list(h);
    expect(ids(r)).toEqual([c, b, a]);
    expect(r.items.map((i) => i.folder)).toEqual([null, 'DCIM/Camera', null]);
  });
  it('pages across many equal dates visit every row exactly once, id descending', async () => {
    const h = await makeHarness();
    const all = Array.from({ length: 7 }, () => seed(h));
    const seen: number[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const r = await list(h, `?limit=3${cursor ? `&cursor=${cursor}` : ''}`);
      seen.push(...ids(r));
      cursor = r.nextCursor;
      pages++;
    } while (cursor);
    expect(seen).toEqual([...all].reverse());
    expect(pages).toBe(3);
  });
  it('exactly one full page has no next cursor', async () => {
    const h = await makeHarness();
    seed(h);
    seed(h);
    expect((await list(h, '?limit=2')).nextCursor).toBeNull();
  });
  it('mixed taken_at / uploaded_at formats still page completely without repeats', async () => {
    const h = await makeHarness();
    const made = [
      seed(h, { takenAt: '2024-01-01T10:00:00Z' }),
      seed(h, { takenAt: null, uploadedAt: '2024-01-01T10:00:00.000Z' }),
      seed(h, { takenAt: '2024-01-01T10:00:00+05:30' }),
      seed(h, { takenAt: null, uploadedAt: '2024-01-01T10:00:00.999Z' }),
      seed(h, { takenAt: '2024-01-01T10:00:00Z' }),
    ];
    const seen: number[] = [];
    let cursor: string | null = null;
    do {
      const r = await list(h, `?limit=1${cursor ? `&cursor=${cursor}` : ''}`);
      seen.push(...ids(r));
      cursor = r.nextCursor;
    } while (cursor);
    expect([...seen].sort()).toEqual([...made].sort());
    expect(new Set(seen).size).toBe(made.length);
  });
  it('cursor stays stable while newer and same-date rows are inserted', async () => {
    const h = await makeHarness();
    const old = [seed(h), seed(h), seed(h), seed(h), seed(h)];
    const first = await list(h, '?limit=2');
    seed(h, { takenAt: '2025-01-01T12:00:00Z' }); // newer
    seed(h); // same date, higher id
    const rest: number[] = [];
    let cursor = first.nextCursor;
    while (cursor) {
      const r = await list(h, `?limit=2&cursor=${cursor}`);
      rest.push(...ids(r));
      cursor = r.nextCursor;
    }
    expect([...ids(first), ...rest]).toEqual([...old].reverse());
  });
  it('bad cursors and bad limits are 400', async () => {
    const h = await makeHarness();
    seed(h);
    const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
    for (const cursor of [
      '%%%',
      'abc',
      b64([1, 2]),
      b64(['x', 0]),
      b64(['x', 1.5]),
      b64({}),
      b64(['', 1]),
      'A'.repeat(300),
    ]) {
      const res = await h.call('GET', `/files?cursor=${encodeURIComponent(cursor)}`);
      expect(res.status, cursor).toBe(400);
      expect(res.body.error).toBe('invalid_request');
    }
    for (const qs of [
      'limit=0',
      'limit=201',
      'limit=abc',
      'limit=1.5',
      'category=bogus',
      'favorite=0',
      `q=${'x'.repeat(201)}`,
    ])
      expect((await h.call('GET', `/files?${qs}`)).status, qs).toBe(400);
    expect((await h.call('GET', '/files?limit=200')).status).toBe(200);
  });
});

describe('GET /files filters and search', () => {
  it('name substring, case-insensitive, Hindi and duplicate names', async () => {
    const h = await makeHarness();
    const a = seed(h, { originalName: 'IMG_20250101_WhatsApp.jpg' });
    const b = seed(h, { originalName: 'छुट्टी_फोटो.jpg' });
    const c = seed(h, { originalName: 'छुट्टी_फोटो.jpg' }); // duplicate name, different content
    expect(ids(await list(h, '?q=whats'))).toEqual([a]);
    expect(ids(await list(h, '?q=IMG_2025'))).toEqual([a]);
    expect(ids(await list(h, `?q=${encodeURIComponent('फोटो')}`))).toEqual([c, b]);
    expect(ids(await list(h, '?q=nomatchhere'))).toEqual([]);
  });
  it('short terms use LIKE on the name, with % and _ literal', async () => {
    const h = await makeHarness();
    const pct = seed(h, { originalName: '100%.jpg' });
    seed(h, { originalName: 'abc.jpg' });
    const us = seed(h, { originalName: 'a_b.jpg' });
    seed(h, { originalName: 'axb.jpg' });
    expect(ids(await list(h, '?q=%25'))).toEqual([pct]);
    expect(ids(await list(h, '?q=_'))).toEqual([us]);
  });
  it('folder search via the phone path', async () => {
    const h = await makeHarness();
    const a = seed(h, { phonePath: 'Pictures/Screenshots/a.png', originalName: 'a.png' });
    seed(h, { phonePath: 'DCIM/Camera/b.jpg', originalName: 'b.jpg' });
    expect(ids(await list(h, '?q=screenshots'))).toEqual([a]);
  });
  it('year, month and both', async () => {
    const h = await makeHarness();
    const dec25 = seed(h, { takenAt: '2025-12-15T12:00:00Z' });
    const dec24 = seed(h, { takenAt: '2024-12-15T12:00:00Z' });
    const mar25 = seed(h, { takenAt: '2025-03-15T12:00:00Z' });
    expect(ids(await list(h, '?q=2025'))).toEqual([dec25, mar25]);
    expect(ids(await list(h, '?q=december'))).toEqual([dec25, dec24]);
    expect(ids(await list(h, '?q=dec%202025'))).toEqual([dec25]);
    expect(ids(await list(h, '?q=2023'))).toEqual([]);
  });
  it('a date filter combined with a name term', async () => {
    const h = await makeHarness();
    const a = seed(h, { originalName: 'trip.jpg', takenAt: '2025-12-15T12:00:00Z' });
    seed(h, { originalName: 'trip.jpg', takenAt: '2024-12-15T12:00:00Z' });
    expect(ids(await list(h, '?q=trip%202025'))).toEqual([a]);
  });
  it('category and favourite filters, alone and combined', async () => {
    const h = await makeHarness();
    const cam = seed(h, { category: 'camera' });
    const shot = seed(h, { category: 'screenshots' });
    const shotFav = seed(h, { category: 'screenshots' });
    await h.call('PUT', `/files/${shotFav}/favorite`, { payload: { favorite: true } });
    expect(ids(await list(h, '?category=screenshots'))).toEqual([shotFav, shot]);
    expect(ids(await list(h, '?favorite=1'))).toEqual([shotFav]);
    expect(ids(await list(h, '?favorite=1&category=camera'))).toEqual([]);
    expect(ids(await list(h, '?category=camera'))).toEqual([cam]);
  });
  it('kind=video returns videos in every category, and rejects other kinds', async () => {
    const h = await makeHarness();
    const wa = seed(h, { category: 'whatsapp', mime: 'video/mp4' });
    const cam = seed(h, { category: 'camera', mime: 'video/mp4' });
    seed(h, { category: 'camera', mime: 'image/jpeg' });
    expect(ids(await list(h, '?kind=video'))).toEqual([cam, wa]);
    expect(ids(await list(h, '?kind=video&category=camera'))).toEqual([cam]);
    expect((await h.call('GET', '/files?kind=photo')).status).toBe(400);
  });
  it('kind=document returns documents in every category, including WhatsApp', async () => {
    const h = await makeHarness();
    const wa = seed(h, { category: 'whatsapp', mime: 'application/pdf' });
    const doc = seed(h, { category: 'documents', mime: 'text/plain' });
    seed(h, { category: 'whatsapp', mime: 'image/jpeg' });
    expect(ids(await list(h, '?kind=document'))).toEqual([doc, wa]);
  });
  it('punctuation-only and operator-like queries never 500', async () => {
    const h = await makeHarness();
    seed(h);
    for (const q of [
      '"',
      '""',
      '*',
      '***',
      '()',
      '---',
      '-',
      'AND',
      'OR NOT',
      'NEAR(',
      'a:b',
      "'; DROP TABLE files;--",
      '\\',
      '"""',
      '^^^',
      '!!!!',
    ]) {
      const res = await h.call('GET', `/files?q=${encodeURIComponent(q)}`);
      expect(res.status, q).toBe(200);
    }
  });
  it('a filter plus paging keeps the filter on later pages', async () => {
    const h = await makeHarness();
    const wanted = [
      seed(h, { originalName: 'cat1.jpg' }),
      seed(h, { originalName: 'cat2.jpg' }),
      seed(h, { originalName: 'cat3.jpg' }),
    ];
    seed(h, { originalName: 'dog.jpg' });
    const p1 = await list(h, '?q=cat&limit=2');
    const p2 = await list(h, `?q=cat&limit=2&cursor=${p1.nextCursor}`);
    expect([...ids(p1), ...ids(p2)]).toEqual([...wanted].reverse());
    expect(p2.nextCursor).toBeNull();
  });
});

describe('PUT /files/:id/favorite', () => {
  it('sets and clears, returns the summary', async () => {
    const h = await makeHarness();
    const id = seed(h);
    const on = await h.call('PUT', `/files/${id}/favorite`, { payload: { favorite: true } });
    expect(on.status).toBe(200);
    expect(on.body).toMatchObject({ id, favorite: true });
    const off = await h.call('PUT', `/files/${id}/favorite`, { payload: { favorite: false } });
    expect(off.body.favorite).toBe(false);
    // idempotent
    expect((await h.call('PUT', `/files/${id}/favorite`, { payload: { favorite: false } })).status).toBe(200);
  });
  it('404 for an unknown id', async () => {
    const h = await makeHarness();
    const res = await h.call('PUT', '/files/99999/favorite', { payload: { favorite: true } });
    expect(res.status).toBe(404);
    expect(res.body.error).toBe('not_found');
  });
  it('400 for bad ids and bad bodies', async () => {
    const h = await makeHarness();
    const id = seed(h);
    for (const bad of ['abc', '0', '-1', '1.5', '1e3', '99999999999999999999'])
      expect(
        (await h.call('PUT', `/files/${bad}/favorite`, { payload: { favorite: true } })).status,
        bad,
      ).toBe(400);
    // dot segments are normalised away by the router, so they never reach the handler
    expect((await h.call('PUT', '/files/%2e%2e/favorite', { payload: { favorite: true } })).status).toBe(404);
    for (const payload of [{}, { favorite: 'yes' }, { favorite: 1 }, { favorite: null }, 'nope', '[]'])
      expect(
        (await h.call('PUT', `/files/${id}/favorite`, { payload })).status,
        JSON.stringify(payload),
      ).toBe(400);
    expect((await h.call('PUT', `/files/${id}/favorite`)).status).toBe(400);
  });
});

describe('auth on the library routes', () => {
  it('401 without or with a wrong token', async () => {
    const h = await makeHarness();
    const id = seed(h);
    const routes: ['GET' | 'PUT', string][] = [
      ['GET', '/files'],
      ['PUT', `/files/${id}/favorite`],
      ['GET', `/files/${id}/thumb`],
      ['GET', `/files/${id}/content`],
    ];
    for (const [method, url] of routes) {
      for (const token of [null, 'wrong-token']) {
        const res = await h.call(method, url, {
          token,
          payload: method === 'PUT' ? { favorite: true } : undefined,
        });
        expect(res.status, `${method} ${url} ${String(token)}`).toBe(401);
      }
    }
  });
});

describe('thumbnail and content routes', () => {
  class Fake implements ThumbnailGenerator {
    calls = 0;
    mode: 'ok' | 'permanent' | 'transient' = 'ok';
    gate: Promise<void> | null = null;
    supports = (mime: string) => mime.startsWith('image/') || mime.startsWith('video/');
    async generate(_s: string, _m: string, dest: string): Promise<void> {
      this.calls++;
      if (this.gate) await this.gate;
      if (this.mode === 'permanent') throw new ThumbnailError('corrupt', true);
      if (this.mode === 'transient') throw new ThumbnailError('tool missing', false);
      writeFileSync(dest, 'FAKEJPEG');
    }
  }
  async function withFile(size = 1000, over: Parameters<Harness['uploadAll']>[1] = {}) {
    const gen = new Fake();
    const h = await makeHarness(undefined, { thumbnails: gen });
    const data = bytes(size);
    const state = await h.uploadAll(data, { assetKey: `a-${size}`, ...over });
    if (!state.complete) throw new Error('upload incomplete');
    return { h, gen, data, id: state.fileId };
  }
  const raw = (h: Harness, url: string, headers: Record<string, string> = {}) =>
    h.app.server.inject({ method: 'GET', url, headers: { authorization: `Bearer ${h.token}`, ...headers } });

  it('thumb: 200 image/jpeg with immutable cache header, generated once', async () => {
    const { h, gen, id } = await withFile();
    const a = await raw(h, `/files/${id}/thumb`);
    expect(a.statusCode).toBe(200);
    expect(a.headers['content-type']).toBe('image/jpeg');
    expect(a.headers['cache-control']).toBe('private, max-age=31536000, immutable');
    expect(a.body).toBe('FAKEJPEG');
    await raw(h, `/files/${id}/thumb`);
    expect(gen.calls).toBe(1);
  });
  it('thumb: concurrent requests share one generate', async () => {
    const { h, gen, id } = await withFile();
    let release!: () => void;
    gen.gate = new Promise((r) => (release = r));
    const reqs = [1, 2, 3, 4].map(() => raw(h, `/files/${id}/thumb`));
    await new Promise((r) => setImmediate(r));
    release();
    const res = await Promise.all(reqs);
    expect(res.map((r) => r.statusCode)).toEqual([200, 200, 200, 200]);
    expect(gen.calls).toBe(1);
  });
  it('thumb: permanent failure -> 404, .none marker, no second generate', async () => {
    const { h, gen, id } = await withFile();
    gen.mode = 'permanent';
    expect((await raw(h, `/files/${id}/thumb`)).statusCode).toBe(404);
    expect((await raw(h, `/files/${id}/thumb`)).statusCode).toBe(404);
    expect(gen.calls).toBe(1);
    const none: string[] = [];
    for (const d of readdirSync(h.app.layout.thumbs))
      none.push(...readdirSync(join(h.app.layout.thumbs, d)).filter((f) => f.endsWith('.none')));
    expect(none).toHaveLength(1);
  });
  it('thumb: transient failure -> 503 with Retry-After body, retried next time', async () => {
    const { h, gen, id } = await withFile();
    gen.mode = 'transient';
    const bad = await h.call('GET', `/files/${id}/thumb`);
    expect(bad.status).toBe(503);
    expect(bad.body.retryAfterSeconds).toBeGreaterThan(0);
    gen.mode = 'ok';
    expect((await raw(h, `/files/${id}/thumb`)).statusCode).toBe(200);
    expect(gen.calls).toBe(2);
  });
  it('thumb: unsupported mime -> 404 without calling generate', async () => {
    const { h, gen, id } = await withFile(50, {
      mime: 'application/pdf',
      name: 'a.pdf',
      phonePath: 'Documents/a.pdf',
    });
    expect((await raw(h, `/files/${id}/thumb`)).statusCode).toBe(404);
    expect(gen.calls).toBe(0);
  });
  it('thumb: unknown and malformed ids', async () => {
    const { h } = await withFile();
    expect((await raw(h, '/files/99999/thumb')).statusCode).toBe(404);
    expect((await raw(h, '/files/abc/thumb')).statusCode).toBe(400);
  });
  it('thumb: two files with the same name each get their own thumbnail', async () => {
    const gen = new Fake();
    const h = await makeHarness(undefined, { thumbnails: gen });
    const a = await h.uploadAll(bytes(20, 1), { assetKey: 'k1' });
    const b = await h.uploadAll(bytes(20, 2), { assetKey: 'k2' });
    if (!a.complete || !b.complete) throw new Error('incomplete');
    await raw(h, `/files/${a.fileId}/thumb`);
    await raw(h, `/files/${b.fileId}/thumb`);
    expect(gen.calls).toBe(2);
  });

  it('content: 200 full with headers and exact bytes', async () => {
    const { h, data, id } = await withFile(1000, { mime: 'text/html', name: 'x.html' });
    const res = await h.app.server.inject({
      method: 'GET',
      url: `/files/${id}/content`,
      headers: { authorization: `Bearer ${h.token}` },
    });
    expect(res.statusCode).toBe(200);
    expect(res.rawPayload.equals(data)).toBe(true);
    expect(res.headers['accept-ranges']).toBe('bytes');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-type']).toContain('text/html');
    expect(res.headers['content-length']).toBe('1000');
  });
  it('content: 206 range with content-range, and open-ended / suffix', async () => {
    const { h, data, id } = await withFile();
    const a = await h.app.server.inject({
      method: 'GET',
      url: `/files/${id}/content`,
      headers: { authorization: `Bearer ${h.token}`, range: 'bytes=10-19' },
    });
    expect(a.statusCode).toBe(206);
    expect(a.headers['content-range']).toBe('bytes 10-19/1000');
    expect(a.headers['content-length']).toBe('10');
    expect(a.headers['x-content-type-options']).toBe('nosniff');
    expect(a.rawPayload.equals(data.subarray(10, 20))).toBe(true);
    const b = await h.app.server.inject({
      method: 'GET',
      url: `/files/${id}/content`,
      headers: { authorization: `Bearer ${h.token}`, range: 'bytes=990-' },
    });
    expect(b.rawPayload.equals(data.subarray(990))).toBe(true);
    const c = await h.app.server.inject({
      method: 'GET',
      url: `/files/${id}/content`,
      headers: { authorization: `Bearer ${h.token}`, range: 'bytes=-5' },
    });
    expect(c.headers['content-range']).toBe('bytes 995-999/1000');
    expect(c.rawPayload.equals(data.subarray(995))).toBe(true);
  });
  it('content: 416 when the range misses the file', async () => {
    const { h, id } = await withFile();
    const res = await raw(h, `/files/${id}/content`, { range: 'bytes=1000-' });
    expect(res.statusCode).toBe(416);
    expect(res.headers['content-range']).toBe('bytes */1000');
  });
  it('content: size comes from the file on disk (a truncated file is 200 empty, any range 416)', async () => {
    const { h, id } = await withFile(50);
    const row = h.app.db.prepare('SELECT stored_path FROM files WHERE id = ?').get(id) as {
      stored_path: string;
    };
    writeFileSync(h.app.layout.absolute(row.stored_path), '');
    const res = await raw(h, `/files/${id}/content`);
    expect(res.statusCode).toBe(200);
    expect(res.rawPayload.length).toBe(0);
    expect((await raw(h, `/files/${id}/content`, { range: 'bytes=0-' })).statusCode).toBe(416);
  });
  it('content: file missing on disk -> 404; unknown id -> 404; bad id -> 400', async () => {
    const { h, id } = await withFile();
    const row = h.app.db.prepare('SELECT stored_path FROM files WHERE id = ?').get(id) as {
      stored_path: string;
    };
    rmSync(h.app.layout.absolute(row.stored_path));
    expect((await raw(h, `/files/${id}/content`)).statusCode).toBe(404);
    expect((await raw(h, '/files/424242/content')).statusCode).toBe(404);
    expect((await raw(h, '/files/..%2F..%2Fetc/content')).statusCode).toBe(400);
  });
  it('a file uploaded with a Hindi name is listed, searchable and downloadable', async () => {
    const { h, data, id } = await withFile(64, { name: 'छुट्टी.jpg', phonePath: 'DCIM/Camera/छुट्टी.jpg' });
    const found = await list(h, `?q=${encodeURIComponent('छुट्टी')}`);
    expect(ids(found)).toEqual([id]);
    const res = await h.app.server.inject({
      method: 'GET',
      url: `/files/${id}/content`,
      headers: { authorization: `Bearer ${h.token}` },
    });
    expect(res.rawPayload.equals(data)).toBe(true);
  });
  it('the same file uploaded twice at once yields one listed row', async () => {
    const h = await makeHarness();
    const data = bytes(300);
    const [a, b] = await Promise.all([
      h.uploadAll(data, { assetKey: 'p1', name: 'same.jpg' }),
      h.uploadAll(data, { assetKey: 'p2', name: 'same2.jpg' }),
    ]);
    expect(a.complete && b.complete).toBe(true);
    expect((await list(h)).items).toHaveLength(1);
  });
});
