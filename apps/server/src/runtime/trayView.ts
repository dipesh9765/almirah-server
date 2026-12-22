import type { RemoteStatus } from '../net/remoteAccess.js';
import type { OcrProgress } from '../ocr/ocrWorker.js';
import type { ServerStateSnapshot } from './pauseController.js';

export type TrayTone = 'running' | 'paused' | 'busy' | 'error';

/** Everything the tray shows. Computed here so the tray implementation holds no logic. */
export interface TrayView {
  tone: TrayTone;
  label: string;
  /** Optional second line explaining what happens next. */
  detail: string | null;
  tooltip: string;
  canPause: boolean;
  canResume: boolean;
  /** False while starting or while the backup drive is missing: pairing and the folder make no sense then. */
  ready: boolean;
  /** "Use away from home Wi-Fi": checked while the user has it on, whether or not it is working yet. */
  remoteOn: boolean;
}

export type TrayAction =
  'pause30' | 'pause60' | 'pauseUntilResumed' | 'resume' | 'pair' | 'toggleRemote' | 'openFolder' | 'quit';

export type RuntimeStatus =
  | { kind: 'starting' }
  | { kind: 'driveMissing'; root: string }
  | { kind: 'serving'; snapshot: ServerStateSnapshot; text?: OcrProgress };

/** Windows cuts tray tooltips at 127 characters. */
const MAX_TOOLTIP = 127;

export function trayView(
  status: RuntimeStatus,
  address: string,
  formatTime: (d: Date) => string = (d) => d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
  remote: RemoteStatus = { state: 'off' },
): TrayView {
  // The state is always in words (label and tooltip), never only in the icon's colour.
  const view = (
    tone: TrayTone,
    label: string,
    detail: string | null,
    ready: boolean,
    canResume: boolean,
  ): TrayView => ({
    tone,
    label,
    detail,
    tooltip: `Almirah: ${label}\n${ready ? address : (detail ?? '')}`.slice(0, MAX_TOOLTIP),
    canPause: ready,
    canResume,
    ready,
    remoteOn: remote.state !== 'off',
  });
  if (status.kind === 'starting') return view('paused', 'Starting…', null, false, false);
  if (status.kind === 'driveMissing') {
    return view('error', 'Backup drive not found', `Waiting for ${status.root}`, false, false);
  }
  const { state, pausedUntil } = status.snapshot;
  switch (state) {
    case 'paused':
      // Pause items stay enabled: switching between pause lengths is allowed.
      return view(
        'paused',
        pausedUntil ? `Paused until ${formatTime(pausedUntil)}` : 'Paused until you resume',
        null,
        true,
        true,
      );
    case 'busy':
      return view('busy', 'Waiting: laptop is busy', 'Backups continue by themselves', true, false);
    case 'running':
      // A broken internet connection is the one thing the user can fix, so it outranks progress text.
      return view(
        'running',
        'Running',
        remote.state === 'problem' ? remote.problem : textLine(status.text),
        true,
        false,
      );
  }
}

/** "Reading text in files: 1,204 left", or what stops it. Nothing once everything is read. */
function textLine(text: OcrProgress | undefined): string | null {
  if (!text) return null;
  if (text.problem) return text.problem;
  return text.left > 0 ? `Reading text in files: ${text.left.toLocaleString('en-IN')} left` : null;
}
