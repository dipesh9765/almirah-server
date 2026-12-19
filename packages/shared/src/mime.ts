/** Backed up as documents: the phone looks for these extensions, the laptop's Documents filter for these types. */
const documents: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.txt': 'text/plain',
  '.csv': 'text/csv',
  '.rtf': 'application/rtf',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.odt': 'application/vnd.oasis.opendocument.text',
  '.ods': 'application/vnd.oasis.opendocument.spreadsheet',
  '.odp': 'application/vnd.oasis.opendocument.presentation',
};

export const DOCUMENT_EXTENSIONS: readonly string[] = Object.keys(documents);
export const DOCUMENT_MIMES: readonly string[] = Object.values(documents);

// Phone uploads send this as the file's mime; the server uses it for files found on disk without a row.
const BY_EXTENSION: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.heic': 'image/heic',
  '.heif': 'image/heif',
  '.dng': 'image/x-adobe-dng',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.3gp': 'video/3gpp',
  '.mkv': 'video/x-matroska',
  '.webm': 'video/webm',
  ...documents,
};

/** Mime type from a file name's extension; unknown → application/octet-stream. No Node APIs (runs on the phone). */
export function mimeFromName(name: string): string {
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 && dot > name.lastIndexOf('/') ? name.slice(dot).toLowerCase() : '';
  return BY_EXTENSION[ext] ?? 'application/octet-stream';
}
