export const API_VERSION = 1;
export const DEFAULT_PORT = 47322;
export const CHUNK_SIZE = 8 * 1024 * 1024;
/** Server rejects chunk bodies larger than this. */
export const MAX_CHUNK_BYTES = CHUNK_SIZE;
/** Max items per POST /files/check request. */
export const MAX_CHECK_ITEMS = 500;
/** `retryAfterSeconds` sent while paused with no end time. */
export const PAUSED_RETRY_SECONDS = 900;
/** PUT header: the byte offset the chunk starts at; must equal the bytes the server has received. */
export const UPLOAD_OFFSET_HEADER = 'upload-offset';
/** Max items per GET /files page. */
export const MAX_LIST_LIMIT = 200;
/** Around the matched words in a search snippet; control characters never occur in OCR text. */
export const HIGHLIGHT_START = '\u0001';
export const HIGHLIGHT_END = '\u0002';
