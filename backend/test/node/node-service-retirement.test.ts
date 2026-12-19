import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runNodeCommand } from "../../src/node/cli.js";
import { stopManagedNodeService } from "../../src/platform/node-service.js";
import type { CommandRunner } from "../../src/platform/process.js";

function serviceManager(pid: number) {
  const calls: string[][] = [];
  const runner: CommandRunner = {
    async exec(command, args) {
      calls.push([command, ...args]);
      const list = command === "launchctl" ? `PID Status Label\n88 0 unrelated\n${pid} 0 fixture.node` : `Id=unrelated.service\nMainPID=88\n\nMainPID=${pid}\nId=fixture-node.service`;
      return { exitCode: 0, stdout: list, stderr: "" };
    },
  };
  return { calls, runner };
}

test.each(["darwin", "linux"])("removal stops the current registered service on %s and leaves other services running", async (platform) => {
  const { calls, runner } = serviceManager(422);
  const managed = { platform, pid: 422, uid: 501 };
  expect(await stopManagedNodeService({ ...managed, pid: 421 }, runner)).toBe(false);
  expect(calls).toHaveLength(1);
  calls.length = 0;
  expect(await stopManagedNodeService(managed, runner)).toBe(true);
  expect(calls.slice(1)).toEqual(
    platform === "darwin"
      ? [
          ["launchctl", "disable", "gui/501/fixture.node"],
          ["launchctl", "bootout", "gui/501/fixture.node"],
        ]
      : [["systemctl", "--user", "--no-block", "disable", "--now", "--", "fixture-node.service"]],
  );
});

test("an unconditional service launch after identity removal stops once; a foreground run still reports the missing identity", async () => {
  const homeDir = await mkdtemp(join(tmpdir(), "cove-service-test-"));
  const nodeDir = join(homeDir, "node");
  const { calls, runner } = serviceManager(process.pid);
  const deps = { nodeVersion: "1.0.0", selfBin: "/fixture/cove", runner, platform: "linux" as const };
  try {
    await expect(runNodeCommand(["run"], { homeDir, nodeDir }, deps)).rejects.toThrow("node identity not found");
    expect(calls).toHaveLength(0);
    expect(await runNodeCommand(["run"], { homeDir, nodeDir }, { ...deps, baseEnv: { COVE_NODE_DIR: nodeDir } })).toBe(0);
    expect(calls.some((c) => c.includes("disable"))).toBe(true);
  } finally {
    await rm(homeDir, { recursive: true, force: true });
  }
});
