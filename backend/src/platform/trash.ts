// Platform trash integration (macOS `~/.Trash`, Linux FreeDesktop `~/.local/share/Trash`, Windows Recycle Bin)
// isolated in `platform/`.
import { cp, lstat, mkdir, open, rename, rm, stat } from "node:fs/promises";
import { basename, join } from "node:path";

import { TRASH_TIMEOUT_MS } from "../shared/constants.js";
import { type CommandRunner, createBunCommandRunner } from "./process.js";

export type TrashPlatform = "macos" | "linux" | "windows";

export interface TrashMoveOptions {
  readonly homeDir: string;
  readonly platform?: TrashPlatform;
  readonly nowMs: number;
}

export interface TrashMover {
  moveToTrash(absPath: string, options: TrashMoveOptions): Promise<void>;
}

export interface TrashMoverDeps {
  readonly runner?: CommandRunner;
}

function detectPlatform(): TrashPlatform {
  if (process.platform === "darwin") return "macos";
  if (process.platform === "win32") return "windows";
  return "linux";
}

function errnoCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const desc = Object.getOwnPropertyDescriptor(error, "code");
  return typeof desc?.value === "string" ? desc.value : undefined;
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function pickUniqueName(dir: string, originalName: string, nowMs: number): Promise<string> {
  const safeBase = originalName.length > 0 ? originalName : "item";
  if (!(await pathExists(join(dir, safeBase)))) return safeBase;
  for (let i = 1; i <= 1000; i += 1) {
    const candidate = `${safeBase}.${nowMs}.${i}`;
    if (!(await pathExists(join(dir, candidate)))) return candidate;
  }
  return `${safeBase}.${nowMs}`;
}

async function moveWithExdevFallback(src: string, dst: string): Promise<void> {
  try {
    await rename(src, dst);
  } catch (err) {
    if (errnoCode(err) !== "EXDEV") throw err;
    await cp(src, dst, { recursive: true, preserveTimestamps: true, verbatimSymlinks: true });
    await rm(src, { recursive: true, force: true });
  }
}

function formatTrashDate(nowMs: number): string {
  const iso = new Date(nowMs).toISOString();
  // FreeDesktop Trash spec uses YYYY-MM-DDTHH:MM:SS without fractional seconds or trailing Z.
  return iso.slice(0, 19);
}

function encodeTrashPath(absPath: string): string {
  return absPath
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

async function writeTrashInfo(infoPath: string, originalPath: string, nowMs: number): Promise<void> {
  const content = `[Trash Info]\nPath=${encodeTrashPath(originalPath)}\nDeletionDate=${formatTrashDate(nowMs)}\n`;
  const fh = await open(infoPath, "wx", 0o600);
  try {
    await fh.writeFile(content, "utf8");
    await fh.sync();
  } finally {
    await fh.close();
  }
}

/** PowerShell script that sends one path to the Recycle Bin; quotes are doubled inside the literal. */
export function recycleBinScript(absPath: string, directory: boolean): string {
  const literal = `'${absPath.replaceAll("'", "''")}'`;
  const method = directory ? "DeleteDirectory" : "DeleteFile";
  return [
    "$ErrorActionPreference = 'Stop'",
    "Add-Type -AssemblyName Microsoft.VisualBasic",
    `[Microsoft.VisualBasic.FileIO.FileSystem]::${method}(${literal}, 'OnlyErrorDialogs', 'SendToRecycleBin')`,
  ].join("; ");
}

async function moveToRecycleBin(absPath: string, runner: CommandRunner): Promise<void> {
  const link = await lstat(absPath);
  const script = recycleBinScript(absPath, link.isDirectory());
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  const result = await runner.exec("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded], { timeoutMs: TRASH_TIMEOUT_MS });
  if (result.exitCode !== 0) throw new Error("could not move the path to the Recycle Bin");
}

/** Moves files/directories into macOS `~/.Trash`, Linux FreeDesktop `~/.local/share/Trash` or the Windows Recycle Bin. */
export function createOsTrashMover(deps: TrashMoverDeps = {}): TrashMover {
  const runner = deps.runner ?? createBunCommandRunner();
  return {
    async moveToTrash(absPath, options) {
      const platform = options.platform ?? detectPlatform();
      if (platform === "windows") {
        await moveToRecycleBin(absPath, runner);
        return;
      }
      const base = basename(absPath);
      if (platform === "macos") {
        const trashDir = join(options.homeDir, ".Trash");
        await mkdir(trashDir, { recursive: true, mode: 0o700 });
        const unique = await pickUniqueName(trashDir, base, options.nowMs);
        await moveWithExdevFallback(absPath, join(trashDir, unique));
        return;
      }

      const trashRoot = join(options.homeDir, ".local", "share", "Trash");
      const filesDir = join(trashRoot, "files");
      const infoDir = join(trashRoot, "info");
      await mkdir(filesDir, { recursive: true, mode: 0o700 });
      await mkdir(infoDir, { recursive: true, mode: 0o700 });
      const unique = await pickUniqueName(filesDir, base, options.nowMs);
      await writeTrashInfo(join(infoDir, `${unique}.trashinfo`), absPath, options.nowMs);
      await moveWithExdevFallback(absPath, join(filesDir, unique));
    },
  };
}
