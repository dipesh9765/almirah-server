import { describe, expect, it } from 'vitest';
import {
  FIREWALL_RULE,
  TASK_NAME,
  WindowsTaskSchedulerInstaller,
  installScript,
  uninstallScript,
  type InstallOptions,
} from './autoStart.js';

const OPTS: InstallOptions = {
  nodePath: 'C:\\Program Files\\nodejs\\node.exe',
  mainScript: 'D:\\app\\dist\\main.js',
  workingDir: 'D:\\app',
  port: 47321,
};

describe('installScript', () => {
  const script = installScript(OPTS);
  it('registers the task with the Task Scheduler settings from the design', () => {
    expect(script).toContain('-AtLogOn');
    for (const flag of [
      '-ExecutionTimeLimit ([TimeSpan]::Zero)',
      '-AllowStartIfOnBatteries',
      '-DontStopIfGoingOnBatteries',
      '-MultipleInstances IgnoreNew',
      '-RestartCount 3',
      '-RestartInterval (New-TimeSpan -Minutes 1)',
    ])
      expect(script).toContain(flag);
    expect(script).toContain('-RunLevel Limited');
    expect(script).toContain(`Register-ScheduledTask -TaskName '${TASK_NAME}'`);
    expect(script).toContain('-Force');
  });
  it('runs as the logged-in user the caller names, not whoever approved the prompt', () => {
    const named = installScript({ ...OPTS, user: 'VISION\\Vision' });
    expect(named).toContain(`$user = 'VISION\\Vision'`);
    expect(named).not.toContain('WindowsIdentity]::GetCurrent().Name');
    expect(named).toContain('-LogonType Interactive');
    expect(script).toContain('WindowsIdentity]::GetCurrent().Name');
  });
  it('quotes the user so it cannot break out of the literal', () => {
    expect(installScript({ ...OPTS, user: "x'; Remove-Item C:\\ #" })).toContain(
      `$user = 'x''; Remove-Item C:\\ #'`,
    );
  });
  it('stops a copy that is already running before registering, so the start below is not a no-op', () => {
    expect(script.indexOf('Stop-ScheduledTask')).toBeGreaterThan(-1);
    expect(script.indexOf('Stop-ScheduledTask')).toBeLessThan(script.indexOf('Register-ScheduledTask'));
  });
  it('runs node via conhost --headless', () => {
    expect(script).toContain(`-Execute 'conhost.exe'`);
    expect(script).toContain(
      `-Argument '--headless "C:\\Program Files\\nodejs\\node.exe" "D:\\app\\dist\\main.js"'`,
    );
    expect(script).toContain(`-WorkingDirectory 'D:\\app'`);
  });
  it('escapes single quotes in paths so nothing can break out of the literal', () => {
    const s = installScript({ ...OPTS, workingDir: "D:\\O'Brien", mainScript: "x'; Remove-Item C:\\ #" });
    expect(s).toContain(`-WorkingDirectory 'D:\\O''Brien'`);
    expect(s).toContain(`"x''; Remove-Item C:\\ #"`);
    expect(s).not.toMatch(/[^']'; Remove-Item/);
  });
  it('allows unicode paths', () => {
    expect(installScript({ ...OPTS, workingDir: 'D:\\ऐप' })).toContain(`'D:\\ऐप'`);
  });
  it('adds a Private-only inbound firewall rule for the port and removes both old rules first', () => {
    expect(script).toContain(
      `New-NetFirewallRule -DisplayName '${FIREWALL_RULE}' -Direction Inbound -Protocol TCP -LocalPort 47321 -Profile Private -RemoteAddress LocalSubnet -Action Allow`,
    );
    expect(script).not.toMatch(/Profile (Any|Public|Domain)/);
    const newRule = script.indexOf('New-NetFirewallRule');
    for (const name of ['Almirah', 'Almirah TCP 47322 (Private)']) {
      const at = script.indexOf(`Remove-NetFirewallRule -DisplayName '${name}'`);
      expect(at).toBeGreaterThan(-1);
      expect(at).toBeLessThan(newRule);
    }
  });
  it.each([0, -1, 65536, 1.5, NaN, Infinity])('throws on bad port %s', (port) => {
    expect(() => installScript({ ...OPTS, port })).toThrow(/Bad port/);
  });
  it('accepts port 1 and 65535', () => {
    expect(() => installScript({ ...OPTS, port: 1 })).not.toThrow();
    expect(() => installScript({ ...OPTS, port: 65535 })).not.toThrow();
  });
});

describe('uninstallScript', () => {
  it('removes the task and both firewall rules, ignoring absence', () => {
    const s = uninstallScript();
    expect(s).toContain(`Unregister-ScheduledTask -TaskName '${TASK_NAME}'`);
    expect(s).toContain("Remove-NetFirewallRule -DisplayName 'Almirah' ");
    expect(s).toContain("'Almirah TCP 47322 (Private)'");
    expect(s.match(/SilentlyContinue/g)).toHaveLength(3);
  });
});

describe('WindowsTaskSchedulerInstaller', () => {
  function fake(profileOutput: string) {
    const scripts: string[] = [];
    const run = (script: string) => {
      scripts.push(script);
      return script.startsWith('Get-NetConnectionProfile') ? profileOutput : '';
    };
    return { scripts, installer: new WindowsTaskSchedulerInstaller(run) };
  }
  it('install runs the install script then returns only the sleep tip when no network is Public', () => {
    const { scripts, installer } = fake('');
    const warnings = installer.install(OPTS);
    expect(scripts[0]).toBe(installScript(OPTS));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/never sleep/);
  });
  it('install warns once per Public network (CRLF, blanks, unicode names)', () => {
    const { installer } = fake('Home Wi-Fi\r\n\r\n  Café घर \r\n');
    const warnings = installer.install(OPTS);
    expect(warnings).toHaveLength(3);
    expect(warnings[0]).toContain('"Home Wi-Fi"');
    expect(warnings[1]).toContain('"Café घर"');
    expect(warnings[0]).toMatch(/Public/);
  });
  it('install propagates a runner failure (no silent half-install)', () => {
    const installer = new WindowsTaskSchedulerInstaller(() => {
      throw new Error('access denied');
    });
    expect(() => installer.install(OPTS)).toThrow('access denied');
  });
  it('uninstall runs the uninstall script', () => {
    const { scripts, installer } = fake('');
    installer.uninstall();
    expect(scripts).toEqual([uninstallScript()]);
  });
  it('isElevated parses True/False with surrounding whitespace', () => {
    expect(fake('').installer.isElevated()).toBe(false);
    expect(new WindowsTaskSchedulerInstaller(() => 'True\r\n').isElevated()).toBe(true);
    expect(new WindowsTaskSchedulerInstaller(() => 'False\r\n').isElevated()).toBe(false);
    expect(new WindowsTaskSchedulerInstaller(() => 'garbage').isElevated()).toBe(false);
  });
});
