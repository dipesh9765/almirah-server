import { HIGHLIGHT_END, HIGHLIGHT_START } from '@almirah/shared';

/** Longest text kept per image: enough for any screenshot, and keeps the trigram index small. */
export const MAX_TEXT = 5000;

/**
 * Same normalisation for indexed text and search terms. Zero-width joiners (U+200C/U+200D) appear in
 * Devanagari OCR output (e.g. "रक्‍कम") but not in what people type, so both sides drop them.
 * `keepLines` keeps one line break between lines, for documents that are shown as text.
 */
export function normalizeText(text: string, max = Number.POSITIVE_INFINITY, keepLines = false): string {
  return (
    text
      .replace(/\u200c|\u200d/g, '')
      // The search highlight markers must never come from the text itself.
      .replaceAll(HIGHLIGHT_START, '')
      .replaceAll(HIGHLIGHT_END, '')
      .replace(/\s+/g, (space) => (keepLines && space.includes('\n') ? '\n' : ' '))
      .trim()
      .slice(0, max)
  );
}
