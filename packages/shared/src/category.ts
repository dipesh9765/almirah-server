export const CATEGORIES = [
  'camera',
  'screenshots',
  'whatsapp',
  'videos',
  'documents',
  'downloads',
  'other',
] as const;
export type Category = (typeof CATEGORIES)[number];

const DOCUMENT_MIME =
  /^(application\/(pdf|msword|rtf|vnd\.(ms-|openxmlformats-officedocument\.|oasis\.opendocument\.))|text\/(plain|csv))\b/;

// Order matters: the first matching rule wins (a WhatsApp video is 'whatsapp', not 'videos').
const RULES: readonly [Category, (path: string, mime: string) => boolean][] = [
  // A folder named "WhatsApp" or starting "WhatsApp " (e.g. "WhatsApp Business").
  ['whatsapp', (p) => /\/whatsapp[ /]/.test(p)],
  ['screenshots', (p) => p.includes('/screenshots/')],
  ['camera', (p) => p.includes('/dcim/camera/')],
  ['videos', (_, m) => m.startsWith('video/')],
  ['documents', (_, m) => DOCUMENT_MIME.test(m)],
  ['downloads', (p) => /\/downloads?\//.test(p)],
];

/** Single source of the category rules shared by phone and laptop. */
export function categoryFor(phonePath: string, mime: string): Category {
  const path = `/${phonePath.replaceAll('\\', '/').toLowerCase()}`.replace(/\/+/g, '/');
  const type = mime.toLowerCase();
  return RULES.find(([, matches]) => matches(path, type))?.[0] ?? 'other';
}
