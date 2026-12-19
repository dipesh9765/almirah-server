import { describe, expect, it } from 'vitest';
import { parseRange } from './range.js';

describe('parseRange', () => {
  it('no header, empty bytes=-, and malformed headers serve the whole file', () => {
    for (const h of [
      undefined,
      '',
      'bytes=-',
      'bytes=abc',
      'bytes=1-2-3',
      'items=0-1',
      'bytes=0-9,20-29',
      'bytes=a-b',
      'bytes=-1x',
    ])
      expect(parseRange(h, 100)).toEqual({ kind: 'full' });
  });
  it('bytes=0-9', () => {
    expect(parseRange('bytes=0-9', 100)).toEqual({ kind: 'partial', start: 0, end: 9 });
  });
  it('open-ended', () => {
    expect(parseRange('bytes=90-', 100)).toEqual({ kind: 'partial', start: 90, end: 99 });
  });
  it('end beyond the file is clamped', () => {
    expect(parseRange('bytes=90-500', 100)).toEqual({ kind: 'partial', start: 90, end: 99 });
  });
  it('suffix, and a suffix larger than the file gives the whole file as 206', () => {
    expect(parseRange('bytes=-10', 100)).toEqual({ kind: 'partial', start: 90, end: 99 });
    expect(parseRange('bytes=-500', 100)).toEqual({ kind: 'partial', start: 0, end: 99 });
  });
  it('zero-length suffix is unsatisfiable', () => {
    expect(parseRange('bytes=-0', 100)).toEqual({ kind: 'unsatisfiable' });
  });
  it('start at or beyond size is unsatisfiable', () => {
    expect(parseRange('bytes=100-', 100)).toEqual({ kind: 'unsatisfiable' });
    expect(parseRange('bytes=100-120', 100)).toEqual({ kind: 'unsatisfiable' });
    expect(parseRange('bytes=99-', 100)).toEqual({ kind: 'partial', start: 99, end: 99 });
  });
  it('end before start is ignored (whole file)', () => {
    expect(parseRange('bytes=10-5', 100)).toEqual({ kind: 'full' });
  });
  it('size 0: any real range is unsatisfiable', () => {
    expect(parseRange('bytes=0-', 0)).toEqual({ kind: 'unsatisfiable' });
    expect(parseRange('bytes=0-0', 0)).toEqual({ kind: 'unsatisfiable' });
    expect(parseRange('bytes=-5', 0)).toEqual({ kind: 'unsatisfiable' });
    expect(parseRange(undefined, 0)).toEqual({ kind: 'full' });
  });
  it('surrounding whitespace is tolerated', () => {
    expect(parseRange(' bytes=0-1 ', 100)).toEqual({ kind: 'partial', start: 0, end: 1 });
  });
  it('huge numbers do not wrap', () => {
    expect(parseRange('bytes=0-99999999999999999999', 100)).toEqual({ kind: 'partial', start: 0, end: 99 });
    expect(parseRange('bytes=99999999999999999999-', 100)).toEqual({ kind: 'unsatisfiable' });
  });
});
