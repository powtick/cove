// OS resource sampling and device fact discovery isolated in `platform/`.
import { arch, cpus, freemem, hostname, loadavg, platform, release, totalmem, uptime } from "node:os";

import { releasePlatform } from "../shared/release.js";
import type { NodeFactsSchema } from "../shared/schemas/node.js";
import { statVolume, type VolumeStats } from "./fs.js";
import { readHardwareId } from "./hardware-id.js";

export type NodeFacts = ReturnType<typeof NodeFactsSchema.parse>;

export interface CpuCoreTicks {
  readonly busy: number;
  readonly total: number;
}

export interface RawSystemSnapshot {
  readonly cpuCores: readonly CpuCoreTicks[];
  readonly load: readonly [number, number, number];
  readonly memoryUsedBytes: number;
  readonly memoryTotalBytes: number;
  readonly disk: VolumeStats;
  readonly uptimeSeconds: number;
}

export interface SystemStatsReader {
  read(): Promise<RawSystemSnapshot>;
}

/** Reads live CPU tick counters, load average, memory, data volume disk usage, and uptime. */
export function createOsSystemStatsReader(dataVolumePath: string): SystemStatsReader {
  return {
    async read() {
      const cpuCores = cpus().map((core) => {
        const times = core.times;
        const total = times.user + times.nice + times.sys + times.idle + times.irq;
        const busy = total - times.idle;
        return { busy, total };
      });
      const [l1 = 0, l5 = 0, l15 = 0] = loadavg();
      const totalMem = Math.max(0, Math.floor(totalmem()));
      const freeMem = Math.max(0, Math.floor(freemem()));
      const disk = await statVolume(dataVolumePath).catch(() => ({ totalBytes: 0, freeBytes: 0, usedBytes: 0 }));
      return {
        cpuCores,
        load: [Math.max(0, l1), Math.max(0, l5), Math.max(0, l15)],
        memoryUsedBytes: Math.max(0, totalMem - freeMem),
        memoryTotalBytes: totalMem,
        disk,
        uptimeSeconds: Math.max(0, Math.floor(uptime())),
      };
    },
  };
}

/** Collects `NodeFacts` reported in `hello` and `POST /node/join`. */
export async function readNodeFacts(options: { readonly nodeVersion: string; readonly install: "docker" | "direct" }): Promise<NodeFacts> {
  const osPlatform = platform();
  const hardwareId = await readHardwareId(osPlatform);
  return {
    node_version: options.nodeVersion,
    hostname: hostname(),
    platform: releasePlatform(osPlatform) ?? "linux",
    arch: arch(),
    os_version: release(),
    ...(hardwareId === undefined ? {} : { hardware_id: hardwareId }),
    install: options.install,
  };
}
