import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_PORT } from '@almirah/shared';
import { z } from 'zod';

/** Where the UB Mannheim installer (winget) puts it. */
export const DEFAULT_TESSERACT = 'C:\\Program Files\\Tesseract-OCR\\tesseract.exe';

/** OCR language models live with the backup unless config says otherwise. */
export function tessdataDir(config: { root: string; tools: { tessdata?: string | undefined } }): string {
  return config.tools.tessdata ?? join(config.root, 'tessdata');
}

const Config = z
  .object({
    root: z.string().min(1).default('D:\\Almirah'),
    port: z.number().int().min(1024).max(65535).default(DEFAULT_PORT),
    autoPause: z
      .object({
        sampleSeconds: z.number().int().min(1).default(10),
        /** Backups pause while more than this share of the laptop's RAM is in use... */
        enterRamPercent: z.number().min(1).max(100).default(90),
        enterCpuPercent: z.number().min(0).max(100).default(80),
        enterSamples: z.number().int().min(1).default(3),
        /** ...and resume once it has stayed below this. */
        exitRamPercent: z.number().min(1).max(100).default(85),
        exitCpuPercent: z.number().min(0).max(100).default(50),
        exitSamples: z.number().int().min(1).default(6),
      })
      .strict()
      .refine(
        (a) => a.exitRamPercent <= a.enterRamPercent && a.exitCpuPercent <= a.enterCpuPercent,
        'the resume levels (exit...) must not be above the pause levels (enter...), or backups would flap',
      )
      .prefault({}),
    /** External programs. A bare name is looked up on PATH. */
    tools: z
      .object({
        ffmpeg: z.string().min(1).default('ffmpeg'),
        /** Default: the ffprobe next to ffmpeg. */
        ffprobe: z.string().min(1).optional(),
        tesseract: z.string().min(1).default(DEFAULT_TESSERACT),
        /** Folder with eng, hin and mar traineddata. Default: `<root>\\tessdata`. */
        tessdata: z.string().min(1).optional(),
        /** Cloudflare's tunnel program, used only when internet access is switched on in the tray. */
        cloudflared: z.string().min(1).default('cloudflared'),
      })
      .strict()
      .prefault({}),
    /**
     * Optional fixed address for internet access. Without it each restart of the laptop gets a new random
     * one. Both come from a tunnel made in the Cloudflare dashboard (Zero Trust > Networks > Tunnels),
     * pointing at http://127.0.0.1:<port>.
     */
    remote: z
      .object({ tunnelToken: z.string().min(1), publicUrl: z.url({ protocol: /^https$/ }) })
      .strict()
      .optional(),
  })
  .strict();
export type Config = z.infer<typeof Config>;

/** `ALMIRAH_CONFIG` if set, else `~/.almirah/config.json`. */
export function configPath(env: NodeJS.ProcessEnv = process.env, home = homedir()): string {
  return env.ALMIRAH_CONFIG ?? join(home, '.almirah', 'config.json');
}

/** A missing file means "all defaults". A present but invalid file is an error: never guess a backup root. */
export function loadConfig(path: string): Config {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return Config.parse({});
    throw err;
  }
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new Error(`${path} is not valid JSON`);
  }
  const result = Config.safeParse(json);
  if (!result.success) throw new Error(`${path} is invalid: ${z.prettifyError(result.error)}`);
  return result.data;
}
