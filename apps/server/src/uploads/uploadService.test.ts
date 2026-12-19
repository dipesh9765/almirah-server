import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  truncateSync,
  writeFileSync,
  rmSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { MAX_CHUNK_BYTES } from '@almirah/shared';
import { describe, expect, it, vi } from 'vitest';
import { bytes, fileRows, makeHarness, type Harness } from '../testing/harness.js';

const partCount = (h: Harness) => readdirSync(h.app.layout.tmp).filter((n) => n.endsWith('.part')).length;
const originalsFiles = (h: Harness) =>
  readdirSync(h.app.layout.originals, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => join(e.parentPath, e.name));
const storedAbs = (h: Harness, i = 0) => h.app.layout.absolute(fileRows(h)[i]!.stored_path);

describe('create', () => {
  it('is idempotent on (device, assetKey, size, modifiedAt second) and reports progress', async () => {
    const h = await makeHarness();
    const a = await h.createState({ size: 10 });
    expect(a).toMatchObject({ complete: false, received: 0 });
    await h.put(a.uploadId, 0, bytes(10).subarray(0, 4));
    const b = await h.createState({ size: 10, modifiedAt: '2023-03-15T12:00:00.750Z' });
    expect(b).toEqual({ uploadId: a.uploadId, complete: false, received: 4 });
    expect(h.app.db.prepare('SELECT COUNT(*) AS n FROM uploads').get()).toEqual({ n: 1 });
    expect(partCount(h)).toBe(1);
  });
  it('a different size, modifiedAt or assetKey is a new upload', async () => {
    const h = await makeHarness();
    const ids = new Set([
      (await h.createState()).uploadId,
      (await h.createState({ size: 11 })).uploadId,
      (await h.createState({ modifiedAt: '2023-03-15T12:00:01Z' })).uploadId,
      (await h.createState({ assetKey: 'b' })).uploadId,
    ]);
    expect(ids.size).toBe(4);
  });
  it('a repeat after completion returns complete with the same fileId', async () => {
    const h = await makeHarness();
    const done = await h.uploadAll(bytes(10));
    expect(await h.createState()).toEqual(done);
  });
  it('simultaneous identical creates yield one upload', async () => {
    const h = await makeHarness();
    const [a, b] = await Promise.all([h.createState(), h.createState()]);
    // the second may lose the unique-constraint race; what matters is no duplicate rows
    expect(a.uploadId).toBe(b.uploadId);
    expect(h.app.db.prepare('SELECT COUNT(*) AS n FROM uploads').get()).toEqual({ n: 1 });
  });
});

