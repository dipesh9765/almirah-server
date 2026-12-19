import { spawn } from 'node:child_process';

/** Opens a folder or URL with the desktop's default handler. */
export interface DesktopShell {
  open(target: string): void;
}

export class WindowsShell implements DesktopShell {
  open(target: string): void {
    // explorer.exe opens folders in Explorer and URLs in the default browser; argv, no shell parsing.
    spawn('explorer.exe', [target], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  }
}
