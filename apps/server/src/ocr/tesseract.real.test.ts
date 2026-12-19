import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runTool } from '../media/tool.js';
import { TesseractCliEngine } from './ocrEngine.js';

const TESSERACT = 'C:\\Program Files\\Tesseract-OCR\\tesseract.exe';
const TESSDATA = 'D:\\DEVELOPMENT\\PersonalDrive\\spikes\\ocr\\tessdata';
const FONT = 'C:/Windows/Fonts/arial.ttf';
const ready = existsSync(TESSERACT) && existsSync(TESSDATA) && existsSync(FONT);

describe.skipIf(!ready)('TesseractCliEngine (real)', () => {
  it('reads text rendered by ffmpeg', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'almirah-ocr-'));
    try {
      mkdirSync(dir, { recursive: true });
      const png = join(dir, 'in.png');
      await runTool(
        'ffmpeg',
        [
          '-v',
          'error',
          '-f',
          'lavfi',
          '-i',
          'color=white:s=900x160',
          '-vf',
          `drawtext=fontfile='C\\:/Windows/Fonts/arial.ttf':text='Payment received 2025':fontsize=64:fontcolor=black:x=20:y=50`,
          '-frames:v',
          '1',
          '-y',
          png,
        ],
        { timeoutMs: 30_000 },
      );
      const text = await new TesseractCliEngine(TESSERACT, TESSDATA).recognize(
        png,
        'block',
        new AbortController().signal,
      );
      expect(text).toContain('Payment');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