describe('upload and finalise', () => {
  it('stores a small file under originals/YYYY/MM from takenAt, byte-identical', async () => {
    const h = await makeHarness();
    const data = bytes(10);
    const done = await h.uploadAll(data);
    expect(done).toMatchObject({ complete: true, duplicate: false, received: 10 });
    const rows = fileRows(h);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.stored_path).toBe('originals/2023/03/photo.jpg');
    expect(readFileSync(storedAbs(h))).toEqual(data);
    expect(partCount(h)).toBe(0);
  });
  it('falls back to modifiedAt for the folder when takenAt is null', async () => {
    const h = await makeHarness();
    await h.uploadAll(bytes(10), { takenAt: null, modifiedAt: '2022-11-15T12:00:00Z' });
    expect(fileRows(h)[0]!.stored_path).toBe('originals/2022/11/photo.jpg');
  });
  it('exactly one max-size chunk', async () => {
    const h = await makeHarness();
    const data = bytes(MAX_CHUNK_BYTES);
    const done = await h.uploadAll(data);
    expect(done.complete).toBe(true);
    expect(readFileSync(storedAbs(h)).equals(data)).toBe(true);
  });
  it('several chunks including a last partial chunk are byte-identical', async () => {
    const h = await makeHarness();
    const data = bytes(2 * MAX_CHUNK_BYTES + 5);
    const done = await h.uploadAll(data, {}, MAX_CHUNK_BYTES);
    expect(done).toMatchObject({ complete: true, received: data.length });
    expect(readFileSync(storedAbs(h)).equals(data)).toBe(true);
  });
  it('intermediate responses report progress', async () => {
    const h = await makeHarness();
    const { uploadId } = await h.createState({ size: 9 });
    const data = bytes(9);
    expect((await h.put(uploadId, 0, data.subarray(0, 3))).body).toMatchObject({
      complete: false,
      received: 3,
    });
    expect((await h.put(uploadId, 3, data.subarray(3, 6))).body).toMatchObject({
      complete: false,
      received: 6,
    });
    expect((await h.put(uploadId, 6, data.subarray(6))).body).toMatchObject({ complete: true });
  });
  it('a one-byte file works', async () => {
    const h = await makeHarness();
    expect((await h.uploadAll(Buffer.from([7]))).complete).toBe(true);
    expect(readFileSync(storedAbs(h))).toEqual(Buffer.from([7]));
  });

  it('keeps Devanagari names and numbers different files with the same name', async () => {
    const h = await makeHarness();
    await h.uploadAll(bytes(10, 1), { assetKey: 'a', name: 'फोटो.jpg' });
    await h.uploadAll(bytes(10, 2), { assetKey: 'b', name: 'फोटो.jpg' });
    await h.uploadAll(bytes(10, 3), { assetKey: 'c', name: 'फोटो.jpg' });
    expect(fileRows(h).map((r) => r.stored_path)).toEqual([
      'originals/2023/03/फोटो.jpg',
      'originals/2023/03/फोटो (1).jpg',
      'originals/2023/03/फोटो (2).jpg',
    ]);
    expect(fileRows(h).map((r) => r.original_name)).toEqual(['फोटो.jpg', 'फोटो.jpg', 'फोटो.jpg']);
  });
  it('path traversal in the name stays inside originals', async () => {
    const h = await makeHarness();
    await h.uploadAll(bytes(10, 1), {
      assetKey: 'a',
      name: '../../../evil.txt',
      phonePath: '../../x/evil.txt',
    });
    await h.uploadAll(bytes(10, 2), { assetKey: 'b', name: '..\\..\\evil2.txt' });
    await h.uploadAll(bytes(10, 3), { assetKey: 'c', name: 'CON.txt' });
    const files = originalsFiles(h);
    expect(files).toHaveLength(3);
    for (const f of files) expect(f.startsWith(h.app.layout.originals)).toBe(true);
    expect(existsSync(join(dirname(h.root), 'evil.txt'))).toBe(false);
    expect(existsSync(join(h.root, 'evil.txt'))).toBe(false);
  });
  it('a name that sanitises to nothing is still stored', async () => {
    const h = await makeHarness();
    await h.uploadAll(bytes(10), { name: '...' });
    expect(originalsFiles(h)).toHaveLength(1);
  });

  it('duplicate content -> duplicate:true, same fileId, no extra file or part', async () => {
    const h = await makeHarness();
    const first = await h.uploadAll(bytes(10), { assetKey: 'a' });
    const second = await h.uploadAll(bytes(10), { assetKey: 'b', name: 'copy.jpg' });
    expect(second).toMatchObject({ complete: true, duplicate: true });
    expect(second.complete && first.complete && second.fileId).toBe(first.complete && first.fileId);
    expect(originalsFiles(h)).toHaveLength(1);
    expect(fileRows(h)).toHaveLength(1);
    expect(partCount(h)).toBe(0);
  });
  it('known content whose stored file was deleted is restored at its old path', async () => {
    const h = await makeHarness();
    await h.uploadAll(bytes(10), { assetKey: 'a' });
    const path = storedAbs(h);
    rmSync(path);
    const again = await h.uploadAll(bytes(10), { assetKey: 'b', name: 'other-name.jpg' });
    expect(again).toMatchObject({ complete: true, duplicate: false });
    expect(readFileSync(path)).toEqual(bytes(10));
    expect(fileRows(h)).toHaveLength(1);
    expect(originalsFiles(h)).toEqual([path]);
    expect(partCount(h)).toBe(0);
  });

  it('two uploads of the same content finalising at once store exactly one file', async () => {
    const h = await makeHarness();
    const data = bytes(1000);
    const [a, b] = await Promise.all([
      h.uploadAll(data, { assetKey: 'a' }),
      h.uploadAll(data, { assetKey: 'b' }),
    ]);
    expect([a.complete, b.complete]).toEqual([true, true]);
    expect([a, b].filter((s) => s.complete && s.duplicate)).toHaveLength(1);
    expect(fileRows(h)).toHaveLength(1);
    expect(originalsFiles(h)).toHaveLength(1);
    expect(partCount(h)).toBe(0);
  });
  it('different content with the same name finalising at once gets distinct names', async () => {
    const h = await makeHarness();
    await Promise.all([
      h.uploadAll(bytes(500, 1), { assetKey: 'a' }),
      h.uploadAll(bytes(500, 2), { assetKey: 'b' }),
      h.uploadAll(bytes(500, 3), { assetKey: 'c' }),
    ]);
    expect(new Set(fileRows(h).map((r) => r.stored_path)).size).toBe(3);
    expect(originalsFiles(h)).toHaveLength(3);
  });
  it('the same chunk PUT twice at once ends complete with one file', async () => {
    const h = await makeHarness();
    const data = bytes(100);
    const { uploadId } = await h.createState({ size: 100 });
    // The preempted request may be answered 409 or have its connection destroyed (inject rejects).
    const [a, b] = await Promise.all([
      h.put(uploadId, 0, data).catch(() => null),
      h.put(uploadId, 0, data).catch(() => null),
    ]);
    expect([a?.status ?? 409, b?.status ?? 409].every((s) => s === 200 || s === 409)).toBe(true);
    expect(b?.status).toBe(200);
    expect((await h.call('GET', `/uploads/${uploadId}`)).body.complete).toBe(true);
    expect(originalsFiles(h)).toHaveLength(1);
    expect(readFileSync(storedAbs(h))).toEqual(data);
  });
});

