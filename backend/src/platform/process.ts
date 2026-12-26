// Process and command abstractions isolated in `platform/` (Bun.spawn and `process.execve` live here only).
// Commands always take argv arrays — never concatenated shell strings.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { posix, resolve, win32 } from "node:path";

import { DEFAULT_COVE_BIN } from "../shared/constants.js";
import { envValue } from "../shared/env.js";
import { joinPathFor } from "../shared/path-forms.js";

/** Bun executable name when running the CLI from source. */
export const BUN_EXECUTABLE = "bun";
export const BUN_SOURCE_FLAG = "--conditions=source";

/** The installed executable path for one home. */
export function defaultCoveBinary(homeDir: string, platform: NodeJS.Platform = process.platform): string {
  return joinPathFor(platform, homeDir, platform === "win32" ? `${DEFAULT_COVE_BIN}.exe` : DEFAULT_COVE_BIN);
}

/** Whether a path is inside a compiled Bun binary's embedded filesystem (`/$bunfs/` or `B:\~BUN\`). */
export function isEmbeddedScriptPath(path: string): boolean {
  return path.startsWith("/$bunfs/") || /^[A-Za-z]:[\\/]~BUN[\\/]/i.test(path);
}

/** The launch wrapper, global hooks and node subcommand use the same executable and source entry. */
export function resolveSelfLaunch(input: { readonly argv1?: string; readonly execPath?: string; readonly fileExists?: (path: string) => boolean } = {}): {
  readonly selfBin: string;
  readonly selfPrefixArgs: readonly string[];
} {
  const script = input.argv1 ?? process.argv[1];
  const execPath = input.execPath ?? process.execPath;
  const fileExists = input.fileExists ?? existsSync;
  if (script !== undefined && !isEmbeddedScriptPath(script) && script !== execPath && fileExists(script)) {
    return { selfBin: execPath, selfPrefixArgs: [BUN_SOURCE_FLAG, resolve(script)] };
  }
  return { selfBin: execPath, selfPrefixArgs: [] };
}

export interface CommandOptions {
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly timeoutMs?: number;
  /** Kills the command at once. */
  readonly signal?: AbortSignal;
  /** Stop the command when either pipe exceeds this many bytes. */
  readonly maxOutputBytes?: number;
  readonly platform?: NodeJS.Platform;
}

export interface CommandResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  /** True when the executable could not be found or spawned. */
  readonly notFound?: boolean;
  readonly timedOut?: boolean;
  readonly outputExceeded?: boolean;
}

export interface CommandRunner {
  exec(program: string, args: readonly string[], options?: CommandOptions): Promise<CommandResult>;
}

