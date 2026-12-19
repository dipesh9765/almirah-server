import { existsSync } from 'node:fs';
import { ffmpegImage, type ImageOutput } from '../media/ffmpeg.js';
import { ToolError } from '../media/tool.js';
import { THUMB_SIZE, ThumbnailError, type ThumbnailGenerator } from './thumbnailGenerator.js';

const OUTPUT: ImageOutput = { maxSide: THUMB_SIZE, format: 'jpeg' };

/** One tool for photos and videos (a frame at 1 s, or the first frame of a shorter clip). */
export class FfmpegThumbnailer implements ThumbnailGenerator {
  constructor(private readonly ffmpeg: string) {}

  supports(mime: string): boolean {
    return mime.startsWith('image/') || mime.startsWith('video/');
  }

  async generate(source: string, mime: string, dest: string): Promise<void> {
    if (mime.startsWith('video/')) {
      try {
        await this.run(source, dest, { ...OUTPUT, seekSeconds: 1 });
        if (existsSync(dest)) return;
      } catch (err) {
        if (!(err instanceof ThumbnailError) || !err.permanent) throw err;
      }
      // Seeking past the end of a clip under 1 s fails (or writes nothing): take the first frame instead.
    }
    await this.run(source, dest, OUTPUT);
    if (!existsSync(dest)) throw new ThumbnailError('ffmpeg produced no image', true);
  }

  private async run(source: string, dest: string, out: ImageOutput): Promise<void> {
    try {
      await ffmpegImage(this.ffmpeg, source, dest, out);
    } catch (err) {
      if (!(err instanceof ToolError)) throw err;
      // Only a run that finished with an error says the file itself is unusable.
      throw new ThumbnailError(err.message, err.kind === 'failed');
    }
  }
}
