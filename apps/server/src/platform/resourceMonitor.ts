import { cpus, freemem } from 'node:os';
import type { ResourceSample } from '../runtime/autoPausePolicy.js';

export interface ResourceMonitor {
  /** Free RAM now, and CPU use since the previous call (0 on the first call). */
  sample(): ResourceSample;
}

interface CpuTimes {
  idle: number;
  total: number;
}

export class NodeOsResourceMonitor implements ResourceMonitor {
  private previous: CpuTimes | undefined;

  constructor(
    private readonly readCpus: () => Pick<ReturnType<typeof cpus>[number], 'times'>[] = cpus,
    private readonly readFree: () => number = freemem,
  ) {}

  sample(): ResourceSample {
    const current = this.readCpus().reduce<CpuTimes>(
      (acc, { times }) => ({
        idle: acc.idle + times.idle,
        total: acc.total + times.user + times.nice + times.sys + times.idle + times.irq,
      }),
      { idle: 0, total: 0 },
    );
    const total = this.previous ? current.total - this.previous.total : 0;
    const idle = this.previous ? current.idle - this.previous.idle : 0;
    this.previous = current;
    const cpuPercent = total > 0 ? Math.min(100, Math.max(0, (1 - idle / total) * 100)) : 0;
    return { freeBytes: this.readFree(), cpuPercent };
  }
}
