// Stage beside the target, keep its mode, and compare a fresh snapshot immediately before publication.
import { lstat, readdir, realpath, rename, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { errnoCode, openFileNoFollow, publishNewFileExclusive, writeTempFileNoFollow } from "../../platform/safe-fs.js";
import { AGENT_CONFIG_BACKUPS } from "../../shared/constants.js";
import { removeIfExists, SECURE_FILE_MODE } from "../../shared/json-file.js";

export async function directoryExists(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch (error) {
    if (errnoCode(error) === "ENOENT") return false;
    throw error;
  }
}

interface Snapshot {
  readonly target: string;
  readonly mode: number;
  readonly bytes?: Buffer;
}

export async function snapshot(path: string): Promise<Snapshot> {
  try {
    await lstat(path);
  } catch (error) {
    if (errnoCode(error) === "ENOENT") return { target: path, mode: SECURE_FILE_MODE };
    throw error;
  }
  // A user's symlink stays in place; replacement happens beside its resolved regular file.
  const target = await realpath(path);
  const file = await openFileNoFollow(target);
  try {
    const info = await file.stat();
    if (!info.isFile()) throw new Error("expected a regular file");
    return { target, mode: info.mode & 0o7777, bytes: await file.readFile() };
  } finally {
    await file.close();
  }
}

function backupPrefix(path: string) {
  return `${basename(path)}.cove-backup-`;
}

async function backupTimes(path: string): Promise<number[]> {
  const prefix = backupPrefix(path);
  return (await readdir(dirname(path)))
    .flatMap((name) => {
      if (!name.startsWith(prefix)) return [];
      const suffix = name.slice(prefix.length);
      return /^(?:0|[1-9]\d*)$/.test(suffix) && Number.isSafeInteger(Number(suffix)) ? [Number(suffix)] : [];
    })
    .sort((a, b) => b - a);
}

async function backUp(path: string, bytes: Buffer, now: number): Promise<string> {
  let stamp = Math.max(now, ((await backupTimes(path))[0] ?? -1) + 1);
  for (;;) {
    const dest = join(dirname(path), backupPrefix(path) + stamp);
    try {
      await writeFile(dest, bytes, { flag: "wx", mode: SECURE_FILE_MODE });
      return dest;
    } catch (error) {
      if (errnoCode(error) !== "EEXIST") throw error;
      stamp++;
    }
  }
}

export async function replaceIfCurrent(path: string, before: Snapshot, text: string, backupAt?: number, beforeCompare?: () => Promise<void>): Promise<boolean> {
  const tmp = await writeTempFileNoFollow(dirname(before.target), basename(before.target), Buffer.from(text), before.mode);
  let backup: string | undefined;
  let committed = false;
  try {
    if (before.bytes !== undefined && backupAt !== undefined) backup = await backUp(path, before.bytes, backupAt);
    await beforeCompare?.();
    const current = await snapshot(path);
    if (current.target !== before.target || current.mode !== before.mode) return false;
    if (before.bytes === undefined) {
      if (current.bytes !== undefined) return false;
      committed = (await publishNewFileExclusive(tmp, path)) === "ok";
    } else {
      if (!current.bytes?.equals(before.bytes)) return false;
      await rename(tmp, before.target);
      committed = true;
    }
    if (committed && backup !== undefined) {
      for (const time of (await backupTimes(path)).slice(AGENT_CONFIG_BACKUPS)) await removeIfExists(join(dirname(path), backupPrefix(path) + time));
    }
    return committed;
  } finally {
    await removeIfExists(tmp);
    if (backup !== undefined && !committed) await removeIfExists(backup);
  }
}
