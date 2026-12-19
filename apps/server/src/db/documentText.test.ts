import { ListFilesResponse } from '@almirah/shared';
import { describe, expect, it } from 'vitest';
import { makeHarness } from '../testing/harness.js';
import { FilesRepo } from './filesRepo.js';
import { TextRepo } from './textRepo.js';

describe('document text', () => {
  it('queues documents first, searches only the asked kind', async () => {
    const h = await makeHarness();
    const files = new FilesRepo(h.app.db);
    const texts = new TextRepo(h.app.db);
    const add = (name: string, mime: string, n: number) =>
      files.insert({
        sha256: String(n).padStart(64, '0'),
        originalName: name,
        phonePath: null,
        storedPath: `originals/${name}`,
        mime,
        size: 1,
        category: 'screenshots',
        takenAt: null,
        uploadedAt: '2024-06-15T12:00:00.000Z',
        sourceDeviceId: null,
      });
    const doc = add('bill.pdf', 'application/pdf', 1);
    const photo = add('shot.png', 'image/png', 2);
    add('app.apk', 'application/octet-stream', 3);
    expect(texts.next()?.id).toBe(doc);
    expect([texts.pending(), texts.pending('document'), texts.pending('media')]).toEqual([2, 1, 1]);
    texts.save(doc, 'Total due\n500 rupees');
    texts.save(photo, 'due tomorrow');

    const list = async (query: string) =>
      ListFilesResponse.parse((await h.call('GET', `/files?${query}`)).body).items;
    expect((await list('q=due&kind=document')).map((f) => f.id)).toEqual([doc]);
    expect((await list('q=due&kind=document'))[0]?.snippet).not.toContain('\n');
    expect((await list('q=due&kind=media')).map((f) => f.id)).toEqual([photo]);
    expect((await list('kind=media')).map((f) => f.id)).toEqual([photo]);
  });
});
