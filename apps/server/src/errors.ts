import type { ErrorCode } from '@almirah/shared';

/** An expected failure that maps to an HTTP status and an ErrorResponse body. */
export class AppError extends Error {
  constructor(
    readonly code: ErrorCode,
    readonly status: number,
    message: string,
    readonly extra: { received?: number; retryAfterSeconds?: number } = {},
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export const notFound = (what: string) => new AppError('not_found', 404, `${what} not found`);
export const invalid = (message: string) => new AppError('invalid_request', 400, message);
export const offsetMismatch = (received: number) =>
  new AppError('offset_mismatch', 409, 'Chunk offset does not match the bytes received', { received });
export const insufficientStorage = () =>
  new AppError('insufficient_storage', 507, 'Not enough free space on the backup drive');
