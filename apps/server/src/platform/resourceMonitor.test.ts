import { describe, expect, it } from 'vitest';
import { NodeOsResourceMonitor } from './resourceMonitor.js';

type Times = { user: number; nice: number; sys: number; idle: number; irq: number };
const cpu = (t: Partial<Times>) => ({ times: { user: 0, nice: 0, sys: 0, idle: 0, irq: 0, ...t } });

function monitor(initial: Array<Partial<Times>>, free = 123, total = 1000) {
  let cpus = initial.map(cpu);
  let freeBytes = free;
  return {
    m: new NodeOsResourceMonitor(
      () => cpus,
      () => freeBytes,
      () => total,
    ),
    set: (next: Array<Partial<Times>>, f = freeBytes) => {
      cpus = next.map(cpu);
      freeBytes = f;
    },
  };
}

describe('NodeOsResourceMonitor', () => {
  it('first sample has cpu 0 and the share of RAM in use', () => {
    const { m } = monitor([{ user: 500, nice: 0, sys: 500, idle: 1000, irq: 0 }], 2048, 8192);
    expect(m.sample()).toEqual({ ramPercent: 75, cpuPercent: 0 });
  });
  it('RAM share stays within 0 to 100 even for odd readings', () => {
    expect(monitor([{ idle: 1 }], 0, 100).m.sample().ramPercent).toBe(100);
    expect(monitor([{ idle: 1 }], 150, 100).m.sample().ramPercent).toBe(0);
    expect(monitor([{ idle: 1 }], 5, 0).m.sample().ramPercent).toBe(0);
  });
  it('computes busy share from the delta between samples, summed over cores', () => {
    const { m, set } = monitor([{ idle: 100 }, { idle: 100 }]);
    m.sample();
    // per core: +30 user, +10 sys, +60 idle -> 40% busy overall
    set([
      { user: 30, sys: 10, idle: 160 },
      { user: 30, sys: 10, idle: 160 },
    ]);
    expect(m.sample().cpuPercent).toBeCloseTo(40);
  });
  it('counts nice and irq as busy', () => {
    const { m, set } = monitor([{ idle: 0 }]);
    m.sample();
    set([{ nice: 25, irq: 25, idle: 50 }]);
    expect(m.sample().cpuPercent).toBeCloseTo(50);
  });
  it('uses the previous sample, not the first', () => {
    const { m, set } = monitor([{ idle: 0 }]);
    m.sample();
    set([{ user: 100 }]);
    expect(m.sample().cpuPercent).toBeCloseTo(100);
    set([{ user: 100, idle: 100 }]);
    expect(m.sample().cpuPercent).toBeCloseTo(0);
  });
  it('zero elapsed ticks gives 0, not NaN', () => {
    const { m } = monitor([{ user: 5, idle: 5 }]);
    m.sample();
    expect(m.sample().cpuPercent).toBe(0);
  });
  it('clamps when counters go backwards or idle exceeds total', () => {
    const { m, set } = monitor([{ user: 100, idle: 100 }]);
    m.sample();
    set([{ user: 100, idle: 50 }]); // total delta -50: treated as no data
    expect(m.sample().cpuPercent).toBe(0);
    set([{ user: 0, idle: 500 }]); // total +450, idle +450 -> 0
    expect(m.sample().cpuPercent).toBe(0);
    set([{ user: -1000, idle: 500 }]); // total delta -1000... never negative or >100
    const v = m.sample().cpuPercent;
    expect(v).toBeGreaterThanOrEqual(0);
    expect(v).toBeLessThanOrEqual(100);
  });
  it('reads memory fresh each time', () => {
    const { m, set } = monitor([{ idle: 1 }], 10, 100);
    expect(m.sample().ramPercent).toBe(90);
    set([{ idle: 2 }], 20);
    expect(m.sample().ramPercent).toBe(80);
  });
});
