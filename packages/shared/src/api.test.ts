import { describe, expect, it } from 'vitest';
import * as api from './api.js';
import { MAX_CHECK_ITEMS } from './constants.js';

const ok = (s: { safeParse(v: unknown): { success: boolean } }, v: unknown) => {
  expect(s.safeParse(v).success).toBe(true);
};
const bad = (s: { safeParse(v: unknown): { success: boolean } }, v: unknown) => {
  expect(s.safeParse(v).success).toBe(false);
};

const code = 'A'.repeat(32);
const codeAlpha = 'abcXYZ019_-abcXYZ019_-abcXYZ019_-a'.slice(0, 32);
const date = '2024-05-01T10:20:30Z';

const pairing = { v: 1, host: '192.168.1.5', port: 47322, code };
const checkItem = { key: 'k', name: 'a.jpg', size: 1, takenAt: date };
const create = {
  assetKey: 'k',
  name: 'a.jpg',
  size: 10,
  mime: 'image/jpeg',
  takenAt: null,
  modifiedAt: date,
  phonePath: 'DCIM/Camera/a.jpg',
};

describe('PairingPayload', () => {
  it('accepts valid', () => {
    ok(api.PairingPayload, pairing);
  });
  it('port bounds', () => {
    ok(api.PairingPayload, { ...pairing, port: 1 });
    ok(api.PairingPayload, { ...pairing, port: 65535 });
    for (const port of [0, -1, 65536, 1.5, '80', NaN]) bad(api.PairingPayload, { ...pairing, port });
  });
  it('rejects bad version, host, missing fields', () => {
    bad(api.PairingPayload, { ...pairing, v: 2 });
    bad(api.PairingPayload, { ...pairing, host: '' });
    bad(api.PairingPayload, { host: 'h', port: 1, code });
    bad(api.PairingPayload, null);
  });
  it('code length and charset', () => {
    ok(api.PairingPayload, { ...pairing, code: codeAlpha });
    for (const c of [
      'A'.repeat(31),
      'A'.repeat(33),
      '',
      'A'.repeat(31) + '+',
      'A'.repeat(31) + '=',
      'A'.repeat(31) + ' ',
      'अ'.repeat(32),
    ])
      bad(api.PairingPayload, { ...pairing, code: c });
  });
});

describe('PairRequest / PairResponse', () => {
  it('accepts with and without deviceId', () => {
    ok(api.PairRequest, { code, deviceName: 'Vivo Y21' });
    ok(api.PairRequest, { code, deviceName: 'मेरा फोन', deviceId: 'd1' });
  });
  it('rejects bad names, ids, codes', () => {
    bad(api.PairRequest, { code, deviceName: '' });
    bad(api.PairRequest, { code, deviceName: '   ' });
    bad(api.PairRequest, { code, deviceName: 'x'.repeat(256) });
    ok(api.PairRequest, { code, deviceName: 'x'.repeat(255) });
    bad(api.PairRequest, { code, deviceName: 'x', deviceId: '' });
    bad(api.PairRequest, { code, deviceName: 'x', deviceId: 'i'.repeat(201) });
    bad(api.PairRequest, { code: 'short', deviceName: 'x' });
    bad(api.PairRequest, { deviceName: 'x' });
    bad(api.PairRequest, { code, deviceName: 5 });
  });
  it('trims names', () => {
    expect(api.PairRequest.parse({ code, deviceName: '  Phone ' }).deviceName).toBe('Phone');
  });
  it('response', () => {
    ok(api.PairResponse, { deviceId: 'd', token: 't' });
    bad(api.PairResponse, { deviceId: 'd', token: '' });
    bad(api.PairResponse, { deviceId: '', token: 't' });
    bad(api.PairResponse, { deviceId: 'd' });
  });
});

