import { existsSync } from 'node:fs';
import { extname, join } from 'node:path';

const MAX_NAME_LENGTH = 150;
// eslint-disable-next-line no-control-regex -- control characters are exactly what we strip
const INVALID_CHARS = /[<>:"/\\|?*\u0000-\u001f\u007f]/g;
// Windows device names, also with an extension and with spaces before it ("NUL .txt").
const RESERVED = /^(con|prn|aux|nul|com[1-9\u00b9\u00b2\u00b3]|lpt[1-9\u00b9\u00b2\u00b3])\s*(\..*)?$/i;

/** Turns a phone-supplied name into one that is safe as a single Windows path segment. */
export function safeFileName(input: string): string {
  let name = input
    .normalize('NFC')
    .replace(INVALID_CHARS, '')
    .replace(/[. ]+$/, '')
    .trim();
  if (RESERVED.test(name)) name = `_${name}`;
  const chars = Array.from(name); // code points, so truncation never splits a surrogate pair
  if (chars.length > MAX_NAME_LENGTH) {
    const ext = Array.from(extname(name)).slice(0, 20);
    const base = chars
      .slice(0, MAX_NAME_LENGTH - ext.length)
      .join('')
      .replace(/[. ]+$/, '');
    name = base + ext.join('');
  }
  return name === '' || name.startsWith('.') ? `file${name}` : name;
}

/**
 * First free path for `name` in `dir`: "a.jpg", "a (1).jpg", "a (2).jpg"…
 * Must be followed synchronously by the rename that claims it: Windows rename overwrites an existing
 * target silently, so the existence check and the rename must not be separated by an await.
 */
export function uniquePath(dir: string, name: string): string {
  const ext = extname(name);
  const base = name.slice(0, name.length - ext.length);
  for (let n = 0; ; n++) {
    const candidate = join(dir, n === 0 ? name : `${base} (${n})${ext}`);
    if (!existsSync(candidate)) return candidate;
  }
}
