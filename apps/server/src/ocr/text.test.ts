import { describe, expect, it } from 'vitest';
import { normalizeText } from './text.js';

describe('normalizeText', () => {
  it('drops ZWNJ/ZWJ so indexed text matches what people type', () => {
    expect(normalizeText('रक्‍कम')).toBe('रक्कम');
    expect(normalizeText('a‌b‍c')).toBe('abc');
  });
  it('collapses all whitespace runs and trims', () => {
    expect(normalizeText('  Payment \n\n received\t2025  \r\n')).toBe('Payment received 2025');
  });
  it('empty and whitespace-only give an empty string', () => {
    expect(normalizeText('')).toBe('');
    expect(normalizeText(' \n\t ')).toBe('');
  });
  it('caps the length after cleaning', () => {
    expect(normalizeText('ab '.repeat(10), 5)).toBe('ab ab');
    expect(normalizeText('x'.repeat(100_000), 20_000)).toHaveLength(20_000);
  });
  it('drops the search highlight markers so they can only come from the search', () => {
    expect(normalizeText('a\u0001b\u0002c')).toBe('abc');
  });
});