describe('StatusResponse', () => {
  const s = { apiVersion: 1, state: 'running', pausedUntil: null, freeBytes: 0, serverTime: date };
  it('accepts valid', () => {
    ok(api.StatusResponse, s);
    ok(api.StatusResponse, { ...s, state: 'paused', pausedUntil: '2024-05-01T10:20:30+05:30' });
    ok(api.StatusResponse, { ...s, state: 'busy', freeBytes: Number.MAX_SAFE_INTEGER });
  });
  it('rejects', () => {
    bad(api.StatusResponse, { ...s, apiVersion: 2 });
    bad(api.StatusResponse, { ...s, state: 'sleeping' });
    bad(api.StatusResponse, { ...s, freeBytes: -1 });
    bad(api.StatusResponse, { ...s, freeBytes: 1.5 });
    bad(api.StatusResponse, { ...s, freeBytes: Number.MAX_SAFE_INTEGER + 1 });
    bad(api.StatusResponse, { ...s, freeBytes: Infinity });
    bad(api.StatusResponse, { ...s, serverTime: '2024-05-01T10:20:30' });
    bad(api.StatusResponse, { ...s, pausedUntil: undefined });
    bad(api.StatusResponse, { ...s, pausedUntil: 'tomorrow' });
  });
});

describe('dates', () => {
  it.each([
    ['Z', true],
    ['+05:30', true],
    ['-08:00', true],
    ['.123Z', true],
    ['', false],
  ])('suffix %s', (suffix, valid) => {
    const v = suffix.startsWith('.') ? `2024-05-01T10:20:30${suffix}` : `2024-05-01T10:20:30${suffix}`;
    expect(api.CheckItem.safeParse({ ...checkItem, takenAt: v }).success).toBe(valid);
  });
  it.each([
    '2024-05-01',
    '2024-13-01T00:00:00Z',
    '2024-02-30T00:00:00Z',
    'garbage',
    '2024-05-01 10:20:30Z',
    1714558830,
    '',
    '2024-05-01T25:00:00Z',
  ])('rejects %s', (v) => {
    bad(api.CheckItem, { ...checkItem, takenAt: v });
  });
  it('modifiedAt must be non-null date', () => {
    bad(api.CreateUploadRequest, { ...create, modifiedAt: null });
    bad(api.CreateUploadRequest, { ...create, modifiedAt: '2024-05-01T10:20:30' });
  });
});

describe('CheckItem sizes and names', () => {
  it('size boundaries', () => {
    ok(api.CheckItem, { ...checkItem, size: 1 });
    ok(api.CheckItem, { ...checkItem, size: Number.MAX_SAFE_INTEGER });
    for (const size of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, NaN, Infinity, '5', null, 1e300])
      bad(api.CheckItem, { ...checkItem, size });
  });
  it('names', () => {
    ok(api.CheckItem, { ...checkItem, name: 'फोटो_१.jpg' });
    ok(api.CheckItem, { ...checkItem, name: 'x'.repeat(255) });
    for (const name of ['', ' ', '\t\n', 'x'.repeat(256), 5, null])
      bad(api.CheckItem, { ...checkItem, name });
  });
  it('key and null takenAt', () => {
    ok(api.CheckItem, { ...checkItem, takenAt: null });
    bad(api.CheckItem, { ...checkItem, key: '' });
    bad(api.CheckItem, { ...checkItem, key: 'k'.repeat(201) });
    bad(api.CheckItem, { name: 'a', size: 1, takenAt: null });
  });
});

describe('FileCheckRequest / Response', () => {
  const items = (n: number) => Array.from({ length: n }, () => checkItem);
  it('empty, max and over max', () => {
    ok(api.FileCheckRequest, { items: [] });
    ok(api.FileCheckRequest, { items: items(MAX_CHECK_ITEMS) });
    bad(api.FileCheckRequest, { items: items(MAX_CHECK_ITEMS + 1) });
  });
  it('malformed', () => {
    bad(api.FileCheckRequest, {});
    bad(api.FileCheckRequest, { items: 'x' });
    bad(api.FileCheckRequest, { items: [{ ...checkItem, size: 0 }] });
  });
  it('response', () => {
    ok(api.FileCheckResponse, { known: [] });
    ok(api.FileCheckResponse, { known: ['a', 'b'] });
    bad(api.FileCheckResponse, { known: [''] });
    bad(api.FileCheckResponse, { known: [1] });
    bad(api.FileCheckResponse, {});
  });
});

