import { execFileSync } from 'node:child_process';

export interface InstallOptions {
  nodePath: string;
  mainScript: string;
  workingDir: string;
  port: number;
  /** DOMAIN\name the task runs as. Default: whoever runs install, which is wrong when an administrator
   * approves the prompt for someone else: the task would run in that account's (or no) desktop session. */
  user?: string;
}

export interface AutoStartInstaller {
  isElevated(): boolean;
  /** Idempotent. Returns warnings for the user (nothing is changed because of them). */
  install(options: InstallOptions): string[];
  /** Idempotent. */
  uninstall(): void;
}

export const TASK_NAME = 'Almirah';
export const FIREWALL_RULE = 'Almirah';
/** Left behind by the Phase 0 spike; replaced by FIREWALL_RULE. */
const SPIKE_FIREWALL_RULE = 'Almirah TCP 47322 (Private)';

export type PowerShellRunner = (script: string) => string;

/** Task Scheduler (start at logon, also on battery) plus a Private-only firewall rule. */
export class WindowsTaskSchedulerInstaller implements AutoStartInstaller {
  constructor(private readonly run: PowerShellRunner = runPowerShell) {}

  isElevated(): boolean {
    return (
      this.run(
        '([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent())' +
          '.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)',
      ).trim() === 'True'
    );
  }

  install(options: InstallOptions): string[] {
    this.run(installScript(options));
    let publicNetworks: string[];
    try {
      publicNetworks = this.run(
        "Get-NetConnectionProfile | Where-Object NetworkCategory -eq 'Public' | ForEach-Object Name",
      )
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
    } catch {
      publicNetworks = []; // e.g. no network at all; the install itself already succeeded
    }
    const warnings = publicNetworks.map(
      (name) =>
        `Network "${name}" is set to Public, so the phone can't reach this laptop on it. ` +
        'If it is your home Wi-Fi, set it to Private in Settings > Network & internet.',
    );
    warnings.push('For the first big backup, set the laptop to never sleep while plugged in.');
    return warnings;
  }

  uninstall(): void {
    this.run(uninstallScript());
  }
}

export function installScript({ nodePath, mainScript, workingDir, port, user }: InstallOptions): string {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`Bad port ${port}`);
  // conhost --headless runs node with no console window at all.
  const argument = `--headless "${nodePath}" "${mainScript}"`;
  return [
    "$ErrorActionPreference = 'Stop'",
    user === undefined
      ? '$user = [Security.Principal.WindowsIdentity]::GetCurrent().Name'
      : `$user = ${ps(user)}`,
    // A copy already running (from an earlier install) would make the Start below a no-op.
    `Stop-ScheduledTask -TaskName ${ps(TASK_NAME)} -ErrorAction SilentlyContinue`,
    `$action = New-ScheduledTaskAction -Execute 'conhost.exe' -Argument ${ps(argument)} -WorkingDirectory ${ps(workingDir)}`,
    '$trigger = New-ScheduledTaskTrigger -AtLogOn -User $user',
    // No 72-hour limit, runs and keeps running on battery, one instance, restarts after a crash.
    '$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries ' +
      '-DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)',
    '$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited',
    `Register-ScheduledTask -TaskName ${ps(TASK_NAME)} -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null`,
    ...removeFirewallRules(),
    `New-NetFirewallRule -DisplayName ${ps(FIREWALL_RULE)} -Direction Inbound -Protocol TCP -LocalPort ${port} -Profile Private -RemoteAddress LocalSubnet -Action Allow | Out-Null`,
    // Start now rather than at the next logon. IgnoreNew makes this a no-op if it is already running.
    `Start-ScheduledTask -TaskName ${ps(TASK_NAME)}`,
  ].join('\n');
}

export function uninstallScript(): string {
  return [
    `Unregister-ScheduledTask -TaskName ${ps(TASK_NAME)} -Confirm:$false -ErrorAction SilentlyContinue`,
    ...removeFirewallRules(),
  ].join('\n');
}

function removeFirewallRules(): string[] {
  return [FIREWALL_RULE, SPIKE_FIREWALL_RULE].map(
    (rule) => `Remove-NetFirewallRule -DisplayName ${ps(rule)} -ErrorAction SilentlyContinue`,
  );
}

/** A PowerShell single-quoted literal: nothing inside is expanded. */
function ps(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function runPowerShell(script: string): string {
  return execFileSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
    {
      encoding: 'utf8',
      windowsHide: true,
    },
  );
}