describe('offsets and limits', () => {
  it('offset_mismatch carries received (ahead and behind)', async () => {
    const h = await makeHarness();
    const { uploadId } = await h.createState({ size: 10 });
    await h.put(uploadId, 0, bytes(10).subarray(0, 4));
    for (const offset of [0, 3, 5, 10]) {
      const res = await h.put(uploadId, offset, bytes(2));
      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({ error: 'offset_mismatch', received: 4 });
    }
    expect((await h.call('GET', `/uploads/${uploadId}`)).body.received).toBe(4);
  });
  it('a chunk larger than MAX_CHUNK_BYTES -> 413 and received unchanged', async () => {
    const h = await makeHarness();
    const { uploadId } = await h.createState({ size: MAX_CHUNK_BYTES + 100 });
    const res = await h.put(uploadId, 0, bytes(MAX_CHUNK_BYTES + 1));
    expect(res.status).toBe(413);
    expect(res.body.error).toBe('too_large');
    expect((await h.call('GET', `/uploads/${uploadId}`)).body).toMatchObject({
      received: 0,
      complete: false,
    });
    // and the upload still works afterwards
    expect((await h.put(uploadId, 0, bytes(MAX_CHUNK_BYTES))).body.received).toBe(MAX_CHUNK_BYTES);
  });
  it('a chunk reaching past the declared size -> 413 and received unchanged', async () => {
    const h = await makeHarness();
    const { uploadId } = await h.createState({ size: 10 });
    await h.put(uploadId, 0, bytes(10).subarray(0, 6));
    const res = await h.put(uploadId, 6, bytes(5));
    expect(res.status).toBe(413);
    expect((await h.call('GET', `/uploads/${uploadId}`)).body.received).toBe(6);
    const fin = await h.put(uploadId, 6, bytes(10).subarray(6));
    expect(fin.body.complete).toBe(true);
    expect(readFileSync(storedAbs(h))).toEqual(bytes(10));
  });
  it('an over-long chunk delivered in pieces leaves received unchanged and the retry succeeds', async () => {
    const h = await makeHarness();
    const data = bytes(10);
    const { uploadId } = await h.createState({ size: 10 });
    const res = await h.put(uploadId, 0, Readable.from([Buffer.alloc(6, 0xee), Buffer.alloc(6, 0xee)]));
    expect(res.status).toBe(413);
    expect((await h.call('GET', `/uploads/${uploadId}`)).body.received).toBe(0);
    const fin = await h.put(uploadId, 0, data);
    expect(fin.body.complete).toBe(true);
    expect(readFileSync(storedAbs(h))).toEqual(data);
  });
  it('an empty PUT at offset < size is a no-op', async () => {
    const h = await makeHarness();
    const { uploadId } = await h.createState({ size: 10 });
    expect((await h.put(uploadId, 0)).body).toMatchObject({ complete: false, received: 0 });
  });
});

