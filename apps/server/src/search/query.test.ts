import { describe, expect, it } from 'vitest';
import { parseQuery } from './query.js';

const EMPTY = { match: null, nameLike: [], year: null, month: null };

describe('parseQuery', () => {
  it('empty and whitespace-only give no filters', () => {
    expect(parseQuery('')).toEqual(EMPTY);
    expect(parseQuery(' \t\n  ')).toEqual(EMPTY);
  });
  it('a year alone is a date filter, not a term', () => {
    expect(parseQuery('2025')).toEqual({ ...EMPTY, year: 2025 });
  });
  it('year bounds: 1970 and 2100 are years, 1969 and 2101 are terms', () => {
    expect(parseQuery('1970').year).toBe(1970);
    expect(parseQuery('2100').year).toBe(2100);
    expect(parseQuery('1969')).toMatchObject({ year: null, match: '"1969"' });
    expect(parseQuery('2101')).toMatchObject({ year: null, match: '"2101"' });
  });
  it('month names: short, full, sept, may, any case', () => {
    expect(parseQuery('jan').month).toBe(1);
    expect(parseQuery('JANUARY').month).toBe(1);
    expect(parseQuery('sept').month).toBe(9);
    expect(parseQuery('sep').month).toBe(9);
    expect(parseQuery('may').month).toBe(5);
    expect(parseQuery('december').month).toBe(12);
    expect(parseQuery('dec 2025')).toEqual({ ...EMPTY, year: 2025, month: 12 });
  });
  it('a second year becomes a term; a second month becomes a term too', () => {
    expect(parseQuery('2024 2025')).toMatchObject({ year: 2024, match: '"2025"' });
    expect(parseQuery('jan feb')).toMatchObject({ month: 1, match: '"feb"' });
  });
  it('double quotes are doubled so they cannot break out of the phrase', () => {
    expect(parseQuery('a"b"c').match).toBe('"a""b""c"');
    expect(parseQuery('"""').match).toBe('""""""""');
  });
  it('%, _ and \\ are escaped in short terms', () => {
    expect(parseQuery('%').nameLike).toEqual(['%\\%%']);
    expect(parseQuery('_').nameLike).toEqual(['%\\_%']);
    expect(parseQuery('\\%').nameLike).toEqual(['%\\\\\\%%']);
  });
  it('1 and 2 char terms use LIKE; 3+ use FTS, combined with AND', () => {
    expect(parseQuery('a bc def ghi')).toEqual({
      ...EMPTY,
      nameLike: ['%a%', '%bc%'],
      match: '"def" AND "ghi"',
    });
  });
  it('lower-cases terms', () => {
    expect(parseQuery('IMG').match).toBe('"img"');
  });
  it('Devanagari is counted by code points, not UTF-16 units or bytes', () => {
    // "कि" is 2 code points -> LIKE; "किता" is 4 -> FTS
    expect(parseQuery('कि').nameLike).toEqual(['%कि%']);
    expect(parseQuery('कि').match).toBeNull();
    expect(parseQuery('किता').match).toBe('"किता"');
    expect(parseQuery('अआइ').match).toBe('"अआइ"');
    // astral code points are 2 UTF-16 units each: "😀😀" is 2 code points -> LIKE
    expect(parseQuery('😀😀').nameLike).toEqual(['%😀😀%']);
  });
  it('caps at 10 terms', () => {
    const q = Array.from({ length: 25 }, (_, i) => `term${i}`).join(' ');
    const { match } = parseQuery(q);
    expect(match?.split(' AND ')).toHaveLength(10);
    expect(match).toContain('"term9"');
    expect(match).not.toContain('"term10"');
  });
  it('a very long single term does not throw', () => {
    expect(parseQuery('x'.repeat(100_000)).match).toHaveLength(100_002);
  });
});
