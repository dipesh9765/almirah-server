import { describe, expect, it } from 'vitest';
import { SettingsRepo } from '../db/settingsRepo.js';
import { openTempDb, T0 } from '../testing/harness.js';
import { PauseController } from './pauseController.js';

const MIN = 60_000;

function setup() {
  const { db, file } = openTempDb();
  const settings = new SettingsRepo(db);
  const clock = { ms: T0 };
  const now = () => new Date(clock.ms);
  return { db, file, settings, clock, now, pc: new PauseController(settings, now) };
}

describe('PauseController', () => {
  it('starts running', () => {
    expect(setup().pc.snapshot()).toEqual({ state: 'running', pausedUntil: null });
  });
  it('timed pause reports until, and ends exactly at until', () => {
    const { pc, clock } = setup();
    pc.pauseFor(30 * MIN);
    expect(pc.snapshot()).toEqual({ state: 'paused', pausedUntil: new Date(T0 + 30 * MIN) });
    clock.ms = T0 + 30 * MIN - 1;
    expect(pc.snapshot().state).toBe('paused');
    clock.ms = T0 + 30 * MIN;
    expect(pc.snapshot()).toEqual({ state: 'running', pausedUntil: null });
  });
  it('clock jumping far past until (laptop asleep) resumes and clears the stored pause', () => {
    const { pc, clock, settings } = setup();
    pc.pauseFor(MIN);
    clock.ms = T0 + 10 * 24 * 60 * MIN;
    expect(pc.snapshot().state).toBe('running');
    expect(settings.get('pause')).toBeUndefined();
  });
  it('indefinite pause never expires', () => {
    const { pc, clock } = setup();
    pc.pauseUntilResumed();
    clock.ms = T0 + 365 * 24 * 60 * MIN;
    expect(pc.snapshot()).toEqual({ state: 'paused', pausedUntil: null });
  });
  it('resume clears any pause, and is harmless when not paused', () => {
    const { pc } = setup();
    pc.resume();
    pc.pauseUntilResumed();
    pc.resume();
    expect(pc.snapshot().state).toBe('running');
  });
  it('a new pause replaces the previous one', () => {
    const { pc } = setup();
    pc.pauseUntilResumed();
    pc.pauseFor(5 * MIN);
    expect(pc.snapshot().pausedUntil).toEqual(new Date(T0 + 5 * MIN));
  });
  it('busy shows only when there is no manual pause; paused beats busy', () => {
    const { pc } = setup();
    pc.setBusy(true);
    expect(pc.snapshot()).toEqual({ state: 'busy', pausedUntil: null });
    pc.pauseUntilResumed();
    expect(pc.snapshot().state).toBe('paused');
    pc.resume();
    expect(pc.snapshot().state).toBe('busy');
    pc.setBusy(false);
    expect(pc.snapshot().state).toBe('running');
  });
  it('busy is revealed when a timed pause expires', () => {
    const { pc, clock } = setup();
    pc.setBusy(true);
    pc.pauseFor(MIN);
    clock.ms += MIN;
    expect(pc.snapshot().state).toBe('busy');
  });
  it('pause survives a restart (new controller, same DB); busy does not', () => {
    const { pc, file, db, clock, now } = setup();
    pc.pauseFor(30 * MIN);
    pc.setBusy(true);
    db.close();
    const pc2 = new PauseController(new SettingsRepo(openTempDb(file).db), now);
    expect(pc2.snapshot()).toEqual({ state: 'paused', pausedUntil: new Date(T0 + 30 * MIN) });
    clock.ms += 31 * MIN;
    expect(pc2.snapshot().state).toBe('running');
  });
  it.each(['not json', '{"until":5}', '{}', '[]', 'null', '{"until":"yesterday"}', '{"until":"2024-06-15"}'])(
    'corrupt stored value %s means running, and is cleared',
    (raw) => {
      const { pc, settings } = setup();
      settings.set('pause', raw);
      expect(pc.snapshot()).toEqual({ state: 'running', pausedUntil: null });
      expect(settings.get('pause')).toBeUndefined();
    },
  );
});
