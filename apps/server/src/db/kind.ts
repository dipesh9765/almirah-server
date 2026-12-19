import { DOCUMENT_MIMES, type FileKind } from '@almirah/shared';

/** The document types as an SQL list (constants of ours, never user input). */
export const DOCUMENT_MIME_LIST = DOCUMENT_MIMES.map((m) => `'${m}'`).join(', ');

/** SQL condition for one kind of file, by type rather than folder. */
export function kindCondition(kind: FileKind, table: string): string {
  if (kind === 'video') return `${table}.mime LIKE 'video/%'`;
  if (kind === 'media') return `(${table}.mime LIKE 'image/%' OR ${table}.mime LIKE 'video/%')`;
  return `${table}.mime IN (${DOCUMENT_MIME_LIST})`;
}
