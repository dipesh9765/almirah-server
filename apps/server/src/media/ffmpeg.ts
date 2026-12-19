import { rm } from 'node:fs/promises';
import { runTool } from './tool.js';

const TIMEOUT_MS = 30_000;

export interface ImageOutput {
  /** Longest side in pixels; smaller images are not enlarged. */
  maxSide: number;
  format: 'jpeg' | 'png';
  gray?: boolean;
  /** Seek before decoding (video frames). */
  seekSeconds?: number;
}

/**
 * One still image from any photo or video ffmpeg can read, with EXIF rotation applied. Writes `dest`
 * (removed again on failure). Rejects with ToolError.
 */
export async function ffmpegImage(
  ffmpeg: string,
  source: string,
  dest: string,
  out: ImageOutput,
  signal?: AbortSignal,
): Promise<void> {
  const side = String(out.maxSide);
  // min(): fit inside the box without ever enlarging a smaller image.
  const filters = [`scale='min(${side},iw)':'min(${side},ih)':force_original_aspect_ratio=decrease`];
  if (out.gray) filters.push('format=gray');
  const args = [
    '-nostdin',
    '-hide_banner',
    '-loglevel',
    'error',
    // Formats are sniffed from content: a crafted file must not make ffmpeg open URLs or other files.
    '-protocol_whitelist',
    'file',
    ...(out.seekSeconds === undefined ? [] : ['-ss', String(out.seekSeconds)]),
    '-i',
    source,
    '-frames:v',
    '1',
    '-vf',
    filters.join(','),
    ...(out.format === 'jpeg' ? ['-q:v', '5'] : []),
    // Explicit format: `dest` is a temp name whose extension ffmpeg must not have to guess from.
    '-f',
    'image2',
    '-c:v',
    out.format === 'jpeg' ? 'mjpeg' : 'png',
    '-y',
    dest,
  ];
  try {
    await runTool(ffmpeg, args, { timeoutMs: TIMEOUT_MS, ...(signal ? { signal } : {}) });
  } catch (err) {
    await rm(dest, { force: true });
    throw err;
  }
}
