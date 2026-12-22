import systray2, { type Action, type MenuItem } from 'systray2';
import type { TrayAction, TrayView } from '../runtime/trayView.js';
import { trayIcon } from './trayIcon.js';

export interface TrayController {
  /** `onExit` fires if the tray goes away on its own (helper process killed or crashed). */
  start(view: TrayView, onAction: (action: TrayAction) => void, onExit: () => void): Promise<void>;
  show(view: TrayView): void;
  close(): Promise<void>;
}

// systray2 is CommonJS with `exports.default`; an ESM default import gets module.exports.
const SysTray = systray2.default;

type Entry = { action: TrayAction | null; item: MenuItem };

/** systray2 (a small native helper process) — the Windows tray. */
export class Systray2Tray implements TrayController {
  private tray: InstanceType<typeof SysTray> | undefined;
  private last = '';
  private shown: MenuItem[] = [];

  async start(view: TrayView, onAction: (action: TrayAction) => void, onExit: () => void): Promise<void> {
    const entries = this.entries(view);
    const tray = new SysTray({ menu: this.menu(view, entries), copyDir: false });
    this.tray = tray;
    await tray.onClick(({ seq_id }) => {
      const action = entries[seq_id]?.action;
      if (action) onAction(action);
    });
    // systray2 spawns its helper asynchronously: `process` exists only once ready() resolves.
    await tray.ready();
    // Without these, writing to a dead helper's stdin is an unhandled 'error' that kills the server.
    tray.process.stdin?.on('error', () => undefined);
    tray.onExit(() => {
      if (this.tray !== tray) return; // our own close()
      this.tray = undefined;
      onExit();
    });
    this.last = JSON.stringify(view);
    this.shown = entries.map((e) => e.item);
  }

  show(view: TrayView): void {
    const key = JSON.stringify(view);
    if (!this.tray || key === this.last) return;
    this.last = key;
    const entries = this.entries(view);
    const items = entries.map((e) => e.item);
    const changed = new Set(changedItems(this.shown, items));
    // The helper's update-menu only changes icon and tooltip; each item needs its own update-item.
    const actions: Action[] = [
      { type: 'update-menu', menu: this.menu(view, entries) },
      ...items.flatMap((item, seq_id): Action[] =>
        changed.has(seq_id) ? [{ type: 'update-item', item, seq_id }] : [],
      ),
    ];
    this.shown = items;
    const tray = this.tray;
    actions
      .reduce((done, action) => done.then(() => tray.sendAction(action)), Promise.resolve(tray))
      .catch(() => {
        this.last = ''; // retry on the next refresh
        this.shown = [];
      });
  }

  async close(): Promise<void> {
    const tray = this.tray;
    this.tray = undefined;
    // kill() waits for the helper's exit event, which never comes if it already died.
    if (tray && tray.process.exitCode === null) await tray.kill(false);
  }

  /** Fixed order: click events identify items by index. */
  private entries(view: TrayView): Entry[] {
    const item = (title: string, enabled = true): MenuItem => ({ title, tooltip: '', enabled });
    return [
      { action: null, item: item(view.label, false) },
      { action: null, item: { ...item(view.detail ?? '', false), hidden: view.detail === null } },
      { action: null, item: SysTray.separator },
      { action: 'pause30', item: item('Pause 30 minutes', view.canPause) },
      { action: 'pause60', item: item('Pause 1 hour', view.canPause) },
      { action: 'pauseUntilResumed', item: item('Pause until I resume', view.canPause) },
      { action: 'resume', item: item('Resume now', view.canResume) },
      { action: null, item: SysTray.separator },
      { action: 'pair', item: item('Pair a phone…', view.ready) },
      {
        action: 'toggleRemote',
        item: { ...item('Let my phone connect from anywhere', view.ready), checked: view.remoteOn },
      },
      { action: 'openFolder', item: item('Open backup folder', view.ready) },
      { action: null, item: SysTray.separator },
      { action: 'quit', item: item('Quit Almirah (stops backups)') },
    ];
  }

  private menu(view: TrayView, entries: Entry[]) {
    return {
      icon: trayIcon(view.tone),
      title: '',
      tooltip: view.tooltip,
      items: entries.map((e) => e.item),
    };
  }
}

/** Indexes whose item differs from what the tray shows. An empty `shown` (unknown) means all of them. */
export function changedItems(shown: readonly MenuItem[], next: readonly MenuItem[]): number[] {
  const key = ({ title, tooltip, enabled, hidden, checked }: MenuItem) =>
    JSON.stringify([title, tooltip, enabled, hidden, checked]);
  return next.flatMap((item, i) => {
    const old = shown[i];
    return old && key(old) === key(item) ? [] : [i];
  });
}
