export type RangeResult =
  { kind: 'full' } | { kind: 'partial'; start: number; end: number } | { kind: 'unsatisfiable' };

/**
 * A single `bytes=` range (RFC 9110). Anything malformed or multi-range is ignored and the whole file is
 * served, which every client accepts; only a well-formed range that misses the file is 416.
 */
export function parseRange(header: string | undefined, size: number): RangeResult {
  const m = header === undefined ? null : /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m) return { kind: 'full' };
  const [, from = '', to = ''] = m;
  if (from === '' && to === '') return { kind: 'full' };
  if (from === '') {
    // Suffix: the last n bytes.
    const n = Number(to);
    if (n === 0 || size === 0) return { kind: 'unsatisfiable' };
    return { kind: 'partial', start: Math.max(0, size - n), end: size - 1 };
  }
  const start = Number(from);
  const end = to === '' ? size - 1 : Math.min(Number(to), size - 1);
  if (to !== '' && Number(to) < start) return { kind: 'full' };
  if (start >= size) return { kind: 'unsatisfiable' };
  return { kind: 'partial', start, end };
}
