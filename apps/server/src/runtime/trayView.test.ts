import { describe, expect, it } from 'vitest';
import { trayView } from './trayView.js';

const fmt = (d: Date) => `T${d.toISOString().slice(11, 16)}`;
const serving = (state: 'running' | 'paused' | 'busy', pausedUntil: Date | null = null) =>
  ({ kind: 'serving', snapshot: { state, pausedUntil } }) as const;

describe('trayView', () => {
  it('running', () => {
    expect(trayView(serving('running'), '10.0.0.5:47321', fmt)).toEqual({
      tone: 'running',
      label: 'Running',
      detail: null,
      tooltip: 'Almirah: Running\n10.0.0.5:47321',
      canPause: true,
      canResume: false,
      ready: true,
      remoteOn: false,
    });
  });
  it('busy: can pause, nothing to resume', () => {
    expect(trayView(serving('busy'), 'h', fmt)).toMatchObject({
      tone: 'busy',
      label: 'Waiting: laptop is busy',
      detail: 'Backups continue by themselves',
      canPause: true,
      canResume: false,
      ready: true,
      remoteOn: false,
    });
  });
  it('timed pause shows the injected formatter output', () => {
    const v = trayView(serving('paused', new Date('2024-06-15T14:30:00Z')), 'h', fmt);
    expect(v).toMatchObject({
      tone: 'paused',
      label: 'Paused until T14:30',
      tooltip: 'Almirah: Paused until T14:30\nh',
      canPause: true,
      canResume: true,
    });
  });
  it('indefinite pause has no time', () => {
    expect(trayView(serving('paused'), 'h', fmt).label).toBe('Paused until you resume');
  });
  it('starting: neutral tone, nothing enabled, and no claim that the drive is missing', () => {
    expect(trayView({ kind: 'starting' }, 'h', fmt)).toEqual({
      tone: 'paused',
      label: 'Starting…',
      detail: null,
      tooltip: 'Almirah: Starting…\n',
      canPause: false,
      canResume: false,
      ready: false,
      remoteOn: false,
    });
  });

  it('drive missing: error tone, nothing enabled, root in tooltip', () => {
    expect(trayView({ kind: 'driveMissing', root: 'E:\\Almirah' }, 'h', fmt)).toEqual({
      tone: 'error',
      label: 'Backup drive not found',
      detail: 'Waiting for E:\\Almirah',
      tooltip: 'Almirah: Backup drive not found\nWaiting for E:\\Almirah',
      canPause: false,
      canResume: false,
      ready: false,
      remoteOn: false,
    });
  });
  it('default formatter yields a non-empty time', () => {
    expect(trayView(serving('paused', new Date()), 'h').label).toMatch(/^Paused until \S+/);
  });
  it('keeps the tooltip within the Windows limit', () => {
    const root = `E:\\${'x'.repeat(300)}`;
    expect(trayView({ kind: 'driveMissing', root }, 'h').tooltip.length).toBeLessThanOrEqual(127);
  });
});

describe('trayView text progress', () => {
  const withText = (text: { left: number; problem: string | null }) =>
    trayView({ kind: 'serving', snapshot: { state: 'running', pausedUntil: null }, text }, 'h', fmt);
  it('shows how many photos are left', () => {
    expect(withText({ left: 1204, problem: null }).detail).toBe('Reading text in files: 1,204 left');
  });
  it('a problem wins over the count', () => {
    expect(withText({ left: 5, problem: 'Tesseract missing' }).detail).toBe('Tesseract missing');
  });
  it('nothing left shows nothing', () => {
    expect(withText({ left: 0, problem: null }).detail).toBeNull();
  });

  it('internet access: checked whenever on, and a problem outranks other detail while running', () => {
    expect(trayView(serving('running'), 'h', fmt, { state: 'starting' }).remoteOn).toBe(true);
    expect(trayView(serving('running'), 'h', fmt, { state: 'on', url: 'https://a.example' }).remoteOn).toBe(
      true,
    );
    expect(trayView(serving('running'), 'h', fmt, { state: 'off' }).remoteOn).toBe(false);
    const broken = trayView(serving('running'), 'h', fmt, { state: 'problem', problem: 'Needs cloudflared' });
    expect(broken).toMatchObject({ remoteOn: true, detail: 'Needs cloudflared', tone: 'running' });
  });
});
