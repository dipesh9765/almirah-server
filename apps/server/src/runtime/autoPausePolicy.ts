export interface AutoPauseThresholds {
  /** Busy after `enterSamples` in a row with free RAM below this **or** CPU above `enterCpuPercent`. */
  enterFreeBytes: number;
  enterCpuPercent: number;
  enterSamples: number;
  /** Not busy after `exitSamples` in a row with free RAM above this **and** CPU below `exitCpuPercent`. */
  exitFreeBytes: number;
  exitCpuPercent: number;
  exitSamples: number;
}

export interface ResourceSample {
  freeBytes: number;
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
    ? s.freeBytes > t.exitFreeBytes && s.cpuPercent < t.exitCpuPercent
    : s.freeBytes < t.enterFreeBytes || s.cpuPercent > t.enterCpuPercent;
  if (!towardsFlip) return { busy: state.busy, streak: 0 };
  const streak = state.streak + 1;
  return streak >= (state.busy ? t.exitSamples : t.enterSamples)
    ? { busy: !state.busy, streak: 0 }
    : { busy: state.busy, streak };
}
