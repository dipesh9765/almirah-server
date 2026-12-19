import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { mimeFromName } from '@almirah/shared';
import { describe, expect, it } from 'vitest';
import { ensureParent, tempRoot } from '../testing/harness.js';
import { extractDocumentText, MAX_DOCUMENT_TEXT } from './extract.js';
import { zipEntries } from './zip.js';

/** A zip with deflated entries, as Office writes them. */
function zip(entries: Record<string, string>): Buffer {
  const locals: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(entries)) {
    const data = deflateRawSync(Buffer.from(text));
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt16LE(name.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(offset, 42);
    locals.push(local, Buffer.from(name), data);
    directory.push(entry, Buffer.from(name));
    offset += 30 + name.length + data.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(entries).length, 10);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...directory, end]);
}

/** A one-page PDF showing one line of text. */
function pdf(line: string): Buffer {
  const stream = `BT /F1 12 Tf 72 720 Td (${line}) Tj ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${String(stream.length)} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let body = '%PDF-1.4\n';
  const offsets = objects.map((o, i) => {
    const at = body.length;
    body += `${String(i + 1)} 0 obj\n${o}\nendobj\n`;
    return at;
  });
  const xref = body.length;
  body += `xref\n0 6\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  body += `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${String(xref)}\n%%EOF`;
  return Buffer.from(body);
}

const read = (name: string, bytes: Buffer | string) => {
  const root = tempRoot();
  ensureParent(root);
  const path = join(dirname(root), name);
  writeFileSync(path, bytes);
  return extractDocumentText(path, mimeFromName(name), new AbortController().signal);
};

describe('extractDocumentText', () => {
  it('reads a PDF', async () => {
    expect(await read('a.pdf', pdf('Electricity bill March'))).toContain('Electricity bill March');
  });
  it('reads Word paragraphs as lines and decodes entities', async () => {
    const xml =
      '<w:document><w:p><w:r><w:t>Rent &amp; deposit</w:t></w:r></w:p><w:p><w:t>&#2352;&#x915;</w:t></w:p></w:document>';
    const text = await read('a.docx', zip({ 'word/document.xml': xml, 'word/styles.xml': '<x>no</x>' }));
    expect(text).toBe('Rent & deposit\nरक\n');
  });
  it('reads slides in number order and spreadsheet words', async () => {
    const slide = (t: string) => `<a:p><a:t>${t}</a:t></a:p>`;
    const deck = zip({ 'ppt/slides/slide10.xml': slide('ten'), 'ppt/slides/slide2.xml': slide('two') });
    expect(await read('a.pptx', deck)).toBe('two\n\nten\n');
    const sheet = zip({ 'xl/sharedStrings.xml': '<sst><si><t>Name</t></si><si><t>Amount</t></si></sst>' });
    expect(await read('a.xlsx', sheet)).toBe('Name\nAmount\n');
  });
  it('reads text files, UTF-16 too, and only the start of huge ones', async () => {
    expect(await read('a.csv', 'a,b')).toBe('a,b');
    expect(await read('a.txt', Buffer.from('﻿hello', 'utf16le'))).toBe('hello');
    expect((await read('b.txt', 'x'.repeat(MAX_DOCUMENT_TEXT * 5))).length).toBe(MAX_DOCUMENT_TEXT * 4);
  });
  it('gives nothing for formats it cannot read, and rejects a damaged file', async () => {
    expect(await read('a.doc', 'binary')).toBe('');
    await expect(read('a.docx', 'not a zip file at all, just words')).rejects.toThrow('zip');
    await expect(read('a.pdf', 'not a pdf')).rejects.toThrow();
  });
});

describe('zipEntries', () => {
  it('refuses a truncated directory', () => {
    const bytes = zip({ 'a.xml': 'x' });
    bytes.writeUInt32LE(0, bytes.readUInt32LE(bytes.length - 6));
    expect(() => zipEntries(bytes, /a/)).toThrow('Damaged');
  });
});
