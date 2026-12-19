import type { ServerState } from '@almirah/shared';
import { z } from 'zod';
import type { SettingsRepo } from '../db/settingsRepo.js';

export interface ServerStateSnapshot {
  state: ServerState;
  /** Set only for a timed manual pause. */
  pausedUntil: Date | null;
}

const PAUSE_KEY = 'pause';
const StoredPause = z.object({ until: z.iso.datetime().nullable() });

/**
 * Two independent inputs: a manual pause (persisted, so it survives restarts) and an in-memory "busy" flag
 * from auto-pause. The state is derived on every read and never cached, so a pause can't outlive its time
 * even if the laptop slept through the moment it ended.
 */
export class PauseController {
  private busy = false;

  constructor(
    private readonly settings: SettingsRepo,
    private readonly now: () => Date,
  ) {}

  snapshot(): ServerStateSnapshot {
    const manual = this.manualPause();
    if (manual) return { state: 'paused', pausedUntil: manual.until };
    return { state: this.busy ? 'busy' : 'running', pausedUntil: null };
  }

  pauseFor(ms: number): void {
    this.save(new Date(this.now().getTime() + ms));
  }

  pauseUntilResumed(): void {
    this.save(null);
  }

  resume(): void {
    this.settings.delete(PAUSE_KEY);
  }

  setBusy(busy: boolean): void {
    this.busy = busy;
  }

  /** The active manual pause, clearing an expired one. A corrupt stored value counts as no pause. */
  private manualPause(): { until: Date | null } | null {
    const raw = this.settings.get(PAUSE_KEY);
    if (raw === undefined) return null;
    const parsed = StoredPause.safeParse(safeJson(raw));
    const until = parsed.success && parsed.data.until !== null ? new Date(parsed.data.until) : null;
    if (!parsed.success || (until && until <= this.now())) {
      this.resume();
      return null;
    }
    return { until };
  }

  private save(until: Date | null): void {
    this.settings.set(PAUSE_KEY, JSON.stringify({ until: until?.toISOString() ?? null }));
  }
}

function safeJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}
