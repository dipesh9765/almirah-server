import { normalizeText } from '../ocr/text.js';

const MONTH_NAMES = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
];
/** "jan", "january", … and "sept" → 1–12. */
const MONTHS = new Map<string, number>([
  ...MONTH_NAMES.flatMap((name, i): [string, number][] => [
    [name, i + 1],
    [name.slice(0, 3), i + 1],
  ]),
  ['sept', 9],
]);
/** The trigram tokenizer cannot match anything shorter. */
const MIN_FTS_TERM = 3;
const MAX_TERMS = 10;

export interface ParsedQuery {
  /** FTS5 MATCH expression, or null if no term is long enough. */
  match: string | null;
  /** Short terms, matched against the file name with LIKE (already escaped, wrapped in %). */
  nameLike: string[];
  year: number | null;
  /** 1–12. */
  month: number | null;
}

/** Turns what the person typed into filters. Pure: no SQL is built here. */
export function parseQuery(q: string): ParsedQuery {
  const parsed: ParsedQuery = { match: null, nameLike: [], year: null, month: null };
  const phrases: string[] = [];
  for (const raw of normalizeText(q).split(' ').filter(Boolean).slice(0, MAX_TERMS)) {
    const term = raw.toLowerCase();
    const month = MONTHS.get(term) ?? null;
    if (/^\d{4}$/.test(term) && Number(term) >= 1970 && Number(term) <= 2100 && parsed.year === null) {
      parsed.year = Number(term);
    } else if (month !== null && parsed.month === null) {
      parsed.month = month;
    } else if (Array.from(term).length >= MIN_FTS_TERM) {
      // Code points, as the trigram tokenizer counts them.
      phrases.push(`"${term.replaceAll('"', '""')}"`);
    } else {
      parsed.nameLike.push(`%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    }
  }
  if (phrases.length > 0) parsed.match = phrases.join(' AND ');
  return parsed;
}