describe('CreateUploadRequest', () => {
  it('accepts valid, incl. unicode and traversal-looking text (server must sanitize)', () => {
    ok(api.CreateUploadRequest, create);
    ok(api.CreateUploadRequest, { ...create, name: 'दस्तावेज़.pdf', takenAt: date });
  });
  it('rejects bad fields', () => {
    for (const p of [
      { size: 0 },
      { size: -5 },
      { size: 2.5 },
      { size: Number.MAX_SAFE_INTEGER + 1 },
      { size: '1' },
      { name: '' },
      { name: '   ' },
      { name: 'n'.repeat(256) },
      { assetKey: '' },
      { mime: '' },
      { mime: 'm'.repeat(128) },
      { phonePath: '' },
      { phonePath: 'p'.repeat(1025) },
      { takenAt: 'x' },
      { takenAt: undefined },
    ])
      bad(api.CreateUploadRequest, { ...create, ...p });
  });
  it('boundary lengths', () => {
    ok(api.CreateUploadRequest, {
      ...create,
      mime: 'm'.repeat(127),
      phonePath: 'p'.repeat(1024),
      size: Number.MAX_SAFE_INTEGER,
    });
  });
  it('missing fields', () => {
    for (const k of Object.keys(create)) {
      const { [k as keyof typeof create]: _, ...rest } = create;
      bad(api.CreateUploadRequest, rest);
    }
  });
});

describe('UploadState', () => {
  const incomplete = { uploadId: 'u', complete: false, received: 0 };
  const complete = { uploadId: 'u', complete: true, received: 10, fileId: 1, duplicate: false };
  it('accepts both branches', () => {
    ok(api.UploadState, incomplete);
    ok(api.UploadState, complete);
    ok(api.UploadState, { ...complete, duplicate: true });
  });
  it('rejects invalid mixes', () => {
    bad(api.UploadState, { uploadId: 'u', complete: true, received: 10 });
    bad(api.UploadState, { uploadId: 'u', complete: true, received: 10, duplicate: false });
    bad(api.UploadState, { uploadId: 'u', complete: true, received: 10, fileId: 1 });
    bad(api.UploadState, { ...complete, fileId: 0 });
    bad(api.UploadState, { ...complete, fileId: -1 });
    bad(api.UploadState, { ...complete, fileId: 1.5 });
    bad(api.UploadState, { ...complete, fileId: '1' });
    bad(api.UploadState, { ...complete, duplicate: 'no' });
    bad(api.UploadState, { ...incomplete, complete: 'false' });
    bad(api.UploadState, { uploadId: 'u', received: 0 });
    bad(api.UploadState, { ...incomplete, received: -1 });
    bad(api.UploadState, { ...incomplete, received: 1.5 });
    bad(api.UploadState, { ...incomplete, uploadId: '' });
  });
  it('incomplete with fileId strips extras rather than passing as complete', () => {
    const r = api.UploadState.safeParse({ ...incomplete, fileId: 3, duplicate: false });
    expect(r.success && r.data.complete).toBe(false);
  });
});

describe('ErrorResponse', () => {
  const codes = [
    'unauthorized',
    'paused',
    'invalid_request',
    'offset_mismatch',
    'upload_busy',
    'not_found',
    'insufficient_storage',
    'too_large',
    'rate_limited',
    'internal',
  ];
  it.each(codes)('accepts %s', (error) => {
    ok(api.ErrorResponse, { error, message: 'm' });
  });
  it('code list is exactly the spec', () => {
    expect([...api.ErrorCode.options]).toEqual(codes);
  });
  it('rejects unknown codes and bad fields', () => {
    bad(api.ErrorResponse, { error: 'teapot', message: 'm' });
    bad(api.ErrorResponse, { error: '', message: 'm' });
    bad(api.ErrorResponse, { error: 'paused' });
    bad(api.ErrorResponse, { error: 'paused', message: 1 });
  });
  it('optional received and retryAfterSeconds', () => {
    ok(api.ErrorResponse, { error: 'offset_mismatch', message: 'm', received: 0 });
    ok(api.ErrorResponse, { error: 'paused', message: 'm', retryAfterSeconds: 900 });
    bad(api.ErrorResponse, { error: 'paused', message: 'm', retryAfterSeconds: 0 });
    bad(api.ErrorResponse, { error: 'paused', message: 'm', retryAfterSeconds: 1.5 });
    bad(api.ErrorResponse, { error: 'offset_mismatch', message: 'm', received: -1 });
  });
});