describe('interruption and recovery of a running upload', () => {
  it('a dropped chunk (bytes written, never counted) is resumed from received', async () => {
    const h = await makeHarness();
    const data = bytes(10);
    const { uploadId } = await h.createState({ size: 10 });
    await h.put(uploadId, 0, data.subarray(0, 4));
    // simulate: the next chunk's bytes hit the disk but the process died before the DB update
    appendFileSync(h.app.layout.partFile(uploadId), Buffer.alloc(3, 0xee));
    await h.restart();
    expect((await h.call('GET', `/uploads/${uploadId}`)).body.received).toBe(4);
    const fin = await h.put(uploadId, 4, data.subarray(4));
    expect(fin.body.complete).toBe(true);
    expect(readFileSync(storedAbs(h))).toEqual(data);
  });
  it('resume after a restart continues at received', async () => {
    const h = await makeHarness();
    const data = bytes(MAX_CHUNK_BYTES + 10);
    const { uploadId } = await h.createState({ size: data.length });
    await h.put(uploadId, 0, data.subarray(0, MAX_CHUNK_BYTES));
    await h.restart();
    const state = await h.createState({ size: data.length }); // phone re-creates, gets progress
    expect(state).toMatchObject({ uploadId, received: MAX_CHUNK_BYTES });
    expect((await h.put(uploadId, MAX_CHUNK_BYTES, data.subarray(MAX_CHUNK_BYTES))).body.complete).toBe(true);
    expect(readFileSync(storedAbs(h)).equals(data)).toBe(true);
  });
  it('a part truncated on disk behind received is rewound with offset_mismatch', async () => {
    const h = await makeHarness();
    const data = bytes(10);
    const { uploadId } = await h.createState({ size: 10 });
    await h.put(uploadId, 0, data.subarray(0, 6));
    truncateSync(h.app.layout.partFile(uploadId), 2);
    const res = await h.put(uploadId, 6, data.subarray(6));
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ error: 'offset_mismatch', received: 2 });
    expect((await h.call('GET', `/uploads/${uploadId}`)).body.received).toBe(2);
    expect((await h.put(uploadId, 2, data.subarray(2))).body.complete).toBe(true);
    expect(readFileSync(storedAbs(h))).toEqual(data);
  });
  it('a missing part is recreated empty and the phone restarts from 0', async () => {
    const h = await makeHarness();
    const { uploadId } = await h.createState({ size: 10 });
    await h.put(uploadId, 0, bytes(10).subarray(0, 5));
    rmSync(h.app.layout.partFile(uploadId));
    const res = await h.put(uploadId, 5, bytes(5));
    expect(res).toMatchObject({ status: 409, body: { received: 0 } });
    expect((await h.put(uploadId, 0, bytes(10))).body.complete).toBe(true);
  });

  it('preemption: a PUT whose stream never ends is replaced by a second PUT for the same upload', async () => {
    const h = await makeHarness();
    const data = bytes(10);
    const { uploadId } = await h.createState({ size: 10 });
    const hung = new Readable({ read() {} });
    hung.push(Buffer.alloc(3, 0xee));
    const first = h.put(uploadId, 0, hung).catch(() => null); // the destroyed connection may reject in inject
    await vi.waitFor(() => {
      expect(statSync(h.app.layout.partFile(uploadId)).size).toBe(3);
    });
    const second = await h.put(uploadId, 0, data);
    expect(second.status).toBe(200);
    expect(second.body.complete).toBe(true);
    expect([null, 409]).toContain((await first)?.status ?? null);
    expect(readFileSync(storedAbs(h))).toEqual(data);
    hung.destroy();
  });
  it('the preempted bytes are never counted', async () => {
    const h = await makeHarness();
    const { uploadId } = await h.createState({ size: 10 });
    const hung = new Readable({ read() {} });
    hung.push(Buffer.alloc(3, 0xee));
    const first = h.put(uploadId, 0, hung).catch(() => null);
    await vi.waitFor(() => {
      expect(statSync(h.app.layout.partFile(uploadId)).size).toBe(3);
    });
    const second = await h.put(uploadId, 0); // empty PUT also preempts
    expect(second.body).toMatchObject({ received: 0, complete: false });
    await first;
    expect((await h.call('GET', `/uploads/${uploadId}`)).body.received).toBe(0);
    hung.destroy();
  });
});

