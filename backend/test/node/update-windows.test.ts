import { expect, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { rename } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeUpdater, type UpdateStatusReport } from "../../src/node/index.js";
import { createTerminalCallbacks } from "../../src/node/runtime-builders.js";
import { generateEd25519KeyPair, sha256Hex, signEd25519 } from "../../src/platform/crypto.js";
import { WINDOWS_UPDATE_PROBE_MS } from "../../src/shared/constants.js";
import { removeIfExists } from "../../src/shared/json-file.js";
import { FakeClock } from "./helpers.js";
import { FakeTerminalHost } from "./terminal-hosts/fake-host.js";

const request = { round: "r1", version: "0.2.0" };
const nextBytes = Buffer.from("0.2.0");

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "cove win 测试-"));
  const pendingFile = join(dir, "update-pending.json");
  const previous = join(dir, "cove-0.1.0.exe");
  const staged = join(dir, "cove.new.exe");
  const cli = join(dir, "cove.exe");
  writeFileSync(cli, "0.1.0");
  const locked = new Set([cli]);
  const calls: string[] = [];
  const versions: string[] = [];
  const statuses: UpdateStatusReport[] = [];
  const key = generateEd25519KeyPair();
  const signature = signEd25519(nextBytes, key.privateKeyPem);
  const failures = { rename: 0, errno: "EPERM", blocked: "", probe: "", restart: false };
  const hooks: { beforeDownload?: () => Promise<void>; beforeRemove?: () => Promise<void>; beforeProbe?: () => Promise<void> } = {};
  function updater(nodeVersion = "0.1.0", arch: "arm64" | "x64" = "x64") {
    return new NodeUpdater({
      nodeVersion,
      pendingFile,
      platform: "windows",
      arch,
      binPath: cli,
      releasePublicKeyPem: key.publicKeyPem,
      hub: {
        async download(path, options) {
          expect(options).toEqual({ anonymous: true, resume: true });
          expect(path).toStartWith("/releases/0.2.0/windows-x64/cove");
          await hooks.beforeDownload?.();
          return { ok: true, status: 200, bytes: path.endsWith(".sig") ? signature : nextBytes };
        },
      },
      runner: {
        async exec(program, args, options) {
          expect(args).toEqual(["version"]);
          expect(options?.timeoutMs).toBe(WINDOWS_UPDATE_PROBE_MS);
          await hooks.beforeProbe?.();
          calls.push(program);
          return { exitCode: failures.probe === program ? 1 : 0, stdout: readFileSync(program, "utf8"), stderr: "" };
        },
      },
      clock: new FakeClock(),
      reportStatus: (status) => statuses.push(status),
      onRestartForUpdate: async () => {
        calls.push("restart");
        if (failures.restart) throw new Error("restart failed");
      },
      windowsIO: {
        async rename(from, to) {
          expect(existsSync(pendingFile)).toBe(true);
          if (String(from) === failures.blocked || (String(from) === staged && failures.rename-- > 0) || locked.has(String(to)))
            throw Object.assign(new Error("rename failed"), { code: failures.errno });
          if (locked.delete(String(from))) locked.add(String(to));
          versions.push(readFileSync(from, "utf8"));
          await rename(from, to);
        },
        async remove(path) {
          await hooks.beforeRemove?.();
          if (locked.has(path)) throw new Error("EPERM");
          await removeIfExists(path);
        },
        async wait() {
          calls.push("retry");
        },
      },
    });
  }
  return {
    dir,
    cli,
    previous,
    staged,
    pendingFile,
    locked,
    updater,
    failures,
    hooks,
    signature,
    calls,
    versions,
    statuses,
    [Symbol.dispose]() {
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

test("Windows update probes the staged file and stable CLI, then restarts with a pending round", async () => {
  using f = fixture();
  f.failures.rename = 1;
  expect(await f.updater().applyUpdate({ ...request, sha256: sha256Hex(nextBytes) })).toEqual({ ...request, state: "updating" });
  expect(f.calls).toEqual([f.staged, "retry", f.cli, "restart"]);
  expect(f.versions).toEqual(["0.1.0", "0.2.0"]);
  expect(readFileSync(f.cli, "utf8")).toBe("0.2.0");
  expect(readFileSync(f.previous, "utf8")).toBe("0.1.0");
  expect(JSON.parse(readFileSync(f.pendingFile, "utf8"))).toMatchObject({ ...request, previous_version: "0.1.0", prev_bin_path: f.previous, bin_path: f.cli });
  expect(f.statuses).toEqual([{ ...request, state: "updating" }]);
  const restarted = f.updater("0.2.0");
  await restarted.cleanupAtStartup();
  expect(await restarted.reconcileOnConnect()).toEqual({ ...request, state: "done" });
  expect(f.statuses.at(-1)).toEqual({ ...request, state: "done" });
  expect(existsSync(f.pendingFile)).toBe(false);
  expect(existsSync(f.previous)).toBe(true);
  f.locked.clear();
  await restarted.cleanupAtStartup();
  expect(existsSync(f.previous)).toBe(false);
  expect(readFileSync(f.cli, "utf8")).toBe("0.2.0");
});

test("startup keeps rollback files until reconciliation and leaves unrelated files alone", async () => {
  using f = fixture();
  await f.updater().applyUpdate(request);
  f.locked.clear();
  const unused = join(f.dir, "cove-0.0.1.exe");
  const other = join(f.dir, "cove-helper.exe");
  for (const path of [unused, other, f.staged]) writeFileSync(path, "unrelated");
  const restarted = f.updater("0.2.0");
  await restarted.cleanupAtStartup();
  expect(existsSync(unused)).toBe(false);
  expect(existsSync(f.staged)).toBe(false);
  expect(existsSync(other)).toBe(true);
  expect(existsSync(f.previous)).toBe(true);
  await restarted.reconcileOnConnect();
  expect(existsSync(f.previous)).toBe(false);
});

test.each(["before", "after", "restart", "switch", "backup"])("failed Windows %s leaves the installed version active and allows retry", async (step) => {
  using f = fixture();
  f.failures.probe = step === "before" ? f.staged : step === "after" ? f.cli : "";
  f.failures.restart = step === "restart";
  if (step === "switch") f.failures.blocked = f.staged;
  if (step === "backup") f.failures.blocked = f.cli;
  const result = await f.updater().applyUpdate(request);
  expect(result).toEqual({ ...request, state: "failed", error: step === "switch" || step === "backup" ? "download_failed" : "rollback_start_failed" });
  if (step === "switch" || step === "backup") expect(f.calls.filter((c) => c === "retry")).toHaveLength(4);
  expect(readFileSync(f.cli, "utf8")).toBe("0.1.0");
  expect(f.locked.has(f.cli)).toBe(true);
  expect(existsSync(f.previous)).toBe(false);
  expect(existsSync(f.pendingFile)).toBe(false);
  expect(existsSync(f.staged)).toBe(false);
  Object.assign(f.failures, { restart: false, probe: "", blocked: "" });
  expect((await f.updater().applyUpdate(request)).state).toBe("updating");
});

test("a wrapper still using a previous copy of this version keeps its file through another switch", async () => {
  using f = fixture();
  const second = join(f.dir, "cove-0.1.0_1.exe");
  writeFileSync(f.previous, "held");
  f.locked.add(f.previous);
  expect((await f.updater().applyUpdate(request)).state).toBe("updating");
  expect(JSON.parse(readFileSync(f.pendingFile, "utf8")).prev_bin_path).toBe(second);
  expect(readFileSync(f.previous, "utf8")).toBe("held");
  expect(readFileSync(second, "utf8")).toBe("0.1.0");
  f.locked.delete(second);
  await f.updater("0.2.0").reconcileOnConnect();
  expect(existsSync(f.previous)).toBe(true);
  expect(existsSync(second)).toBe(false);
});

test("unverified downloads, unsafe release names and unsupported architectures never reach a probe", async () => {
  using f = fixture();
  const updater = f.updater();
  expect(await updater.applyUpdate({ version: "0.1.0" })).toEqual({ version: "0.1.0", state: "done" });
  expect((await updater.applyUpdate({ version: "../test" })).state).toBe("failed");
  expect((await f.updater("0.1.0", "arm64").applyUpdate(request)).error).toBe("update_unsupported");
  expect((await updater.applyUpdate({ ...request, sha256: "0".repeat(64) })).error).toBe("download_failed");
  f.signature.fill(0);
  expect((await updater.applyUpdate(request)).error).toBe("signature_invalid");
  expect(existsSync(f.staged)).toBe(false);
  expect(f.calls).toEqual([]);
});

test("cleanup during an update leaves the live staging file and the pending backup alone", async () => {
  using f = fixture();
  const updater = f.updater();
  f.hooks.beforeProbe = async () => {
    await updater.cleanupAtStartup();
    await updater.cleanupOldBinaries();
  };
  expect((await updater.applyUpdate(request)).state).toBe("updating");
  expect(readFileSync(f.previous, "utf8")).toBe("0.1.0");
  expect(readFileSync(f.cli, "utf8")).toBe("0.2.0");
});

test.each(["EBUSY", "EACCES", "ENOENT"])("Windows rename retries only transient errors (%s)", async (errno) => {
  using f = fixture();
  f.failures.rename = 1;
  f.failures.errno = errno;
  const result = await f.updater().applyUpdate(request);
  expect(f.calls.filter((c) => c === "retry")).toHaveLength(errno === "ENOENT" ? 0 : 1);
  expect(result.state).toBe(errno === "ENOENT" ? "failed" : "updating");
  expect(readFileSync(f.cli, "utf8")).toBe(errno === "ENOENT" ? "0.1.0" : "0.2.0");
});

test("each terminal exit reclaims released wrappers in the background and protects pending rollback and staging", async () => {
  using f = fixture();
  await f.updater().applyUpdate(request);
  f.locked.clear();
  const held = join(f.dir, "cove-0.0.5_1.exe");
  writeFileSync(held, "wrapper");
  f.locked.add(held);
  writeFileSync(f.staged, "being staged");
  const gate = Promise.withResolvers<void>();
  f.hooks.beforeRemove = () => gate.promise;
  const updater = f.updater("0.2.0");
  const prune = spyOn(updater, "cleanupOldBinaries");
  const callbacks = createTerminalCallbacks({ updater }, new FakeTerminalHost());

  // Session close must resolve even while deletion is blocked.
  await callbacks.onExited?.("first", { exitCode: 0 });
  expect(prune).toHaveBeenCalledTimes(1);
  gate.resolve();
  await prune.mock.results[0]?.value;
  expect(existsSync(held)).toBe(true);
  f.locked.delete(held);
  await callbacks.onExited?.("last", { exitCode: 1 });
  expect(prune).toHaveBeenCalledTimes(2);
  await prune.mock.results[1]?.value;
  expect(existsSync(held)).toBe(false);
  expect(readFileSync(f.previous, "utf8")).toBe("0.1.0");
  expect(readFileSync(f.cli, "utf8")).toBe("0.2.0");
  expect(readFileSync(f.staged, "utf8")).toBe("being staged");
});

test("asking again for the version being downloaded joins that download and takes over its round", async () => {
  using f = fixture();
  const gate = Promise.withResolvers<void>();
  f.hooks.beforeDownload = () => gate.promise;
  const updater = f.updater();
  const alone = updater.applyUpdate({ version: request.version });
  const again = updater.applyUpdate(request);
  expect(await updater.applyUpdate({ round: "r2", version: "0.3.0" })).toEqual({ round: "r2", version: "0.3.0", state: "failed", error: "update_in_progress" });
  gate.resolve();
  expect(await Promise.all([alone, again])).toEqual([
    { ...request, state: "updating" },
    { ...request, state: "updating" },
  ]);
  expect(f.calls.filter((call) => call === "restart")).toHaveLength(1);
  expect(JSON.parse(readFileSync(f.pendingFile, "utf8"))).toMatchObject(request);
  expect(f.statuses).toEqual([
    { version: request.version, state: "updating" },
    { ...request, state: "updating" },
    { round: "r2", version: "0.3.0", state: "failed", error: "update_in_progress" },
  ]);
});
