export interface AutoPauseThresholds {
  /** Busy after `enterSamples` in a row with more than this share of RAM in use **or** CPU above `enterCpuPercent`. */
  enterRamPercent: number;
  enterCpuPercent: number;
  enterSamples: number;
  /** Not busy after `exitSamples` in a row with less than this share of RAM in use **and** CPU below `exitCpuPercent`. */
  exitRamPercent: number;
  exitCpuPercent: number;
  exitSamples: number;
}

export interface ResourceSample {
  /** Share of the laptop's RAM in use, 0 to 100. */
  ramPercent: number;
  cpuPercent: number;
}

export interface AutoPauseState {
  busy: boolean;
  /** Consecutive samples pointing towards flipping `busy`. */
  streak: number;
}

export const INITIAL_AUTO_PAUSE: AutoPauseState = { busy: false, streak: 0 };

/** Pure hysteresis: a short spike never pauses, and a brief lull never resumes. */
export function nextAutoPause(
  state: AutoPauseState,
  s: ResourceSample,
  t: AutoPauseThresholds,
): AutoPauseState {
  const towardsFlip = state.busy
    ? s.ramPercent < t.exitRamPercent && s.cpuPercent < t.exitCpuPercent
    : s.ramPercent > t.enterRamPercent || s.cpuPercent > t.enterCpuPercent;
  if (!towardsFlip) return { busy: state.busy, streak: 0 };
  const streak = state.streak + 1;
  return streak >= (state.busy ? t.exitSamples : t.enterSamples)
    ? { busy: !state.busy, streak: 0 }
    : { busy: state.busy, streak };
}
