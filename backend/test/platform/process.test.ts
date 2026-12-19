// `cove exec`'s program lookup: execve does not search PATH, the wrapper resolves the name first.
import { afterEach, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createBunCommandRunner, resolveProgram } from "../../src/platform/process.js";

const dirs: string[] = [];

function makeBin(): string {
  const dir = mkdtempSync(join(tmpdir(), "cove-path-"));
  dirs.push(dir);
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
