// `cove exec`: the launch wrapper reads the 0600 environment file and replaces itself with the agent.
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { runExecCommand } from "../../src/cli/exec.js";

const dirs: string[] = [];

function makeEnvFile(content: unknown): string {
  const dir = mkdtempSync(join(tmpdir(), "cove-exec-"));
  dirs.push(dir);
  const path = join(dir, "launch.env.json");
  writeFileSync(path, JSON.stringify(content), { mode: 0o600 });
  return path;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test("reads the environment file and execs the program with those variables", async () => {
  const envFile = makeEnvFile({ format: 1, env: { PROVIDER_API_KEY: "fixture-key" } });
  const calls: { program: string; args: readonly string[]; env: Readonly<Record<string, string>> }[] = [];
  const code = await runExecCommand(
    ["exec", "--env-file", envFile, "--", "claude", "--resume", "abc"],
    { PATH: "/bin" },
    {
      writeErr: () => undefined,
      exec: (program, args, env) => {
        calls.push({ program, args, env });
        throw new Error("stop the test process");
      },
    },
  );
  expect(code).toBe(1);
  expect(calls).toEqual([{ program: "claude", args: ["--resume", "abc"], env: { PATH: "/bin", PROVIDER_API_KEY: "fixture-key" } }]);
});

test("refuses a malformed environment file and a missing one", async () => {
  const errors: string[] = [];
  const bad = makeEnvFile({ format: 1, env: { TOKEN: ["fixture-secret"] } });
  expect(
    await runExecCommand(
      ["--env-file", bad, "--", "claude"],
      {},
      {
        writeErr: (text) => errors.push(text),
        exec: () => {
          throw new Error("must not exec");
        },
      },
    ),
  ).toBe(2);
  expect(
    await runExecCommand(
      ["--env-file", "/nonexistent/env.json", "--", "claude"],
      {},
      {
        writeErr: (text) => errors.push(text),
        exec: () => {
          throw new Error("must not exec");
        },
      },
    ),
  ).toBe(2);
  expect(errors.join("")).not.toContain("fixture-secret");
  expect(errors).toEqual(["cove exec: invalid environment file\n", "cove exec: cannot read environment file\n"]);
});

test("requires the env file flag and the -- separator", async () => {
  const errors: string[] = [];
  expect(await runExecCommand(["claude"], {}, { writeErr: (text) => errors.push(text) })).toBe(2);
  expect(errors.join("")).toContain("usage: cove exec");
});
