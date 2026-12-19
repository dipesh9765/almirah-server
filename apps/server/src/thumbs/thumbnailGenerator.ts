/** Longest side of a thumbnail, in pixels. */
export const THUMB_SIZE = 320;

/** Why a thumbnail could not be made. Only `permanent` failures are remembered. */
export class ThumbnailError extends Error {
  constructor(
    message: string,
    /** True when the file itself is the problem (corrupt, unsupported); false for a missing tool or a timeout. */
    readonly permanent: boolean,
  ) {
    super(message);
    this.name = 'ThumbnailError';
  }
}

export interface ThumbnailGenerator {
  supports(mime: string): boolean;
  /** Writes a JPEG at `dest`, longest side THUMB_SIZE. Rejects with ThumbnailError. */
  generate(source: string, mime: string, dest: string): Promise<void>;
}
