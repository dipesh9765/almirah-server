import { z } from 'zod';
import { CATEGORIES } from './category.js';
import { API_VERSION, MAX_CHECK_ITEMS, MAX_LIST_LIMIT } from './constants.js';

const isoDate = z.iso.datetime({ offset: true });
const byteCount = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
/** Zero-byte files are not backed up, so anything uploaded or checked has at least one byte. */
const fileSize = byteCount.min(1);
const name = z.string().trim().min(1).max(255);
const id = z.string().min(1).max(200);
/** One-time pairing code: 24 random bytes as base64url. */
const pairingCode = z.string().regex(/^[A-Za-z0-9_-]{32}$/);

export const PairingPayload = z.object({
  v: z.literal(1),
  host: z.string().min(1),
  port: z.number().int().min(1).max(65535),
  code: pairingCode,
});
export type PairingPayload = z.infer<typeof PairingPayload>;

/** `deviceId` is sent when re-pairing, so the server replaces that device's token instead of adding a device. */
export const PairRequest = z.object({ code: pairingCode, deviceName: name, deviceId: id.optional() });
export type PairRequest = z.infer<typeof PairRequest>;

export const PairResponse = z.object({ deviceId: id, token: z.string().min(1) });
export type PairResponse = z.infer<typeof PairResponse>;

/** `GET /hello?device=&nonce=`: unauthenticated, so the phone can find its laptop without sending a token. */
export const HelloQuery = z.object({
  device: id.optional(),
  nonce: z
    .string()
    .regex(/^[0-9a-f]{32}$/)
    .optional(),
});
export type HelloQuery = z.infer<typeof HelloQuery>;

/**
 * `proof` is sha256(helloProofInput(sha256(token), nonce)) in hex, present only when the laptop knows
 * `device`. Only the real laptop (or someone holding the token) can compute it, so the phone verifies it
 * before trusting the host, and the token itself is never sent to an unverified device.
 */
export const HelloResponse = z.object({
  app: z.literal('almirah'),
  apiVersion: z.literal(API_VERSION),
  proof: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
});
export type HelloResponse = z.infer<typeof HelloResponse>;

/** What both sides hash for the proof; `tokenHash` is the sha256 hex of the device token. */
export const helloProofInput = (tokenHash: string, nonce: string): string =>
  `almirah-hello:${tokenHash}:${nonce}`;

export const ServerState = z.enum(['running', 'paused', 'busy']);
export type ServerState = z.infer<typeof ServerState>;

export const StatusResponse = z.object({
  apiVersion: z.literal(API_VERSION),
  state: ServerState,
  pausedUntil: isoDate.nullable(),
  freeBytes: byteCount,
  serverTime: isoDate,
});
export type StatusResponse = z.infer<typeof StatusResponse>;

/**
 * `GET /remote` (paired phones only): the HTTPS address that reaches this laptop from outside the home
 * network, or null when internet access is off or not ready. The phone stores it while it is on the home
 * network and falls back to it when the laptop's local address does not answer.
 */
export const RemoteResponse = z.object({ url: z.url().nullable() });
export type RemoteResponse = z.infer<typeof RemoteResponse>;

export const CheckItem = z.object({ key: id, name, size: fileSize, takenAt: isoDate.nullable() });
export type CheckItem = z.infer<typeof CheckItem>;

export const FileCheckRequest = z.object({ items: z.array(CheckItem).max(MAX_CHECK_ITEMS) });
export type FileCheckRequest = z.infer<typeof FileCheckRequest>;

export const FileCheckResponse = z.object({ known: z.array(id) });
export type FileCheckResponse = z.infer<typeof FileCheckResponse>;

/** Idempotent on (device, assetKey, size, modifiedAt): repeating it returns the same upload. */
export const CreateUploadRequest = z.object({
  assetKey: id,
  name,
  size: fileSize,
  mime: z.string().min(1).max(127),
  takenAt: isoDate.nullable(),
  modifiedAt: isoDate,
  phonePath: z.string().min(1).max(1024),
});
export type CreateUploadRequest = z.infer<typeof CreateUploadRequest>;

/** Returned by POST /uploads, GET /uploads/:id and PUT /uploads/:id. */
export const UploadState = z.discriminatedUnion('complete', [
  z.object({ uploadId: id, complete: z.literal(false), received: byteCount }),
  z.object({
    uploadId: id,
    complete: z.literal(true),
    received: byteCount,
    fileId: z.number().int().positive(),
    duplicate: z.boolean(),
  }),
]);
export type UploadState = z.infer<typeof UploadState>;

export const ErrorCode = z.enum([
  'unauthorized',
  'paused',
  'invalid_request',
  'offset_mismatch',
  'upload_busy',
  'not_found',
  'insufficient_storage',
  'too_large',
  'rate_limited',
  'internal',
]);
export type ErrorCode = z.infer<typeof ErrorCode>;

export const ErrorResponse = z.object({
  error: ErrorCode,
  message: z.string(),
  /** Set with `offset_mismatch`: the offset the next chunk must start at. */
  received: byteCount.optional(),
  retryAfterSeconds: z.number().int().positive().optional(),
});
export type ErrorResponse = z.infer<typeof ErrorResponse>;

export const FileSummary = z.object({
  id: z.number().int().positive(),
  name: z.string(),
  mime: z.string(),
  size: byteCount,
  category: z.enum(CATEGORIES),
  takenAt: isoDate.nullable(),
  uploadedAt: isoDate,
  favorite: z.boolean(),
  /** Folder on the phone it came from (e.g. "DCIM/Camera"), if known. */
  folder: z.string().nullable(),
  /** Length of a video in milliseconds once the laptop has read it; null for photos and until then. */
  durationMs: z.number().int().nonnegative().nullable().optional(),
  /** Text from inside the photo around what matched, with HIGHLIGHT_START/END around the hits. */
  snippet: z.string().nullable().optional(),
});
export type FileSummary = z.infer<typeof FileSummary>;

export const FileKind = z.enum(['video', 'document', 'media']);
export type FileKind = z.infer<typeof FileKind>;

/** Query string of GET /files: browse, search and favourites in one. */
export const ListFilesQuery = z.object({
  q: z.string().max(200).optional(),
  category: z.enum(CATEGORIES).optional(),
  favorite: z.literal('1').optional(),
  /** By file type whatever its folder. 'media' is photos and videos. */
  kind: FileKind.optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(MAX_LIST_LIMIT).optional(),
});
export type ListFilesQuery = z.infer<typeof ListFilesQuery>;

export const ListFilesResponse = z.object({
  items: z.array(FileSummary),
  nextCursor: z.string().nullable(),
  /** Files whose text the laptop has not read yet: search may still miss them. */
  textPending: z.number().int().nonnegative().default(0),
});
export type ListFilesResponse = z.infer<typeof ListFilesResponse>;

export const FavoriteRequest = z.object({ favorite: z.boolean() });
export type FavoriteRequest = z.infer<typeof FavoriteRequest>;
