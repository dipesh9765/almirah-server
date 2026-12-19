import { describe, expect, it } from 'vitest';
import { SettingsRepo } from './settingsRepo.js';
import { openTempDb } from '../testing/harness.js';

function repo() {
  const { db, file } = openTempDb();
  return { db, file, repo: new SettingsRepo(db) };
}

describe('SettingsRepo', () => {
  it('get on a missing key is undefined', () => {
    expect(repo().repo.get('nope')).toBeUndefined();
  });
  it('set then get; set overwrites', () => {
    const { repo: r } = repo();
    r.set('k', 'v1');
    r.set('k', 'v2');
    expect(r.get('k')).toBe('v2');
  });
  it('stores empty and unicode values verbatim', () => {
    const { repo: r } = repo();
    r.set('e', '');
    r.set('u', 'विराम ✓');
    expect(r.get('e')).toBe('');
    expect(r.get('u')).toBe('विराम ✓');
  });
  it('delete removes only that key and is idempotent', () => {
    const { repo: r } = repo();
    r.set('a', '1');
    r.set('b', '2');
    r.delete('a');
    r.delete('a');
    expect(r.get('a')).toBeUndefined();
    expect(r.get('b')).toBe('2');
  });
  it('persists across reopening the database', () => {
    const { db, file, repo: r } = repo();
    r.set('k', 'v');
    db.close();
    expect(new SettingsRepo(openTempDb(file).db).get('k')).toBe('v');
  });
});
