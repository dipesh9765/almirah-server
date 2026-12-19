import { open, readFile, stat } from 'node:fs/promises';
import { mimeFromName } from '@almirah/shared';
import { getDocumentProxy } from 'unpdf';
import { zipEntries } from './zip.js';

/** Longest text kept per document: about 40 pages. */
export const MAX_DOCUMENT_TEXT = 100_000;
/** Bigger files are not read: they are loaded whole into memory. */
const MAX_FILE_BYTES = 100 * 1024 * 1024;

/** The words in a document, or '' if this kind of file (or this one) has none that can be read. */
export type DocumentTextExtractor = (path: string, mime: string, signal: AbortSignal) => Promise<string>;

/** Where each zipped format keeps its text. */
const ZIPPED: Partial<Record<string, RegExp>> = Object.fromEntries(
  (
    [
      ['a.docx', /^word\/document\.xml$/],
      // shortcut: a spreadsheet's words only; numbers live in the sheets, which would swamp the index.
      ['a.xlsx', /^xl\/sharedStrings\.xml$/],
      ['a.pptx', /^ppt\/slides\/slide\d+\.xml$/],
      ['a.odt', /^content\.xml$/],
      ['a.ods', /^content\.xml$/],
      ['a.odp', /^content\.xml$/],
    ] as const
  ).map(([name, entries]) => [mimeFromName(name), entries]),
);

/**
 * shortcut: old binary .doc/.xls/.ppt and .rtf are not read, and neither are scanned PDFs (pictures of
 * pages); add a converter, or OCR of rendered pages, if those are missed.
 */
export const extractDocumentText: DocumentTextExtractor = async (path, mime, signal) => {
  if ((await stat(path)).size > MAX_FILE_BYTES) return '';
  if (mime === 'application/pdf') return pdfText(await readFile(path), signal);
  if (mime.startsWith('text/') && mime !== 'text/rtf') return plainText(path);
  const entries = ZIPPED[mime];
  return entries
    ? zipEntries(await readFile(path), entries)
        .map(xmlText)
        .join('\n')
    : '';
};

/** shortcut: runs on the server's own thread, yielding between pages; move to a worker if uploads stall. */
async function pdfText(bytes: Buffer, signal: AbortSignal): Promise<string> {
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  try {
    let text = '';
    for (let n = 1; n <= pdf.numPages && text.length < MAX_DOCUMENT_TEXT; n++) {
      signal.throwIfAborted();
      const content = await (await pdf.getPage(n)).getTextContent();
      for (const item of content.items) {
        if ('str' in item) text += item.hasEOL ? `${item.str}\n` : item.str;
      }
      text += '\n';
    }
    return text;
  } finally {
    await pdf.loadingTask.destroy();
  }
}

async function plainText(path: string): Promise<string> {
  const file = await open(path);
  try {
    // Four bytes is the most one character takes.
    const { buffer, bytesRead } = await file.read(Buffer.alloc(MAX_DOCUMENT_TEXT * 4), 0);
    const bytes = buffer.subarray(0, bytesRead);
    const utf16 = bytes[0] === 0xff && bytes[1] === 0xfe;
    return new TextDecoder(utf16 ? 'utf-16le' : 'utf-8').decode(bytes);
  } finally {
    await file.close();
  }
}

const ENTITIES: Partial<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function xmlText(xml: string): string {
  return (
    xml
      // Ends of paragraphs, rows and spreadsheet strings are line breaks; tabs and cells are spaces.
      .replace(/<\/(w:p|a:p|text:p|text:h|si|table:table-row)>|<(w:br|text:line-break)\/>/g, '\n')
      .replace(/<(w:tab|text:tab|text:s)\b[^<>]*>|<\/table:table-cell>/g, ' ')
      .replace(/<[^<>]*>/g, '') // [^<>]: a run of unclosed '<' must not go quadratic
      .replace(/&(#x?[0-9a-f]+|\w+);/gi, (whole, name: string) => {
        if (!name.startsWith('#')) return ENTITIES[name] ?? whole;
        const code = Number(name[1] === 'x' ? `0x${name.slice(2)}` : name.slice(1));
        return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
      })
  );
}
