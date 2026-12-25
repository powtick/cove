// `cove exec`'s program lookup: execve does not search PATH, the wrapper resolves the name first.
import { afterEach, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import {
  augmentWindowsPath,
  createBunCommandRunner,
  defaultCoveBinary,
  isEmbeddedScriptPath,
  programBaseName,
  resolveLaunchProgram,
  resolveProgram,
  resolveSelfLaunch,
  sameProgramName,
  signalProcess,
} from "../../src/platform/process.js";
import { posixHost } from "../support/platform.js";

const dirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "cove-path-"));
  dirs.push(dir);
  return dir;
}

function makeBin(): string {
  const dir = makeTempDir();
  const tool = join(dir, "tool");
  writeFileSync(tool, "#!/bin/sh\nexit 0\n");
  chmodSync(tool, 0o755);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test("finds a program on the environment's PATH", () => {
  const dir = makeBin();
  expect(resolveProgram("tool", dir)).toBe(join(dir, "tool"));
});

test("keeps a name with a slash as it is", () => {
  expect(resolveProgram("/bin/sh", undefined)).toBe("/bin/sh");
  expect(resolveProgram("./script", "/nowhere")).toBe("./script");
});

test("reports a program missing from PATH with ENOENT", () => {
  const dir = makeBin();
  expect(() => resolveProgram("missing-tool", dir)).toThrow(/not found on PATH/);
  try {
    resolveProgram("missing-tool", dir);
  } catch (error) {
    expect(error).toMatchObject({ code: "ENOENT" });
  }
});

test("bounded output accepts the byte limit and drops oversized output", async () => {
  const runner = createBunCommandRunner();
  expect(await runner.exec("printf", ["%s", "🌱"], { maxOutputBytes: 4 })).toEqual({ exitCode: 0, stdout: "🌱", stderr: "" });
  expect(await runner.exec("printf", ["%s", "🌱"], { maxOutputBytes: 3 })).toMatchObject({ outputExceeded: true, stdout: "" });
});

test("resolves Windows programs with PATHEXT and treats backslash or drive paths as literal", () => {
  // npm puts a shell script without an extension next to the one Windows can run.
  const files = new Set(["C:\\tools\\claude.exe", "C:\\tools\\codex", "C:\\tools\\codex.CMD", "C:\\scripts\\only"]);
  const options = { platform: "win32" as const, env: { PATHEXT: ".COM;.exe;.CMD" }, fileExists: (path: string) => files.has(path) };
  expect(resolveProgram("claude", "C:\\tools", options)).toBe("C:\\tools\\claude.exe");
  expect(resolveProgram("codex", "C:\\empty;C:\\tools", options)).toBe("C:\\tools\\codex.CMD");
  expect(resolveProgram("claude.EXE", "C:\\tools", { ...options, fileExists: (path) => path.toLowerCase() === "c:\\tools\\claude.exe" })).toBe("C:\\tools\\claude.EXE");
  expect(() => resolveProgram("only", "C:\\scripts", options)).toThrow(/not found on PATH/);
  expect(resolveProgram("C:\\tools\\cove.exe", "C:\\tools", options)).toBe("C:\\tools\\cove.exe");
  expect(resolveProgram("C:/tools/cove.exe", "C:\\tools", options)).toBe("C:/tools/cove.exe");
  expect(resolveProgram("bin\\tool", "C:\\tools", options)).toBe("bin\\tool");
  expect(() => resolveProgram("missing-tool", "C:\\tools", options)).toThrow(/not found on PATH/);
});

test("exec resolves a bare Windows program through PATH and PATHEXT before spawning", async () => {
  const dir = makeTempDir();
  const tool = join(dir, "codex.cmd");
  writeFileSync(tool, posixHost ? "#!/bin/sh\nprintf 'codex 1.2.3\\n'\n" : "@echo off\r\necho codex 1.2.3\r\n");
  if (posixHost) chmodSync(tool, 0o755);
  writeFileSync(join(dir, "codex"), "#!/bin/sh\necho 'not for Windows'\n", { mode: 0o755 });
  const result = await createBunCommandRunner().exec("codex", ["--version"], {
    platform: "win32",
    env: { PATH: dir, PATHEXT: ".cmd", ...(posixHost ? {} : { SystemRoot: "C:\\Windows" }) },
  });
  expect(result.exitCode).toBe(0);
  expect(result.notFound).toBeUndefined();
  expect(result.stdout.trim()).toBe("codex 1.2.3");
});

test("prepares a Windows terminal launch: resolves the program and replaces the POSIX login shell", () => {
  const dir = makeTempDir();
  writeFileSync(join(dir, "claude.exe"), "");
  const env = { Path: dir, ComSpec: "C:\\Windows\\System32\\cmd.exe", PATHEXT: ".exe" };
  expect(resolveLaunchProgram("claude", ["--resume", "abc"], env, "win32")).toEqual({ program: join(dir, "claude.exe"), args: ["--resume", "abc"] });
  expect(resolveLaunchProgram("/bin/sh", ["-l"], env, "win32")).toEqual({ program: "C:\\Windows\\System32\\cmd.exe", args: [] });
  expect(resolveLaunchProgram("/bin/sh", ["-l", "-c", "npm test"], env, "win32").args).toEqual(["/d", "/s", "/c", "npm test"]);
  expect(resolveLaunchProgram("missing-tool", ["x"], env, "win32")).toEqual({ program: "missing-tool", args: ["x"] });
  expect(resolveLaunchProgram("/bin/sh", ["-l"], { PATH: "/bin" }, "linux")).toEqual({ program: "/bin/sh", args: ["-l"] });
});

test("names programs by platform and matches Windows programs with or without their extension", () => {
  expect(programBaseName("C:\\Users\\me\\tools\\cove.exe", "win32")).toBe("cove.exe");
  expect(programBaseName("/usr/bin/cove", "linux")).toBe("cove");
  expect(sameProgramName("claude.exe", "claude", "win32")).toBe(true);
  expect(sameProgramName("C:\\bin\\CLAUDE.EXE", "claude", "win32")).toBe(true);
  expect(sameProgramName("codex.cmd", "codex", "win32")).toBe(true);
  expect(sameProgramName("claude", "claude", "linux")).toBe(true);
  expect(sameProgramName("claude.exe", "claude", "linux")).toBe(false);
  expect(defaultCoveBinary("C:\\Users\\me", "win32")).toBe("C:\\Users\\me\\.cove\\bin\\cove.exe");
  expect(defaultCoveBinary("/Users/me", "linux")).toBe("/Users/me/.cove/bin/cove");
});

test("signals processes on Windows through taskkill without/with force and ignores failures", () => {
  const calls: (readonly string[])[] = [];
  const spawn = (program: string, args: readonly string[]) => {
    expect(program).toBe("taskkill");
    calls.push(args);
  };
  signalProcess(4321, "SIGTERM", { platform: "win32", spawn });
  signalProcess(4321, "SIGKILL", { platform: "win32", spawn });
  expect(calls).toEqual([
    ["/PID", "4321"],
    ["/PID", "4321", "/T", "/F"],
  ]);
  expect(() =>
    signalProcess(1, "SIGTERM", {
      platform: "win32",
      spawn: () => {
        throw new Error("spawn failed");
      },
    }),
  ).not.toThrow();
});

test("a compiled Bun binary is not taken for the source entry on Windows or Unix", () => {
  expect(isEmbeddedScriptPath("B:\\~BUN\\root\\cove.exe")).toBe(true);
  expect(isEmbeddedScriptPath("/$bunfs/root/cove")).toBe(true);
  expect(isEmbeddedScriptPath("/Users/me/projects/cove/backend/src/cli.ts")).toBe(false);
  const compiled = resolveSelfLaunch({ argv1: "B:\\~BUN\\root\\cove.exe", execPath: "C:\\cove\\cove.exe", fileExists: () => true });
  expect(compiled).toEqual({ selfBin: "C:\\cove\\cove.exe", selfPrefixArgs: [] });
  const fromSource = resolveSelfLaunch({ argv1: "/src/backend/src/cli.ts", execPath: "/bin/bun", fileExists: () => true });
  expect(fromSource).toEqual({ selfBin: "/bin/bun", selfPrefixArgs: ["--conditions=source", resolve("/src/backend/src/cli.ts")] });
});

test("Windows terminal environments prepend the per-user agent and herdr-core bins to PATH", () => {
  const env = { Path: "C:\\Windows", USERPROFILE: "C:\\Users\\me", LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local" };
  const augmented = augmentWindowsPath(env, "win32");
  expect(augmented.Path).toBe("C:\\Users\\me\\.cove\\bin;C:\\Users\\me\\.local\\bin;C:\\Users\\me\\AppData\\Local\\Programs\\herdr-core;C:\\Windows");
  expect(augmentWindowsPath(augmented, "win32").Path).toBe(augmented.Path);
  expect(augmentWindowsPath({ PATH: "/usr/bin", HOME: "/home/me" }, "linux")).toEqual({ PATH: "/usr/bin", HOME: "/home/me" });
  expect(augmentWindowsPath({}, "win32")).toEqual({});
});
