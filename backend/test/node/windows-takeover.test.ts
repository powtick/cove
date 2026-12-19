// Adopted terminals verify the hook's ancestry; Windows walks parent process ids through CIM.
import { expect, test } from "bun:test";

import { descendedFrom } from "../../src/node/hooks/takeover.js";
import type { CommandRunner } from "../../src/platform/process.js";

test("Windows adoption walks the parent chain from the hook process to the foreground agent", async () => {
  const parents: Record<number, number> = { 500: 400, 400: 300 };
  const calls: string[][] = [];
  const runner: CommandRunner = {
    async exec(program, args) {
      calls.push([program, ...args]);
      const filter = args.at(-1) ?? "";
      const pid = Number(/ProcessId=(\d+)/.exec(filter)?.[1]);
      const parent = parents[pid];
      return parent === undefined ? { exitCode: 1, stdout: "", stderr: "" } : { exitCode: 0, stdout: `${parent}\r\n`, stderr: "" };
    },
  };
  expect(await descendedFrom(runner, 500, 300, "win32")).toBe(true);
  expect(calls).toHaveLength(2);
  expect(calls[0]?.[0]).toBe("powershell.exe");
  expect(calls[0]).toContain("-NoProfile");
  expect(calls[0]?.at(-1)).toContain("ProcessId=500");
  expect(calls[1]?.at(-1)).toContain("ProcessId=400");

  // A shared daemon outside the foreground chain stops at the root and is refused.
  expect(await descendedFrom(runner, 500, 999, "win32")).toBe(false);
  const failing: CommandRunner = {
    async exec() {
      return { exitCode: 1, stdout: "", stderr: "" };
    },
  };
  expect(await descendedFrom(failing, 500, 300, "win32")).toBe(false);
});

test("POSIX adoption still compares parent tty with the foreground process", async () => {
  const rows: Record<number, string> = { 500: "400 ttys001", 400: "300 ttys001", 300: "1 ttys001" };
  const runner: CommandRunner = {
    async exec() {
      return { exitCode: 0, stdout: rows[500] ?? "", stderr: "" };
    },
  };
  expect(await descendedFrom(runner, 500, 300, "darwin")).toBe(false);
  const chain: CommandRunner = {
    async exec(_program, args) {
      const pid = Number(args.at(-1));
      return { exitCode: 0, stdout: rows[pid] ?? "", stderr: "" };
    },
  };
  expect(await descendedFrom(chain, 500, 300, "linux")).toBe(true);
});
