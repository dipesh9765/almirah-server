import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { BackupDriveMissingError } from '../storage/layout.js';
import { bytes, ensureParent, fileRows, makeHarness, tempRoot } from '../testing/harness.js';

const HOUR = 3_600_000;
const uploadRows = (h: Awaited<ReturnType<typeof makeHarness>>) =>
  h.app.db.prepare('SELECT id FROM uploads').all() as Array<{ id: string }>;

describe('recovery on startup', () => {
  it('removes an orphan part with no row', async () => {
    const h = await makeHarness();
    const orphan = join(h.app.layout.tmp, 'ghost.part');
    writeFileSync(orphan, 'junk');
    writeFileSync(join(h.app.layout.tmp, 'notes.txt'), 'not a part'); // non-part files are left alone
    const app = await h.restart();
    expect(existsSync(orphan)).toBe(false);
    expect(existsSync(join(h.app.layout.tmp, 'notes.txt'))).toBe(true);
    expect(app.recovery.partsRemoved).toBe(1);
  });
  it('removes a row whose part is gone', async () => {
    const h = await makeHarness();
    const { uploadId } = await h.createState();
    rmSync(h.app.layout.partFile(uploadId));
    const app = await h.restart();
    expect(app.recovery.uploadsRemoved).toBe(1);
    expect(uploadRows(h)).toHaveLength(0);
    expect((await h.call('GET', `/uploads/${uploadId}`)).status).toBe(404);
  });
  it('removes an unfinished upload untouched for more than 24 h (row and part), keeps one at exactly 24 h', async () => {
    const h = await makeHarness();
    const stale = (await h.createState({ assetKey: 'stale' })).uploadId;
    h.clock.ms += 24 * HOUR;
    const edge = (await h.createState({ assetKey: 'edge' })).uploadId; // created at +24h
    h.clock.ms += 24 * HOUR - 1; // edge is just under 24h old, stale just over
    const app = await h.restart();
    expect(app.recovery).toMatchObject({ uploadsRemoved: 1, partsRemoved: 1 });
    expect(existsSync(h.app.layout.partFile(stale))).toBe(false);
    expect(existsSync(h.app.layout.partFile(edge))).toBe(true);
    expect(uploadRows(h).map((r) => r.id)).toEqual([edge]);
  });
  it('keeps a finished upload row for < 24 h (lost response still answerable) and drops it after', async () => {
    const h = await makeHarness();
    const done = await h.uploadAll(bytes(10));
    h.clock.ms += 23 * HOUR;
    await h.restart();
    expect((await h.call('GET', `/uploads/${done.uploadId}`)).body).toEqual(done);
    h.clock.ms += 2 * HOUR; // now 25 h after finishing
    const app = await h.restart();
    expect(app.recovery.uploadsRemoved).toBe(1);
    expect((await h.call('GET', `/uploads/${done.uploadId}`)).status).toBe(404);
    expect(fileRows(h)).toHaveLength(1); // the stored file and its row are never touched
  });
  it('rewinds an upload whose part is shorter than received', async () => {
    const h = await makeHarness();
    const { uploadId } = await h.createState({ size: 10 });
    await h.put(uploadId, 0, bytes(10).subarray(0, 6));
    truncateSync(h.app.layout.partFile(uploadId), 2);
    const app = await h.restart();
    expect(app.recovery.uploadsRewound).toBe(1);
    expect((await h.call('GET', `/uploads/${uploadId}`)).body.received).toBe(2);
  });
  it('leaves a healthy in-progress upload alone', async () => {
    const h = await makeHarness();
    const { uploadId } = await h.createState({ size: 10 });
    await h.put(uploadId, 0, bytes(10).subarray(0, 6));
    const app = await h.restart();
    expect(app.recovery).toMatchObject({ uploadsRemoved: 0, uploadsRewound: 0, partsRemoved: 0 });
    expect((await h.call('GET', `/uploads/${uploadId}`)).body.received).toBe(6);
  });

  it('indexes an unindexed file in originals (once), with category, mime and null phone path', async () => {
    const h = await makeHarness();
    const dir = join(h.app.layout.originals, '2020', '01');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'फोटो.JPG'), bytes(20));
    const app = await h.restart();
    expect(app.recovery.filesIndexed).toBe(1);
    const row = h.app.db.prepare('SELECT * FROM files').get() as Record<string, unknown>;
    expect(row).toMatchObject({
      stored_path: 'originals/2020/01/फोटो.JPG',
      mime: 'image/jpeg',
      size: 20,
      phone_path: null,
      source_device_id: null,
      taken_at: null,
    });
    expect((await h.restart()).recovery.filesIndexed).toBe(0); // idempotent
    expect(fileRows(h)).toHaveLength(1);
  });
  it('an unindexed file whose hash is already known is left untouched on disk and not indexed', async () => {
    const h = await makeHarness();
    await h.uploadAll(bytes(10));
    const stored = h.app.layout.absolute(fileRows(h)[0]!.stored_path);
    const moved = join(h.app.layout.originals, 'sorted', 'my-copy.jpg');
    mkdirSync(join(moved, '..'), { recursive: true });
    copyFileSync(stored, moved);
    const app = await h.restart();
    expect(app.recovery).toMatchObject({ filesAlreadyKnown: 1, filesIndexed: 0 });
    expect(readFileSync(moved)).toEqual(bytes(10));
    expect(existsSync(stored)).toBe(true);
    expect(fileRows(h)).toHaveLength(1);
  });
  it('counts indexed files missing from disk and keeps their rows', async () => {
    const h = await makeHarness();
    await h.uploadAll(bytes(10));
    rmSync(h.app.layout.absolute(fileRows(h)[0]!.stored_path));
    const app = await h.restart();
    expect(app.recovery.filesMissing).toBe(1);
    expect(fileRows(h)).toHaveLength(1);
  });
  it('an empty backup recovers cleanly with zero counts', async () => {
    const h = await makeHarness();
    expect(h.app.recovery).toMatchObject({
      uploadsRemoved: 0,
      uploadsRewound: 0,
      partsRemoved: 0,
      filesIndexed: 0,
      filesAlreadyKnown: 0,
      filesMissing: 0,
    });
  });
});

