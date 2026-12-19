import { beforeEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../db/database.js';
import { DevicesRepo } from '../db/devicesRepo.js';
import { AppError } from '../errors.js';
import { Pairing } from './pairing.js';

let ms: number;
let pairing: Pairing;
const BAD = 'B'.repeat(32);
const req = (code: string, extra: { deviceId?: string } = {}) => ({ code, deviceName: 'Phone', ...extra });
const failure = (fn: () => unknown): AppError => {
  try {
    fn();
  } catch (e) {
    if (e instanceof AppError) return e;
    throw e;
  }
  throw new Error('expected failure');
};

beforeEach(() => {
  ms = Date.parse('2024-06-15T12:00:00Z');
  pairing = new Pairing(new DevicesRepo(openDatabase(':memory:')), () => new Date(ms));
});

describe('Pairing', () => {
  it('exchanges a code for a working token', () => {
    const { deviceId, token } = pairing.pair(req(pairing.issueCode()), '1.1.1.1');
    expect(pairing.authenticate(token)?.id).toBe(deviceId);
  });
  it('rejects unknown tokens', () => {
    expect(pairing.authenticate('nope')).toBeUndefined();
    expect(pairing.authenticate('')).toBeUndefined();
  });
  it('issues distinct codes', () => {
    expect(pairing.issueCode()).not.toBe(pairing.issueCode());
  });

  it('a code is single-use', () => {
    const code = pairing.issueCode();
    pairing.pair(req(code), 'ip');
    expect(failure(() => pairing.pair(req(code), 'ip')).code).toBe('unauthorized');
  });

  it('a code expires after 5 minutes (still valid at exactly 5)', () => {
    const early = pairing.issueCode();
    ms += 5 * 60_000;
    expect(() => pairing.pair(req(early), 'ip')).not.toThrow();
    const late = pairing.issueCode();
    ms += 5 * 60_000 + 1;
    expect(failure(() => pairing.pair(req(late), 'ip')).status).toBe(401);
  });

  it('5 wrong attempts invalidate every outstanding code', () => {
    const good = pairing.issueCode();
    for (let i = 0; i < 5; i++) expect(failure(() => pairing.pair(req(BAD), 'ip')).status).toBe(401);
    expect(failure(() => pairing.pair(req(good), 'ip')).status).toBe(401);
    // a freshly issued code works again
    expect(() => pairing.pair(req(pairing.issueCode()), 'ip')).not.toThrow();
  });
  it('4 wrong attempts do not invalidate, and a success resets the counter', () => {
    const good = pairing.issueCode();
    for (let i = 0; i < 4; i++) failure(() => pairing.pair(req(BAD), 'ip'));
    expect(() => pairing.pair(req(good), 'ip')).not.toThrow();
    const next = pairing.issueCode();
    for (let i = 0; i < 4; i++) failure(() => pairing.pair(req(BAD), 'ip'));
    expect(() => pairing.pair(req(next), 'ip')).not.toThrow();
  });

  it('rate-limits to 10 requests a minute per IP with retryAfterSeconds', () => {
    for (let i = 0; i < 10; i++) pairing.pair(req(pairing.issueCode()), 'a');
    const limited = failure(() => pairing.pair(req(pairing.issueCode()), 'a'));
    expect(limited.status).toBe(429);
    expect(limited.code).toBe('rate_limited');
    expect(limited.extra.retryAfterSeconds).toBe(60);
    expect(() => pairing.pair(req(pairing.issueCode()), 'b')).not.toThrow(); // other IP unaffected
    ms += 60_000;
    expect(() => pairing.pair(req(pairing.issueCode()), 'a')).not.toThrow(); // window slid
  });

  it('re-pairing with a known deviceId keeps the id and kills the old token', () => {
    const first = pairing.pair(req(pairing.issueCode()), 'ip');
    const again = pairing.pair(req(pairing.issueCode(), { deviceId: first.deviceId }), 'ip');
    expect(again.deviceId).toBe(first.deviceId);
    expect(again.token).not.toBe(first.token);
    expect(pairing.authenticate(first.token)).toBeUndefined();
    expect(pairing.authenticate(again.token)?.id).toBe(first.deviceId);
  });
  it('an unknown deviceId is not trusted: a new id is minted', () => {
    const res = pairing.pair(req(pairing.issueCode(), { deviceId: 'made-up' }), 'ip');
    expect(res.deviceId).not.toBe('made-up');
  });
  it('two devices have independent tokens', () => {
    const a = pairing.pair(req(pairing.issueCode()), 'ip');
    const b = pairing.pair(req(pairing.issueCode()), 'ip');
    expect(a.deviceId).not.toBe(b.deviceId);
    expect(pairing.authenticate(a.token)?.id).toBe(a.deviceId);
  });
});
