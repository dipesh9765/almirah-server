import { spawn } from 'node:child_process';

/**
 * Why an external program (ffmpeg, tesseract) did not succeed. Only `failed` says something about the input
 * file; the others are about the laptop and are worth retrying later.
 */
export class ToolError extends Error {
  constructor(
    readonly kind: 'missing' | 'timeout' | 'aborted' | 'failed',
    message: string,
  ) {
    super(message);
    this.name = 'ToolError';
  }
}

/** Text from OCR is a few KB; anything this large is a runaway. */
const MAX_STDOUT = 1024 * 1024;

export interface RunOptions {
  timeoutMs: number;
  signal?: AbortSignal;
  env?: NodeJS.ProcessEnv;
}

/** Runs a program with an argv array (no shell), and resolves with its stdout. */
export function runTool(command: string, args: readonly string[], options: RunOptions): Promise<string> {
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(new ToolError('aborted', 'Stopped'));
      return;
    }
    const child = spawn(command, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      ...(options.env ? { env: { ...process.env, ...options.env } } : {}),
    });
    const out: Buffer[] = [];
    let stderr = '';
    let ending: ToolError | null = null;
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-500);
    });
    const stop = (reason: ToolError) => {
      ending ??= reason;
      child.kill();
    };
    let outBytes = 0;
    child.stdout.on('data', (chunk: Buffer) => {
      outBytes += chunk.length;
      if (outBytes > MAX_STDOUT) stop(new ToolError('failed', `${command} wrote too much output`));
      else out.push(chunk);
    });
    const timer = setTimeout(() => {
      stop(new ToolError('timeout', `${command} timed out`));
    }, options.timeoutMs);
    const onAbort = () => {
      stop(new ToolError('aborted', 'Stopped'));
    };
    options.signal?.addEventListener('abort', onAbort, { once: true });
    const done = () => {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
    };
    // 'close' follows 'error' only if the process started; settle from whichever comes first.
    // 'error' also fires if kill() fails on a running child: only a spawn failure means the tool is missing.
    child.on('error', (err) => {
      if (child.pid !== undefined) return;
      done();
      reject(new ToolError('missing', `${command} could not start: ${err.message}`));
    });
    child.once('close', (code) => {
      done();
      if (ending) reject(ending);
      else if (code === 0) resolve(Buffer.concat(out).toString('utf8'));
      else reject(new ToolError('failed', `${command} failed (${String(code)}): ${stderr.trim()}`));
    });
  });
}