describe('ensureRoot via createApp', () => {
  it('throws BackupDriveMissingError when the root parent does not exist', async () => {
    const root = join(tempRoot(), 'missing-drive', 'backup');
    ensureParent(join(root, '..', '..'));
    const opts = {
      root,
      serverState: () => ({ state: 'running' as const, pausedUntil: null }),
      pairingTarget: () => Promise.resolve({ host: '192.168.1.50', port: 47322 }),
    };
    await expect(createApp(opts)).rejects.toBeInstanceOf(BackupDriveMissingError);
    expect(existsSync(join(root, '..'))).toBe(false);
  });
});

describe('expireUploads', () => {
  const partExists = (h: Awaited<ReturnType<typeof makeHarness>>, id: string) =>
    existsSync(h.app.layout.partFile(id));
  it('removes unfinished and finished rows older than 24 h with their parts; keeps newer ones', async () => {
    const h = await makeHarness();
    const oldOpen = (await h.createState({ assetKey: 'old-open' })).uploadId;
    const oldDone = (await h.uploadAll(bytes(10), { assetKey: 'old-done' })).uploadId;
    h.clock.ms += 23 * HOUR;
    const fresh = (await h.createState({ assetKey: 'fresh' })).uploadId;
    h.clock.ms += 2 * HOUR; // old ones are 25 h, fresh is 2 h
    expect(h.app.expireUploads()).toBe(2);
    expect(uploadRows(h).map((r) => r.id)).toEqual([fresh]);
    expect(partExists(h, oldOpen)).toBe(false);
    expect(partExists(h, fresh)).toBe(true);
    expect((await h.call('GET', `/uploads/${oldDone}`)).status).toBe(404);
    expect((await h.call('GET', `/uploads/${oldOpen}`)).status).toBe(404);
  });
  it('removes thousands of stale rows in one go (a laptop that was off for days)', async () => {
    const h = await makeHarness();
    const device = h.app.db.prepare('SELECT id FROM devices LIMIT 1').pluck().get() as string | undefined;
    const when = new Date(h.clock.ms).toISOString();
    h.app.db.transaction(() => {
      const ins = h.app.db.prepare(
        `INSERT INTO uploads (id, device_id, asset_key, modified_at, name, size, mime, phone_path, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'a.jpg', 1, 'image/jpeg', 'DCIM/a.jpg', ?, ?)`,
      );
      for (let i = 0; i < 3000; i++) ins.run(`u${String(i)}`, device, `k${String(i)}`, when, when, when);
    })();
    h.clock.ms += 25 * HOUR;
    expect(h.app.expireUploads()).toBe(3000);
    expect(uploadRows(h)).toEqual([]);
  });
  it('keeps a row exactly 24 h old, removes it 1 ms later', async () => {
    const h = await makeHarness();
    const { uploadId } = await h.createState();
    h.clock.ms += 24 * HOUR;
    expect(h.app.expireUploads()).toBe(0);
    h.clock.ms += 1;
    expect(h.app.expireUploads()).toBe(1);
    expect(partExists(h, uploadId)).toBe(false);
  });
  it('a recent chunk refreshes the age', async () => {
    const h = await makeHarness();
    const { uploadId } = await h.createState({ size: 20 });
    h.clock.ms += 23 * HOUR;
    await h.put(uploadId, 0, bytes(5));
    h.clock.ms += 23 * HOUR;
    expect(h.app.expireUploads()).toBe(0);
  });
  it('tolerates a row whose part is already gone, and an empty table', async () => {
    const h = await makeHarness();
    expect(h.app.expireUploads()).toBe(0);
    const { uploadId } = await h.createState();
    rmSync(h.app.layout.partFile(uploadId));
    h.clock.ms += 25 * HOUR;
    expect(h.app.expireUploads()).toBe(1);
  });
  it('never touches stored originals', async () => {
    const h = await makeHarness();
    await h.uploadAll(bytes(10));
    const [row] = fileRows(h);
    h.clock.ms += 48 * HOUR;
    h.app.expireUploads();
    expect(existsSync(join(h.root, row?.stored_path ?? ''))).toBe(true);
    expect(fileRows(h)).toHaveLength(1);
  });
});