async function readStreamText(stream: ReadableStream<Uint8Array> | number | undefined, limit: number | undefined, stop: () => void): Promise<string> {
  if (!(stream instanceof ReadableStream)) return "";
  if (limit === undefined) return new Response(stream).text();
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = stream.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(chunks, size).toString("utf8");
      size += value.byteLength;
      if (size > limit) {
        stop();
        await reader.cancel();
        return "";
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
}

function errorCodeOf(error: unknown): string {
  return typeof error === "object" && error !== null && "code" in error ? String(error.code) : "";
}

function failedToFind(error: unknown): CommandResult {
  return {
    exitCode: 127,
    stdout: "",
    stderr: error instanceof Error ? error.message : String(error),
    notFound: true,
  };
}

function resolveExecutable(program: string, options: CommandOptions | undefined, platform: NodeJS.Platform): string {
  if (platform !== "win32" || program.includes("/") || program.includes("\\") || /^[A-Za-z]:/.test(program)) return program;
  const env = options?.env;
  const path = env === undefined ? undefined : envValue(env, "PATH", platform);
  return resolveProgram(program, path, { platform, ...(env === undefined ? {} : { env }) });
}

async function execCommand(program: string, args: readonly string[], options?: CommandOptions): Promise<CommandResult> {
  const platform = options?.platform ?? process.platform;
  let executable: string;
  try {
    executable = resolveExecutable(program, options, platform);
  } catch (error) {
    return failedToFind(error);
  }
  let proc: ReturnType<typeof Bun.spawn>;
  try {
    proc = Bun.spawn([executable, ...args], {
      ...(options?.cwd === undefined ? {} : { cwd: options.cwd }),
      ...(options?.env === undefined ? {} : { env: { ...options.env } }),
      ...(options?.signal === undefined ? {} : { signal: options.signal, killSignal: "SIGKILL" }),
      stdout: "pipe",
      stderr: "pipe",
      stdin: "ignore",
    });
  } catch (error) {
    return failedToFind(error);
  }
  let timedOut = false;
  const timer =
    options?.timeoutMs !== undefined && options.timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          proc.kill("SIGKILL");
        }, options.timeoutMs)
      : undefined;
  let outputExceeded = false;
  const stop = () => {
    if (!outputExceeded) proc.kill("SIGKILL");
    outputExceeded = true;
  };
  try {
    const [stdout, stderr, exitCode] = await Promise.all([readStreamText(proc.stdout, options?.maxOutputBytes, stop), readStreamText(proc.stderr, options?.maxOutputBytes, stop), proc.exited]);
    return { exitCode, stdout, stderr, ...(timedOut ? { timedOut } : {}), ...(outputExceeded ? { outputExceeded } : {}) };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export interface SignalProcessDeps {
  readonly platform?: NodeJS.Platform;
  /** Runs `taskkill` on Windows; tests record the arguments. */
  readonly spawn?: (program: string, args: readonly string[]) => void;
}

/** Signals one local process. It may have already exited after the host identified it. */
export function signalProcess(pid: number, signal: "SIGTERM" | "SIGKILL", deps: SignalProcessDeps = {}): void {
  const platform = deps.platform ?? process.platform;
  if (platform === "win32") {
    // Windows has no SIGTERM/SIGKILL. `taskkill` without `/F` asks a window to close and refuses console
    // processes ("can only be terminated forcefully"); the force step then kills the process and its children.
    // /T only descends, so the user's shell above an adopted foreground agent stays alive.
    const args = signal === "SIGKILL" ? ["/PID", String(pid), "/T", "/F"] : ["/PID", String(pid)];
    const spawn = deps.spawn ?? ((program: string, argv: readonly string[]) => spawnSync(program, [...argv], { stdio: "ignore", windowsHide: true }));
    try {
      spawn("taskkill", args);
    } catch {
      // The process may already be gone; taskkill's own exit status carries that case.
    }
    return;
  }
  try {
    process.kill(pid, signal);
  } catch (error) {
    if (errorCodeOf(error) !== "ESRCH") throw error;
  }
}

export function createBunCommandRunner(): CommandRunner {
  return { exec: execCommand };
}

export interface ResolveProgramOptions {
  readonly platform?: NodeJS.Platform;
  readonly env?: Readonly<Record<string, string>>;
  readonly fileExists?: (path: string) => boolean;
}

function resolveWindowsProgram(program: string, path: string | undefined, options: ResolveProgramOptions): string {
  if (program.includes("/") || program.includes("\\") || /^[A-Za-z]:/.test(program)) return program;
  if (path === undefined) {
    const found = Bun.which(program);
    if (found !== null) return found;
    throw Object.assign(new Error(`program not found on PATH: ${program}`), { code: "ENOENT" });
  }
  const exists = options.fileExists ?? existsSync;
  const extensions = (envValue(options.env ?? {}, "PATHEXT", "win32") ?? ".COM;.EXE;.BAT;.CMD")
    .split(";")
    .map((ext) => ext.trim())
    .filter((ext) => ext.length > 0);
  // Windows runs a file by its extension: a name without one is never the program itself. npm puts a shell script
  // `codex` next to `codex.cmd`.
  const complete = extensions.some((ext) => program.toLowerCase().endsWith(ext.toLowerCase()));
  const names = [...(complete ? [program] : []), ...extensions.map((ext) => `${program}${ext}`)];
  for (const entry of path.split(";")) {
    const dir = entry.trim().replace(/^"(.*)"$/, "$1");
    if (dir.length === 0) continue;
    for (const name of names) {
      const candidate = joinPathFor("win32", dir, name);
      if (exists(candidate)) return candidate;
    }
  }
  throw Object.assign(new Error(`program not found on PATH: ${program}`), { code: "ENOENT" });
}

/**
 * Resolves a program name the way a shell would, against `path` (the environment the program will get);
 * a name with a slash (or a Windows path) is used as it is. Throws with `code: "ENOENT"` when no file matches.
 */
export function resolveProgram(program: string, path: string | undefined, options: ResolveProgramOptions = {}): string {
  const platform = options.platform ?? process.platform;
  if (platform === "win32") return resolveWindowsProgram(program, path, options);
  if (program.includes("/")) return program;
  const found = path === undefined ? Bun.which(program) : Bun.which(program, { PATH: path });
  if (found === null) throw Object.assign(new Error(`program not found on PATH: ${program}`), { code: "ENOENT" });
  return found;
}

/** Adds the per-user agent and herdr-core bin directories to a Windows PATH when missing. */
export function augmentWindowsPath(env: Readonly<Record<string, string>>, platform: NodeJS.Platform = process.platform): Record<string, string> {
  if (platform !== "win32") return { ...env };
  const home = envValue(env, "USERPROFILE", platform) ?? envValue(env, "HOME", platform);
  const local = envValue(env, "LOCALAPPDATA", platform);
  const additions: string[] = [];
  if (home !== undefined && home.length > 0) additions.push(win32.join(home, ".cove", "bin"), win32.join(home, ".local", "bin"));
  if (local !== undefined && local.length > 0) additions.push(win32.join(local, "Programs", "herdr-core"));
  return extendPath(env, additions, "before", platform);
}

/** Adds directories to the environment's PATH, before or after what it has; those already on it are left where they are. */
export function extendPath(env: Readonly<Record<string, string>>, dirs: readonly string[], place: "before" | "after", platform: NodeJS.Platform = process.platform): Record<string, string> {
  const windows = platform === "win32";
  const separator = windows ? ";" : ":";
  const fold = (entry: string) => (windows ? entry.toLowerCase().replace(/[\\/]+$/, "") : entry.replace(/(?<=.)\/+$/, ""));
  const key = windows ? (Object.keys(env).find((name) => name.toLowerCase() === "path") ?? "Path") : "PATH";
  const current = (envValue(env, "PATH", platform) ?? "").split(separator).filter((entry) => entry.length > 0);
  const seen = new Set(current.map(fold));
  const added = dirs.filter((entry) => {
    const folded = fold(entry);
    if (seen.has(folded)) return false;
    seen.add(folded);
    return true;
  });
  if (added.length === 0) return { ...env };
  return { ...env, [key]: (place === "before" ? [...added, ...current] : [...current, ...added]).join(separator) };
}

/** The program and arguments a terminal should run; Windows has no `/bin/sh` login shell. */
export function resolveLaunchProgram(
  program: string,
  args: readonly string[],
  env: Readonly<Record<string, string>>,
  platform: NodeJS.Platform = process.platform,
): { readonly program: string; readonly args: readonly string[] } {
  if (platform !== "win32") return { program, args };
  if (program === "/bin/sh") {
    // cmd.exe has no login mode, and `/d /s /c` is its `-c`: no AutoRun, and only the outer quotes are stripped.
    return { program: envValue(env, "ComSpec", platform) ?? "cmd.exe", args: args.flatMap((arg) => (arg === "-l" ? [] : arg === "-c" ? ["/d", "/s", "/c"] : [arg])) };
  }
  try {
    return { program: resolveProgram(program, envValue(env, "PATH", platform), { platform, env }), args };
  } catch {
    return { program, args };
  }
}

/**
 * Replaces this process with `program`, environment included (`cove exec`, the terminal manager's launch
 * wrapper). On POSIX it never returns and throws with the errno code on failure. On Windows there is no
 * `execve`: it starts the program with inherited handles and returns its exit code once it ends.
 */
export async function execProcess(program: string, args: readonly string[], env: Readonly<Record<string, string>>): Promise<number> {
  if (process.platform === "win32") {
    const resolved = resolveProgram(program, envValue(env, "PATH", "win32"), { platform: "win32", env });
    const child = Bun.spawn([resolved, ...args], {
      env: { ...env },
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
    });
    return await child.exited;
  }
  const execve = process.execve;
  if (execve === undefined) throw new Error("this runtime cannot replace its process (no execve)");
  const resolved = resolveProgram(program, env.PATH);
  return execve(resolved, [program, ...args], { ...env });
}

/** The base name of a program path in the platform's path syntax. */
export function programBaseName(program: string, platform: NodeJS.Platform = process.platform): string {
  return platform === "win32" ? win32.basename(program) : posix.basename(program);
}

/** Whether a running program is the one a descriptor names; Windows adds `.exe`/`.cmd` and ignores case. */
export function sameProgramName(program: string, expected: string, platform: NodeJS.Platform = process.platform): boolean {
  if (platform === "win32") {
    const strip = (value: string) =>
      win32
        .basename(value)
        .toLowerCase()
        .replace(/\.(?:exe|cmd|bat|com)$/, "");
    return strip(program) === strip(expected);
  }
  return posix.basename(program) === posix.basename(expected);
}
