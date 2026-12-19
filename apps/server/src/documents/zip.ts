import { inflateRawSync } from 'node:zlib';

/** Most unpacked from one file: far more than any real document's text, small enough to stop a zip bomb. */
const MAX_UNPACKED_BYTES = 20 * 1024 * 1024;
const END_OF_DIRECTORY = 0x06054b50;
const DIRECTORY_ENTRY = 0x02014b50;

/**
 * The entries of a zip file (what .docx, .xlsx, .pptx and .odt are) whose names match, in name order
 * ("slide2" before "slide10"). shortcut: no zip64, which only files over 4 GB need.
 */
export function zipEntries(zip: Buffer, wanted: RegExp): string[] {
  let end = zip.length - 22;
  while (end >= 0 && zip.readUInt32LE(end) !== END_OF_DIRECTORY) end--;
  if (end < 0) throw new Error('Not a zip file');
  const found: { name: string; text: string }[] = [];
  let budget = MAX_UNPACKED_BYTES;
  let at = zip.readUInt32LE(end + 16);
  for (let left = zip.readUInt16LE(end + 10); left > 0; left--) {
    if (zip.readUInt32LE(at) !== DIRECTORY_ENTRY) throw new Error('Damaged zip file');
    const method = zip.readUInt16LE(at + 10);
    const packedSize = zip.readUInt32LE(at + 20);
    const nameLength = zip.readUInt16LE(at + 28);
    const local = zip.readUInt32LE(at + 42);
    const name = zip.toString('utf8', at + 46, at + 46 + nameLength);
    if (wanted.test(name)) {
      const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      const packed = zip.subarray(start, start + packedSize);
      // Throws when it would pass what is left; many entries can point at the same packed bytes.
      const bytes = method === 0 ? packed : inflateRawSync(packed, { maxOutputLength: Math.max(budget, 1) });
      budget -= bytes.length;
      if (budget < 0) throw new Error('Zip file unpacks to too much');
      found.push({ name, text: bytes.toString('utf8') });
    }
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  return found.sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true })).map((e) => e.text);
}
