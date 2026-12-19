import { ToolError, runTool } from '../media/tool.js';

/** 'block': one block of text (screenshots, chats). 'auto': let the engine find scattered text (camera photos). */
export type TextLayout = 'block' | 'auto';

export interface OcrEngine {
  /** Text in a prepared (grey PNG) image. Rejects with ToolError. */
  recognize(imagePath: string, layout: TextLayout, signal: AbortSignal): Promise<string>;
}

const TIMEOUT_MS = 60_000;
const MISSING_LANGUAGE = /Failed loading language|Error opening data file/;

/** tesseract.exe with English, Hindi and Marathi (Spike 2: always all three, one thread). */
export class TesseractCliEngine implements OcrEngine {
  constructor(
    private readonly tesseract: string,
    private readonly tessdata: string,
  ) {}

  async recognize(imagePath: string, layout: TextLayout, signal: AbortSignal): Promise<string> {
    try {
      return await this.run(imagePath, layout, signal);
    } catch (err) {
      // Missing language files are a setup problem, not this image's: don't use up its attempts.
      if (err instanceof ToolError && err.kind === 'failed' && MISSING_LANGUAGE.test(err.message)) {
        throw new ToolError('missing', err.message);
      }
      throw err;
    }
  }

  private run(imagePath: string, layout: TextLayout, signal: AbortSignal): Promise<string> {
    return runTool(
      this.tesseract,
      [
        imagePath,
        'stdout',
        '-l',
        'eng+hin+mar',
        // --psm 6 keeps whole lines of a screenshot together (Marathi lost first words with the default).
        '--psm',
        layout === 'block' ? '6' : '3',
        '--tessdata-dir',
        this.tessdata,
      ],
      { timeoutMs: TIMEOUT_MS, signal, env: { OMP_THREAD_LIMIT: '1' } },
    );
  }
}
