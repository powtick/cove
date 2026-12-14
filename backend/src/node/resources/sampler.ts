// Periodic device resource sampler: reports CPU per-core + load, memory, disk, uptime.
// Dynamically switches between normal interval (60s) and live subscription interval (5s) on `resources_rate`.
import type { Clock, Scheduler, TimerHandle } from "../../platform/clock.js";
import type { CpuCoreTicks, RawSystemSnapshot, SystemStatsReader } from "../../platform/system.js";
import { RESOURCES_INTERVAL_S } from "../../shared/constants.js";
import { runDetached } from "../../shared/detached.js";
import { errorCodeForLog, type Logger, noopLogger } from "../../shared/log.js";
import { type Resources, ResourcesSchema } from "../../shared/schemas/device.js";

export interface ResourceSamplerOptions {
  readonly reader: SystemStatsReader;
  readonly clock: Clock;
  readonly scheduler: Scheduler;
  readonly onSample: (sample: Resources) => void;
  readonly initialIntervalSeconds?: number;
  readonly log?: Logger;
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(Math.max(0, Math.min(100, value)) * 10) / 10;
}

function computePerCorePercent(prev: readonly CpuCoreTicks[] | undefined, next: readonly CpuCoreTicks[]): number[] {
  return next.map((core, index) => {
    const prior = prev?.[index];
    const deltaTotal = prior ? core.total - prior.total : core.total;
    const deltaBusy = prior ? core.busy - prior.busy : core.busy;
    if (deltaTotal <= 0) return 0;
    return clampPercent((deltaBusy / deltaTotal) * 100);
  });
}

export class ResourceSampler {
  readonly #reader: SystemStatsReader;
  readonly #clock: Clock;
  readonly #scheduler: Scheduler;
  readonly #onSample: (sample: Resources) => void;
  readonly #log: Logger;

  #intervalSeconds: number;
  #timer: TimerHandle | undefined;
  #running = false;
  #inFlight = false;
  #lastCores: readonly CpuCoreTicks[] | undefined;

  constructor(options: ResourceSamplerOptions) {
    this.#reader = options.reader;
    this.#clock = options.clock;
    this.#scheduler = options.scheduler;
    this.#onSample = options.onSample;
    this.#intervalSeconds = Math.max(1, options.initialIntervalSeconds ?? RESOURCES_INTERVAL_S);
    this.#log = options.log ?? noopLogger;
  }

  get intervalSeconds(): number {
    return this.#intervalSeconds;
  }

  get running(): boolean {
    return this.#running;
  }

  start(immediate = true): void {
    if (this.#running) return;
    this.#running = true;
    if (immediate) {
      runDetached("resources_sample", this.sampleNow());
    }
    this.#schedule();
  }

  stop(): void {
    this.#running = false;
    this.#timer?.cancel();
    this.#timer = undefined;
  }

  /** Changes sampling interval (e.g. 60s → 5s when a live subscriber starts, back to 60s when unsubscribed). */
  setIntervalSeconds(seconds: number): void {
    const next = Math.max(1, Math.floor(seconds));
    if (next === this.#intervalSeconds) return;
    this.#intervalSeconds = next;
    if (this.#running) {
      this.#timer?.cancel();
      this.#schedule();
    }
  }

  async sampleNow(): Promise<Resources | undefined> {
    if (this.#inFlight) return undefined;
    this.#inFlight = true;
    try {
      const snap: RawSystemSnapshot = await this.#reader.read();
      const perCore = computePerCorePercent(this.#lastCores, snap.cpuCores);
      this.#lastCores = snap.cpuCores;
      const sample = ResourcesSchema.parse({
        cpu: {
          per_core: perCore,
          load: [Math.max(0, snap.load[0]), Math.max(0, snap.load[1]), Math.max(0, snap.load[2])],
        },
        memory: {
          used_bytes: Math.max(0, Math.floor(snap.memoryUsedBytes)),
          total_bytes: Math.max(0, Math.floor(snap.memoryTotalBytes)),
        },
        disk: {
          used_bytes: Math.max(0, Math.floor(snap.disk.usedBytes)),
          total_bytes: Math.max(0, Math.floor(snap.disk.totalBytes)),
          free_bytes: Math.max(0, Math.floor(snap.disk.freeBytes)),
        },
        uptime_s: Math.max(0, Math.floor(snap.uptimeSeconds)),
        sampled_at: new Date(this.#clock.now()).toISOString(),
      });
      this.#onSample(sample);
      return sample;
    } catch (error) {
      this.#log.warn("resources_sample_failed", { code: errorCodeForLog(error, "sample_failed") });
      return undefined;
    } finally {
      this.#inFlight = false;
    }
  }

  #schedule(): void {
    this.#timer = this.#scheduler.scheduleEvery(() => {
      runDetached("resources_sample", this.sampleNow());
    }, this.#intervalSeconds * 1000);
  }
}