describe('finalise retries and lost responses', () => {
  it('lost final response: GET and a repeated empty PUT return complete', async () => {
    const h = await makeHarness();
    const done = await h.uploadAll(bytes(10));
    expect((await h.call('GET', `/uploads/${done.uploadId}`)).body).toEqual(done);
    expect((await h.put(done.uploadId, 10)).body).toEqual(done);
    expect((await h.put(done.uploadId, 0, bytes(10))).body).toEqual(done); // late retransmit is ignored
    expect(fileRows(h)).toHaveLength(1);
  });
  it('a failed finalise keeps the complete part; an empty PUT at offset == size retries it', async () => {
    const h = await makeHarness();
    const data = bytes(10);
    // "originals/2023" is a file, so creating the month folder fails inside the finalise transaction
    writeFileSync(join(h.app.layout.originals, '2023'), 'blocker');
    const { uploadId } = await h.createState({ size: 10 });
    const failed = await h.put(uploadId, 0, data);
    expect(failed.status).toBe(500);
    expect(failed.body.error).toBe('internal');
    expect(statSync(h.app.layout.partFile(uploadId)).size).toBe(10);
    expect(fileRows(h)).toHaveLength(0); // transaction rolled back
    expect((await h.call('GET', `/uploads/${uploadId}`)).status).toBe(500); // GET retries finalise too

    rmSync(join(h.app.layout.originals, '2023'));
    const retry = await h.put(uploadId, 10);
    expect(retry.body).toMatchObject({ complete: true, duplicate: false });
    expect(readFileSync(storedAbs(h))).toEqual(data);
    expect(fileRows(h)).toHaveLength(1);
  });
  it('GET on a fully received but unfinalised upload finalises it', async () => {
    const h = await makeHarness();
    const data = bytes(10);
    const { uploadId } = await h.createState({ size: 10 });
    writeFileSync(h.app.layout.partFile(uploadId), data);
    h.app.db.prepare('UPDATE uploads SET received = 10').run();
    const res = await h.call('GET', `/uploads/${uploadId}`);
    expect(res.body).toMatchObject({ complete: true, duplicate: false });
    expect(readFileSync(storedAbs(h))).toEqual(data);
  });
  it('finalise finding a short part rewinds received and answers offset_mismatch', async () => {
    const h = await makeHarness();
    const { uploadId } = await h.createState({ size: 10 });
    writeFileSync(h.app.layout.partFile(uploadId), bytes(3));
    h.app.db.prepare('UPDATE uploads SET received = 10').run();
    const res = await h.call('GET', `/uploads/${uploadId}`);
    expect(res).toMatchObject({ status: 409, body: { error: 'offset_mismatch', received: 3 } });
  });
  it('crash between the rename into originals and the DB commit: recovery indexes it and a retry is a duplicate', async () => {
    const h = await makeHarness();
    const data = bytes(10);
    const { uploadId } = await h.createState({ size: 10 });
    writeFileSync(h.app.layout.partFile(uploadId), data);
    h.app.db.prepare('UPDATE uploads SET received = 10').run();
    // what a crash after the rename leaves behind: file in originals, part gone, no files row
    const dest = join(h.app.layout.originals, '2023', '03');
    mkdirSync(dest, { recursive: true });
    const { renameSync } = await import('node:fs');
    renameSync(h.app.layout.partFile(uploadId), join(dest, 'photo.jpg'));
    const app = await h.restart();
    expect(app.recovery).toMatchObject({ filesIndexed: 1, uploadsRemoved: 1 });
    const again = await h.uploadAll(data);
    expect(again).toMatchObject({ complete: true, duplicate: true });
    expect(originalsFiles(h)).toHaveLength(1);
    expect(fileRows(h)).toHaveLength(1);
  });
});
