// Platform filesystem helpers: AgentFs for ABP Bridge and volume disk usage stats.
import { constants } from "node:fs";
import { access, type FileHandle, mkdir, open, readdir, stat, statfs, writeFile } from "node:fs/promises";
import type { AgentFs } from "@agent-bridge/bridge";

export interface VolumeStats {
  readonly totalBytes: number;
  readonly freeBytes: number;
  readonly usedBytes: number;
}

export function isMissingError(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("code" in error)) return false;
  return error.code === "ENOENT" || error.code === "ENOTDIR";
}

/** Creates the node-side `AgentFs` implementation used by ABP `Bridge`. */
export function createAgentFs(): AgentFs {
  return {
    async read(path, offset, length) {
      let handle: FileHandle;
      try {
        handle = await open(path, "r");
      } catch (error) {
        if (isMissingError(error)) return undefined;
        throw error;
      }
      try {
        const buffer = new Uint8Array(length);
        const { bytesRead } = await handle.read(buffer, 0, length, offset);
        return buffer.subarray(0, bytesRead);
      } finally {
        await handle.close();
      }
    },
    async stat(path) {
      try {
        const s = await stat(path, { bigint: true });
        return { size: Number(s.size), file_id: `${s.dev}:${s.ino}` };
      } catch (error) {
        if (isMissingError(error)) return undefined;
        throw error;
      }
    },
    async list(path) {
      try {
        return await readdir(path);
      } catch (error) {
        if (isMissingError(error)) return undefined;
        throw error;
      }
    },
    async write(path, data) {
      await writeFile(path, data);
    },
  };
}

/** Reads total/free/used bytes of the filesystem volume containing `path`. */
export async function statVolume(path: string): Promise<VolumeStats> {
  const stats = await statfs(path);
  const blockSize = Number(stats.bsize);
  const totalBytes = Math.max(0, Math.floor(Number(stats.blocks) * blockSize));
  const freeBytes = Math.max(0, Math.floor(Number(stats.bavail) * blockSize));
  const usedBytes = Math.max(0, totalBytes - freeBytes);
  return { totalBytes, freeBytes, usedBytes };
}

/** Whether this process can write into `path`, making the directory (mode 700) when it is not there yet. */
export async function dirWritable(path: string): Promise<boolean> {
  try {
    await mkdir(path, { recursive: true, mode: 0o700 });
    await access(path, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}
