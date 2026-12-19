// Process and command abstractions isolated in `platform/` (Bun.spawn and `process.execve` live here only).
// Commands always take argv arrays — never concatenated shell strings.
import { existsSync } from "node:fs";
import { resolve } from "node:path";

/** Bun executable name when running the CLI from source. */
export const BUN_EXECUTABLE = "bun";
export const BUN_SOURCE_FLAG = "--conditions=source";

/** The launch wrapper, global hooks and node subcommand use the same executable and source entry. */
export function resolveSelfLaunch(): { readonly selfBin: string; readonly selfPrefixArgs: readonly string[] } {
  const script = process.argv[1];
  if (script !== undefined && !script.startsWith("/$bunfs/") && script !== process.execPath && existsSync(script)) {
    return { selfBin: process.execPath, selfPrefixArgs: [BUN_SOURCE_FLAG, resolve(script)] };
  }
  return { selfBin: process.execPath, selfPrefixArgs: [] };
}

export interface CommandOptions {
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly timeoutMs?: number;
  /** Stop the command when either pipe exceeds this many bytes. */
  readonly maxOutputBytes?: number;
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

async function execCommand(program: string, args: readonly string[], options?: CommandOptions): Promise<CommandResult> {
  let proc: ReturnType<typeof Bun.spawn>;
  try {
    proc = Bun.spawn([program, ...args], {
      ...(options?.cwd === undefined ? {} : { cwd: options.cwd }),
      ...(options?.env === undefined ? {} : { env: { ...options.env } }),
      stdout: "pipe",
      stderr: "pipe",
      stdin: "ignore",
    });
  } catch (error) {
    return {
      exitCode: 127,
      stdout: "",
      stderr: error instanceof Error ? error.message : String(error),
      notFound: true,
    };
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

/** Signals one local process. It may have already exited after the host identified it. */
export function signalProcess(pid: number, signal: "SIGTERM" | "SIGKILL"): void {
  try {
    process.kill(pid, signal);
  } catch (error) {
    if (errorCodeOf(error) !== "ESRCH") throw error;
  }
}

export function createBunCommandRunner(): CommandRunner {
  return { exec: execCommand };
}

/**
 * Resolves a program name the way a shell would, against `path` (the environment the program will get);
 * a name with a slash is used as it is. Throws with `code: "ENOENT"` when no file matches.
 */
export function resolveProgram(program: string, path: string | undefined): string {
  if (program.includes("/")) return program;
  const found = path === undefined ? Bun.which(program) : Bun.which(program, { PATH: path });
  if (found === null) throw Object.assign(new Error(`program not found on PATH: ${program}`), { code: "ENOENT" });
  return found;
}

/**
 * Replaces this process with `program`, environment included (`cove exec`, the terminal manager's launch
 * wrapper). The program is resolved against the env's PATH first: `execve` does not search PATH itself,
 * and agent launch specs name programs without a path. On failure it throws with the errno code.
 */
export function execProcess(program: string, args: readonly string[], env: Readonly<Record<string, string>>): never {
  const execve = process.execve;
  if (execve === undefined) throw new Error("this runtime cannot replace its process (no execve)");
  const resolved = resolveProgram(program, env.PATH);
  return execve(resolved, [program, ...args], { ...env });
}
