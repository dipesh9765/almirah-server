import { describe, expect, it } from 'vitest';
import {
  INITIAL_AUTO_PAUSE,
  nextAutoPause,
  type AutoPauseState,
  type ResourceSample,
} from './autoPausePolicy.js';

const T = {
  enterRamPercent: 90,
  enterCpuPercent: 80,
  enterSamples: 3,
  exitRamPercent: 85,
  exitCpuPercent: 50,
  exitSamples: 6,
};
const CALM: ResourceSample = { ramPercent: 40, cpuPercent: 10 };
const LOW_RAM: ResourceSample = { ramPercent: 95, cpuPercent: 10 };
const HIGH_CPU: ResourceSample = { ramPercent: 40, cpuPercent: 95 };

const feed = (start: AutoPauseState, ...samples: ResourceSample[]) =>
  samples.reduce((s, x) => nextAutoPause(s, x, T), start);
const rep = (s: ResourceSample, n: number) => Array<ResourceSample>(n).fill(s);

describe('nextAutoPause', () => {
  it('stays calm on calm samples', () => {
    expect(feed(INITIAL_AUTO_PAUSE, ...rep(CALM, 20))).toEqual(INITIAL_AUTO_PAUSE);
  });
  it('enters busy on exactly the 3rd overloaded sample, not the 2nd', () => {
    expect(feed(INITIAL_AUTO_PAUSE, ...rep(LOW_RAM, 2)).busy).toBe(false);
    expect(feed(INITIAL_AUTO_PAUSE, ...rep(LOW_RAM, 3))).toEqual({ busy: true, streak: 0 });
  });
  it('a calm sample resets the entering streak', () => {
    expect(feed(INITIAL_AUTO_PAUSE, LOW_RAM, LOW_RAM, CALM, LOW_RAM, LOW_RAM).busy).toBe(false);
    expect(feed(INITIAL_AUTO_PAUSE, LOW_RAM, LOW_RAM, CALM, ...rep(LOW_RAM, 3)).busy).toBe(true);
  });
  it('enters on RAM alone or CPU alone', () => {
    expect(feed(INITIAL_AUTO_PAUSE, ...rep(LOW_RAM, 3)).busy).toBe(true);
    expect(feed(INITIAL_AUTO_PAUSE, ...rep(HIGH_CPU, 3)).busy).toBe(true);
  });
  it('alternating RAM and CPU overload still counts as one streak', () => {
    expect(feed(INITIAL_AUTO_PAUSE, LOW_RAM, HIGH_CPU, LOW_RAM).busy).toBe(true);
  });
  it('values exactly at the enter thresholds are not overloaded', () => {
    const edge = { ramPercent: T.enterRamPercent, cpuPercent: T.enterCpuPercent };
    expect(feed(INITIAL_AUTO_PAUSE, ...rep(edge, 10))).toEqual(INITIAL_AUTO_PAUSE);
    expect(feed(INITIAL_AUTO_PAUSE, ...rep({ ...edge, ramPercent: edge.ramPercent + 0.01 }, 3)).busy).toBe(
      true,
    );
    expect(feed(INITIAL_AUTO_PAUSE, ...rep({ ...edge, cpuPercent: 80.01 }, 3)).busy).toBe(true);
  });

  const busy: AutoPauseState = { busy: true, streak: 0 };
  it('exits only after exactly 6 calm samples', () => {
    expect(feed(busy, ...rep(CALM, 5))).toEqual({ busy: true, streak: 5 });
    expect(feed(busy, ...rep(CALM, 6))).toEqual({ busy: false, streak: 0 });
  });
  it('a non-calm sample while busy resets the exit streak', () => {
    expect(feed(busy, ...rep(CALM, 5), HIGH_CPU, ...rep(CALM, 5)).busy).toBe(true);
    expect(feed(busy, ...rep(CALM, 5), HIGH_CPU, ...rep(CALM, 6)).busy).toBe(false);
  });
  it('exit needs RAM and CPU both calm', () => {
    expect(feed(busy, ...rep(LOW_RAM, 20)).busy).toBe(true);
    expect(feed(busy, ...rep(HIGH_CPU, 20)).busy).toBe(true);
  });
  it('hysteresis: RAM use between the exit and enter levels is not calm while busy', () => {
    const between = { ramPercent: 87, cpuPercent: 10 };
    expect(feed(busy, ...rep(between, 20)).busy).toBe(true);
    expect(feed(INITIAL_AUTO_PAUSE, ...rep(between, 20)).busy).toBe(false);
  });
  it('values exactly at the exit thresholds are not calm', () => {
    const edge = { ramPercent: T.exitRamPercent, cpuPercent: 10 };
    expect(feed(busy, ...rep(edge, 20)).busy).toBe(true);
    const cpuEdge = { ramPercent: 40, cpuPercent: T.exitCpuPercent };
    expect(feed(busy, ...rep(cpuEdge, 20)).busy).toBe(true);
    expect(feed(busy, ...rep({ ramPercent: T.exitRamPercent - 0.01, cpuPercent: 49.9 }, 6)).busy).toBe(false);
  });
  it('does not mutate its input state', () => {
    const s = { busy: false, streak: 1 };
    nextAutoPause(s, LOW_RAM, T);
    expect(s).toEqual({ busy: false, streak: 1 });
  });
});
