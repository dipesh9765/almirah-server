import {
  HIGHLIGHT_END,
  HIGHLIGHT_START,
  type Category,
  type FileKind,
  type FileSummary,
} from '@almirah/shared';
import { z } from 'zod';
import { invalid } from '../errors.js';
import type { ParsedQuery } from '../search/query.js';
import type { Db } from './database.js';
import { kindCondition } from './kind.js';

export interface StoredFile {
  id: number;
  sha256: string;
  storedPath: string;
}

export interface NewFile {
  sha256: string;
  originalName: string;
  phonePath: string | null;
  storedPath: string;
  mime: string;
  size: number;
  category: Category;
  takenAt: string | null;
  uploadedAt: string;
  sourceDeviceId: string | null;
}

const COLUMNS = 'id, sha256, stored_path AS storedPath';
const SORT_DATE = 'coalesce(f.taken_at, f.uploaded_at)';
/** ~40 characters of the OCR text around the match; trigram tokens are one character each. */
const SNIPPET = `snippet(file_search, 2, '${HIGHLIGHT_START}', '${HIGHLIGHT_END}', '…', 40)`;
const SUMMARY_COLUMNS = `f.id, f.original_name AS name, f.mime, f.size, f.category, f.taken_at AS takenAt,
  f.uploaded_at AS uploadedAt, f.favorite, f.phone_path AS phonePath, f.duration_ms AS durationMs, ${SORT_DATE} AS sortDate`;

export interface ListFilter {
  query: ParsedQuery;
  category?: Category | undefined;
  favorite?: boolean | undefined;
  kind?: FileKind | undefined;
  cursor?: string | undefined;
  limit: number;
}

interface SummaryRow {
  id: number;
  name: string;
  mime: string;
  size: number;
  category: Category;
  takenAt: string | null;
  uploadedAt: string;
  favorite: number;
  phonePath: string | null;
  durationMs: number | null;
  sortDate: string;
  snippet?: string | null;
}

export class FilesRepo {
  constructor(private readonly db: Db) {}

  findBySha(sha256: string): StoredFile | undefined {
    return this.db.prepare(`SELECT ${COLUMNS} FROM files WHERE sha256 = ?`).get(sha256) as
      StoredFile | undefined;
  }

  /** Candidates for /files/check: same name, size and (second-precision) taken time. */
  findByNameSizeTakenAt(name: string, size: number, takenAt: string): StoredFile[] {
    return this.db
      .prepare(`SELECT ${COLUMNS} FROM files WHERE original_name = ? AND size = ? AND taken_at = ?`)
      .all(name, size, takenAt) as StoredFile[];
  }

  allStoredPaths(): string[] {
    return this.db.prepare('SELECT stored_path FROM files').pluck().all() as string[];
  }

  insert(file: NewFile): number {
    const result = this.db
      .prepare(
        `INSERT INTO files (sha256, original_name, phone_path, stored_path, mime, size, category, taken_at,
                            uploaded_at, source_device_id)
         VALUES (@sha256, @originalName, @phonePath, @storedPath, @mime, @size, @category, @takenAt,
                 @uploadedAt, @sourceDeviceId)`,
      )
      .run(file);
    return Number(result.lastInsertRowid);
  }

  /** Newest first, keyset-paged so pages stay stable while new uploads arrive. */
  list(filter: ListFilter): { items: FileSummary[]; nextCursor: string | null } {
    const where: string[] = [];
    const params: (string | number)[] = [];
    const { query } = filter;
    // snippet() only works in the query that has the MATCH, so the index is joined rather than sub-selected.
    // shortcut: every match is sorted by date before LIMIT; fine for one person's tens of thousands of
    // files, revisit (page ids first, snippets after) if a broad search gets slow.
    if (query.match !== null) {
      where.push('file_search MATCH ?');
      params.push(query.match);
    }
    for (const like of query.nameLike) {
      where.push("f.original_name LIKE ? ESCAPE '\\'");
      params.push(like);
    }
    // The laptop's local time: a photo from 1 Jan 00:30 IST belongs to January, not 31 Dec UTC.
    if (query.year !== null) {
      where.push(`strftime('%Y', ${SORT_DATE}, 'localtime') = ?`);
      params.push(String(query.year));
    }
    if (query.month !== null) {
      where.push(`strftime('%m', ${SORT_DATE}, 'localtime') = ?`);
      params.push(String(query.month).padStart(2, '0'));
    }
    if (filter.category) {
      where.push('f.category = ?');
      params.push(filter.category);
    }
    if (filter.favorite) where.push('f.favorite = 1');
    if (filter.kind) where.push(kindCondition(filter.kind, 'f'));
    if (filter.cursor !== undefined) {
      const [date, id] = decodeCursor(filter.cursor);
      // Row-value form, same expression as files_by_date, so the index serves it.
      where.push(`(${SORT_DATE}, f.id) < (?, ?)`);
      params.push(date, id);
    }
    const rows = this.db
      .prepare(
        `SELECT ${SUMMARY_COLUMNS}, ${query.match === null ? 'NULL' : SNIPPET} AS snippet FROM files f
         ${query.match === null ? '' : 'JOIN file_search ON file_search.rowid = f.id'}
         ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''}
         ORDER BY ${SORT_DATE} DESC, f.id DESC LIMIT ?`,
      )
      .all(...params, filter.limit + 1) as SummaryRow[];
    const page = rows.slice(0, filter.limit);
    const last = page.at(-1);
    return {
      items: page.map(toSummary),
      nextCursor: rows.length > filter.limit && last ? encodeCursor(last.sortDate, last.id) : null,
    };
  }

  summary(id: number): FileSummary | undefined {
    const row = this.db.prepare(`SELECT ${SUMMARY_COLUMNS} FROM files f WHERE f.id = ?`).get(id) as
      SummaryRow | undefined;
    return row && toSummary(row);
  }

  find(id: number): (StoredFile & { mime: string; size: number }) | undefined {
    return this.db.prepare(`SELECT ${COLUMNS}, mime, size FROM files WHERE id = ?`).get(id) as
      (StoredFile & { mime: string; size: number }) | undefined;
  }

  /** Returns false if there is no such file. */
  setFavorite(id: number, favorite: boolean): boolean {
    return (
      this.db.prepare('UPDATE files SET favorite = ? WHERE id = ?').run(favorite ? 1 : 0, id).changes > 0
    );
  }
}

function toSummary({ phonePath, favorite, sortDate: _sortDate, snippet, ...row }: SummaryRow): FileSummary {
  const slash = phonePath?.lastIndexOf('/') ?? -1;
  return {
    ...row,
    favorite: favorite === 1,
    folder: phonePath && slash > 0 ? phonePath.slice(0, slash) : null,
    // Only when the photo's text matched: a name-only match highlights nothing in the text.
    snippet: snippet?.includes(HIGHLIGHT_START) ? snippet.replace(/\s+/g, ' ') : null,
  };
}

function encodeCursor(date: string, id: number): string {
  return Buffer.from(JSON.stringify([date, id])).toString('base64url');
}

const Cursor = z.tuple([z.string().min(1).max(64), z.number().int().positive()]);

function decodeCursor(cursor: string): [string, number] {
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    throw invalid('Bad cursor');
  }
  const parsed = Cursor.safeParse(value);
  if (!parsed.success) throw invalid('Bad cursor');
  return parsed.data;
}
