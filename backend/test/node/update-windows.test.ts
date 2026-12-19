// Windows nodes refuse self-update explicitly instead of swapping a running executable.
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { NodeUpdater, type UpdateStatusReport } from "../../src/node/index.js";
import { FakeClock } from "./helpers.js";

const dirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "cove-win-update-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test("a Windows node reports update_unsupported without downloading or touching the executable", async () => {
  const dir = makeTempDir();
  const statuses: UpdateStatusReport[] = [];
  let downloads = 0;
  let commands = 0;
  const updater = new NodeUpdater({
    nodeVersion: "0.1.0",
    pendingFile: join(dir, "update-pending.json"),
    binPath: join(dir, "cove.exe"),
    platform: "windows",
    arch: "x64",
    releasePublicKeyPem: "fixture-key",
    http: {
      async download() {
        downloads++;
        return { ok: true, status: 200, bytes: new Uint8Array() };
      },
    },
    runner: {
      async exec() {
        commands++;
        return { exitCode: 0, stdout: "", stderr: "" };
      },
    },
    clock: new FakeClock(),
    getSource: () => ({ baseAddr: "127.0.0.1:47600", fingerprint: "fp" }),
    reportStatus: (status) => statuses.push(status),
  });
  const result = await updater.applyUpdate({ round: "r1", version: "0.2.0", sha256: "0".repeat(64) });
  expect(result).toEqual({ round: "r1", version: "0.2.0", state: "failed", error: "update_unsupported" });
  expect(statuses).toEqual([
    { round: "r1", version: "0.2.0", state: "updating" },
    { round: "r1", version: "0.2.0", state: "failed", error: "update_unsupported" },
  ]);
  expect(downloads).toBe(0);
  expect(commands).toBe(0);
  expect(existsSync(join(dir, "update-pending.json"))).toBe(false);
  expect(existsSync(join(dir, "cove.exe.new"))).toBe(false);

  // Asking for the running version is already done.
  expect(await updater.applyUpdate({ version: "0.1.0" })).toEqual({ version: "0.1.0", state: "done" });
});
