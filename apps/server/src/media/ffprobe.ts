import { runTool, ToolError } from './tool.js';

const TIMEOUT_MS = 30_000;
/** Nothing a phone records is longer; anything above is garbage output. */
const MAX_SECONDS = 7 * 24 * 3600;

/** ffprobe prints the length in seconds (e.g. "25.043000"); null for anything else ("N/A", empty, negative…). */
export function parseDurationMs(output: string): number | null {
  const text = output.trim();
  if (!/^\d+(\.\d+)?$/.test(text)) return null;
  const seconds = Number(text);
  return Number.isFinite(seconds) && seconds <= MAX_SECONDS ? Math.round(seconds * 1000) : null;
}

/**
 * Length of a video in ms. Rejects with ToolError: `failed` when ffprobe ran but the file gave no usable
 * length, so the caller can tell a bad file from a missing tool.
 */
export async function ffprobeDuration(
  ffprobe: string,
  source: string,
  signal?: AbortSignal,
): Promise<number> {
  const out = await runTool(
    ffprobe,
    [
      '-v',
      'error',
      // Formats are sniffed from content: a crafted file must not make ffprobe open URLs or other files.
      '-protocol_whitelist',
      'file',
      '-show_entries',
      'format=duration',
      '-of',
      'csv=p=0',
      source,
    ],
    { timeoutMs: TIMEOUT_MS, ...(signal ? { signal } : {}) },
  );
  const ms = parseDurationMs(out);
  if (ms === null) throw new ToolError('failed', 'ffprobe gave no usable length');
  return ms;
}

/**
 * `ffmpeg` → `ffprobe`, `C:\tools\ffmpeg.exe` → `C:\tools\ffprobe.exe`: they ship together. Any other name
 * falls back to PATH: running a renamed ffmpeg as ffprobe would fail on every video and mark them all failed.
 */
export function ffprobeNextTo(ffmpeg: string): string {
  return /(^|[\\/])ffmpeg(\.exe)?$/i.test(ffmpeg)
    ? ffmpeg.replace(/ffmpeg(\.exe)?$/i, (_m, ext: string | undefined) => `ffprobe${ext ?? ''}`)
    : 'ffprobe';
}
