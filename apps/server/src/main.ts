/**
 * Composition root: the only place that picks platform implementations.
 *   node dist/main.js            run (tray + server)
 *   node dist/main.js install    start at logon + firewall rule (elevated)
 *   node dist/main.js uninstall  remove both (elevated)
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';
import { configPath, loadConfig, tessdataDir, type Config } from './config.js';
import { lanAddress } from './net/lanAddress.js';
import { FALLBACK_CLOUDFLARED, RemoteAccess } from './net/remoteAccess.js';
import { WindowsTaskSchedulerInstaller, type AutoStartInstaller } from './platform/autoStart.js';
import { NodeOsResourceMonitor } from './platform/resourceMonitor.js';
import { WindowsShell } from './platform/shell.js';
import { Systray2Tray } from './platform/tray.js';
import { Runtime } from './runtime/runtime.js';
import { ffprobeDuration, ffprobeNextTo } from './media/ffprobe.js';
import { FfmpegThumbnailer } from './thumbs/ffmpegThumbnailer.js';
import { TesseractCliEngine } from './ocr/ocrEngine.js';

const mainScript = fileURLToPath(import.meta.url);
// Runs headless under Task Scheduler, so failures before the backup drive's log exists go here.
const fallbackLog = join(homedir(), '.almirah', 'almirah-startup.log');

function logFallback(message: string, err?: unknown): void {
  const detail =
    err instanceof Error ? (err.stack ?? err.message) : err === undefined ? '' : JSON.stringify(err);
  const line = `${new Date().toISOString()} ${message}${detail ? `\n${detail}` : ''}\n`;
  process.stderr.write(line);
  try {
    mkdirSync(dirname(fallbackLog), { recursive: true });
    appendFileSync(fallbackLog, line);
  } catch {
    // stderr already has it
  }
}

function run(config: Config): Promise<void> {
  const remote = new RemoteAccess({
    port: config.port,
    commands: [config.tools.cloudflared, FALLBACK_CLOUDFLARED],
    named: config.remote,
    log: logFallback,
  });
  // Windows does not end a child program with its parent: never leave a tunnel running without Almirah.
  process.once('exit', () => {
    remote.stop();
  });
  const runtime = new Runtime({
    config,
    remote,
    tray: new Systray2Tray(),
    shell: new WindowsShell(),
    monitor: new NodeOsResourceMonitor(),
    lanAddress,
    now: () => new Date(),
    log: logFallback,
    exit: (code) => process.exit(code),
    createApp: (serverState) =>
      createApp({
        root: config.root,
        serverState,
        pairingTarget: async () => ({ host: await lanAddress(), port: config.port }),
        remoteUrl: () => remote.url(),
        thumbnails: new FfmpegThumbnailer(config.tools.ffmpeg),
        ocr: {
          engine: new TesseractCliEngine(config.tools.tesseract, tessdataDir(config)),
          ffmpeg: config.tools.ffmpeg,
        },
        durations: {
          probe: (path, signal) =>
            ffprobeDuration(config.tools.ffprobe ?? ffprobeNextTo(config.tools.ffmpeg), path, signal),
        },
        logger: {
          level: 'info',
          file: join(config.root, 'logs', 'almirah.log'),
          redact: ['req.headers.authorization'],
        },
      }),
  });
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => void runtime.stop(0));
  return runtime.start();
}

function isElevated(command: string, installer: AutoStartInstaller): boolean {
  if (installer.isElevated()) return true;
  console.error(
    `"${command}" changes Task Scheduler and the firewall, so it needs an administrator terminal.`,
  );
  console.error('Right-click Terminal > Run as administrator, then run the same command again.');
  return false;
}

/** The value after `--user` (the account whose desktop should run Almirah), if given. */
function userArg(): string | undefined {
  const at = process.argv.indexOf('--user');
  return at === -1 ? undefined : process.argv[at + 1];
}

function install(config: Config, installer: AutoStartInstaller): number {
  // The task must run the built JavaScript, never a .ts file run through a dev loader.
  if (!mainScript.endsWith('.js')) {
    console.error('Run install from the built app: npm run build, then node dist/main.js install.');
    return 1;
  }
  if (!isElevated('install', installer)) return 1;
  const user = userArg();
  const warnings = installer.install({
    nodePath: process.execPath,
    mainScript,
    workingDir: dirname(dirname(mainScript)),
    port: config.port,
    ...(user === undefined ? {} : { user }),
  });
  console.log(`Almirah is running and will start at every logon of ${user ?? userInfo().username}.`);
  console.log(`Phones connect on port ${config.port} (Private networks only).`);
  for (const warning of warnings) console.log(`Note: ${warning}`);
  return 0;
}

function uninstall(installer: AutoStartInstaller): number {
  if (!isElevated('uninstall', installer)) return 1;
  installer.uninstall();
  console.log(
    'Removed the logon task and the firewall rule. Quit Almirah from the tray if it is still running.',
  );
  return 0;
}

async function main(): Promise<void> {
  const command = process.argv[2];
  if (command === 'uninstall') {
    // Needs no config, so a broken config.json can never block removal.
    process.exitCode = uninstall(new WindowsTaskSchedulerInstaller());
    return;
  }
  if (command !== undefined && command !== 'install') {
    console.error(`Unknown command "${command}". Use install, uninstall, or no command to run.`);
    process.exitCode = 1;
    return;
  }
  const config = loadConfig(configPath());
  if (command === 'install') {
    process.exitCode = install(config, new WindowsTaskSchedulerInstaller());
    return;
  }
  await run(config);
}

main().catch((err: unknown) => {
  logFallback('Almirah failed to start', err);
  process.exit(1);
});
