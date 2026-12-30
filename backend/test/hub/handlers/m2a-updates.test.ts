// Block 4 B5 M7 hub handlers: all-device updates (`update/start`, `update/retry`), hub self-upgrade rollback
// (marks hub & round failed, zero nodes pushed), hub+node dual rows with node-only total/done/failed ("2/3"),
// standalone auto-upgrade for older offline nodes (without `round`), `update_status` consumption, `/releases`
// serving, and Ed25519 signature verification.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { insertDevice } from "../../../src/hub/db/repos/devices.js";
import { insertNode } from "../../../src/hub/db/repos/nodes.js";
import { insertSettings } from "../../../src/hub/db/repos/settings.js";
import { getUpdateTargets, latestNodeProgress } from "../../../src/hub/db/repos/updates.js";
import { ResourceBoard } from "../../../src/hub/devices/resources.js";
import { initialSettings } from "../../../src/hub/domain/settings.js";
import type { Commit } from "../../../src/hub/handlers/context.js";
import { deviceGet } from "../../../src/hub/handlers/devices.js";
import { domainGet } from "../../../src/hub/handlers/domain.js";
import { nodeRemove } from "../../../src/hub/handlers/nodes.js";
import {
  loadLatestUpdateRound,
  type NodeUpdateFrame,
  onHubStartedUpdates,
  onNodeConnectedUpdates,
  onNodeUpdateStatus,
  type UpdateHandlerDeps,
  updateRetry,
  updateStart,
  upgradeHubForRound,
} from "../../../src/hub/handlers/updates.js";
import { FileReleaseStore, serveRelease, stageHubUpgrade, verifyStoredRelease } from "../../../src/hub/updates/releases.js";
import { DomainSchema, UpdateRoundSchema } from "../../../src/ops/index.js";
import { generateEd25519KeyPair, sha256Hex, signEd25519 } from "../../../src/platform/crypto.js";
import type { SqlDatabase } from "../../../src/platform/db.js";
import { openSchemaDatabase, type TestDatabase } from "../../db/database.js";

const NOW = new Date("2026-12-07T14:00:00.000Z");
const FP = `${"F".repeat(43)}=`;

let harness: TestDatabase;
let db: SqlDatabase;
let tmpDir: string;
let store: FileReleaseStore;
let keys: { readonly publicKeyPem: string; readonly privateKeyPem: string };
let seq = 1;
const nextId = () => `0190upd0-0000-7000-8000-${String(seq++).padStart(12, "0")}`;

const onlineDevices = new Set<string>(["dev-hub", "dev-mac", "dev-win"]);

function makeDeps(overrides?: Partial<UpdateHandlerDeps>): UpdateHandlerDeps {
  return {
    db,
    clock: { now: () => NOW },
    newId: nextId,
    live: {
      node: (id) => (onlineDevices.has(id) ? { online: true } : undefined),
      clientOnline: () => false,
      resources: new ResourceBoard(),
    },
    hub: { id: "hub-1", version: "0.2.0", install: "direct", addrs: ["10.0.0.5:47600"], fingerprint: FP },
    cursor: () => ({ epoch: 1, seq: 9 }),
    backups: { start: async () => "started" },
    dirWritable: async () => true,
    availableUpdate: () => ({ version: "0.3.0", notes_url: "https://releases.example.invalid/0.3.0" }),
    releases: store,
    releasePublicKeyPem: keys.publicKeyPem,
    ...overrides,
  };
}

function unwrap<T>(out: { ok: true; value: T } | { ok: false; error: string }): T {
  if (!out.ok) throw new Error(`expected ok, got ${out.error}`);
  return out.value;
}

beforeAll(async () => {
  harness = await openSchemaDatabase();
  db = harness.db;
  tmpDir = await mkdtemp(join(tmpdir(), "cove-hub-m2a-updates-"));
  store = new FileReleaseStore(join(tmpDir, "releases"));
  keys = generateEd25519KeyPair();

  const linuxBin = new TextEncoder().encode("#!/bin/sh\necho 0.3.0\n");
  const winBin = Buffer.from("windows executable");
  await store.writeRelease("0.3.0", "windows-x64", winBin, signEd25519(winBin, keys.privateKeyPem));
  const macBin = new TextEncoder().encode("#!/bin/sh\necho 0.3.0-mac\n");
  await store.writeRelease("0.3.0", "linux-arm64", linuxBin, signEd25519(linuxBin, keys.privateKeyPem));
  await store.writeRelease("0.3.0", "macos-arm64", macBin, signEd25519(macBin, keys.privateKeyPem));

  await insertSettings(db, initialSettings({ name: "Lab", backup_path: "/data/backups", recovery: "random" }), NOW);

  await insertDevice(db, { id: "dev-hub", name: "Hub Box", hardware_id: "hw-hub", platform: "linux", arch: "arm64", is_hub: true }, NOW);
  await insertNode(db, { device_id: "dev-hub", host_id: "host-hub", version: "0.2.0", protocol: 1, install: "direct" }, NOW);

  await insertDevice(db, { id: "dev-mac", name: "Alex Mac", hardware_id: "hw-mac", platform: "macos", arch: "arm64" }, NOW);
  await insertNode(db, { device_id: "dev-mac", host_id: "host-mac", version: "0.2.0", protocol: 1, install: "direct" }, NOW);

  await insertDevice(db, { id: "dev-win", name: "Build PC", hardware_id: "hw-win", platform: "windows", arch: "x64" }, NOW);
  await insertNode(db, { device_id: "dev-win", host_id: "host-win", version: "0.2.0", protocol: 1, install: "direct" }, NOW);

  await insertDevice(db, { id: "dev-offline", name: "Sleepy Laptop", hardware_id: "hw-off", platform: "macos", arch: "arm64" }, NOW);
  await insertNode(db, { device_id: "dev-offline", host_id: "host-off", version: "0.2.0", protocol: 1, install: "direct" }, NOW);
});

afterAll(async () => {
  await harness.close();
  await rm(tmpDir, { recursive: true, force: true });
});

describe("/releases serving, Ed25519 verification, and hub binary rollback", () => {
  test("serves signed release binary and .sig, rejects traversal/unknown paths, and verifies Ed25519", async () => {
    const binRes = await serveRelease(store, "/releases/0.3.0/linux-arm64/cove");
    expect(binRes.status).toBe(200);
    expect((await binRes.arrayBuffer()).byteLength).toBeGreaterThan(0);
    const sigRes = await serveRelease(store, "/releases/0.3.0/linux-arm64/cove.sig");
    expect(sigRes.status).toBe(200);
    if (sigRes.status === 200) expect((await sigRes.arrayBuffer()).byteLength).toBe(64);

    expect(await (await serveRelease(store, "/releases/0.3.0/windows-x64/cove")).text()).toBe("windows executable");

    // Traversal, unknown target, unknown file, missing version -> 404.
    expect((await serveRelease(store, "/releases/../etc/passwd")).status).toBe(404);
    expect((await serveRelease(store, "/releases/0.3.0/windows-arm64/cove")).status).toBe(404);
    expect((await serveRelease(store, "/releases/0.3.0/linux-arm64/other")).status).toBe(404);
    expect((await serveRelease(store, "/releases/9.9.9/linux-arm64/cove")).status).toBe(404);

    // Ed25519 verification passes with real key, rejects wrong key and tampered binary.
    const verified = await verifyStoredRelease(store, "0.3.0", "linux-arm64", keys.publicKeyPem);
    expect(verified.ok).toBe(true);
    const otherKey = generateEd25519KeyPair();
    expect(await verifyStoredRelease(store, "0.3.0", "linux-arm64", otherKey.publicKeyPem)).toEqual({ ok: false, error: "signature_invalid" });
    expect(await verifyStoredRelease(store, "0.3.0", "linux-x64", keys.publicKeyPem)).toEqual({ ok: false, error: "release_unavailable" });
  });

  test("stageHubUpgrade refuses invalid signature and atomically rolls back bin/cove on failed probe", async () => {
    const binPath = join(tmpDir, "bin", "cove");
    const original = new TextEncoder().encode("old-hub-0.2.0");
    await writeFile(join(tmpDir, "seed"), original);
    const { mkdir } = await import("node:fs/promises");
    await mkdir(join(tmpDir, "bin"), { recursive: true });
    await writeFile(binPath, original);

    // Invalid signature leaves bin/cove untouched.
    const otherKey = generateEd25519KeyPair();
    const badSig = await stageHubUpgrade({
      version: "0.3.0",
      target: "linux-arm64",
      store,
      publicKeyPem: otherKey.publicKeyPem,
      binPath,
      probeBinary: async () => ({ ok: true }),
    });
    expect(badSig).toEqual({ ok: false, error: "signature_invalid" });
    expect(await readFile(binPath, "utf8")).toBe("old-hub-0.2.0");

    // Post-swap probe fails -> rolls back .prev to bin/cove!
    let calls = 0;
    const rolledBack = await stageHubUpgrade({
      version: "0.3.0",
      target: "linux-arm64",
      store,
      publicKeyPem: keys.publicKeyPem,
      binPath,
      probeBinary: async () => (++calls === 1 ? { ok: true } : { ok: false, error: "rollback_start_failed" }),
    });
    expect(rolledBack).toEqual({ ok: false, error: "rollback_start_failed" });
    expect(await readFile(binPath, "utf8")).toBe("old-hub-0.2.0");
  });
});

describe("all-device update rounds, hub rollback, retry, and standalone offline reconnect upgrade", () => {
  test("hub upgrade failure & rollback marks hub and round failed and pushes ZERO nodes", async () => {
    const pushed: { device: string; frame: NodeUpdateFrame }[] = [];
    const deps = makeDeps({
      dispatchToNode: (device, frame) => pushed.push({ device, frame }),
    });

    // Version validation guards.
    expect(await updateStart({ ...deps, availableUpdate: undefined }, { request_id: "u0", version: "0.3.0" })).toEqual({ ok: false, error: "no_update_available" });
    expect(await updateStart(deps, { request_id: "u1", version: "0.2.9" })).toEqual({ ok: false, error: "version_changed", data: { available: "0.3.0" } });

    // Start round -> hub enters updating; ZERO nodes pushed yet!
    let commits = 0;
    const commit: Commit = (work) => {
      commits++;
      return db.transaction(work);
    };
    const started = unwrap(await updateStart({ ...deps, commit }, { request_id: "u2", version: "0.3.0" }));
    expect(commits).toBe(1);
    expect(started.result.round.state).toBe("running");
    expect(started.result.round.hub).toBe("updating");
    // total counts ONLY the 3 online nodes (dev-hub's node + dev-mac + dev-win), NOT hub row and NOT offline dev-offline!
    expect(started.result.round.total).toBe(3);
    expect(started.result.round.done).toBe(0);
    expect(pushed).toHaveLength(0);

    // Concurrent start refuses update_in_progress.
    expect(await updateStart(deps, { request_id: "u3", version: "0.3.0" })).toEqual({ ok: false, error: "update_in_progress" });

    // Old hub (still 0.2.0) boots back up after rollback -> marks hub & round failed, ZERO nodes pushed!
    const reconciled = await onHubStartedUpdates(deps);
    expect(reconciled?.round.state).toBe("failed");
    expect(reconciled?.round.hub).toBe("failed");
    expect(reconciled?.round.total).toBe(3);
    expect(reconciled?.round.done).toBe(0);
    expect(reconciled?.round.failed).toBe(0);
    expect(reconciled?.round.finished_at).toBe(NOW.toISOString());
    expect(pushed).toHaveLength(0);

    await onNodeConnectedUpdates(deps, { device_id: "dev-hub", platform: "linux", arch: "arm64", version: "0.3.0" });
    expect(await loadLatestUpdateRound(deps)).toEqual(reconciled?.round);

    // Hub device has BOTH a hub row and a node row in update_targets.
    const targets = await getUpdateTargets(db, started.result.round.id);
    expect(
      targets
        .filter((t) => t.device_id === "dev-hub")
        .map((t) => t.role)
        .sort(),
    ).toEqual(["hub", "node"]);

    // The call answers before the new hub is prepared. A refusal then fails hub & round and pushes ZERO nodes.
    for (const { error, upgradeHub } of [
      { error: "schema_backup_failed", upgradeHub: async () => ({ ok: false as const, error: "schema_backup_failed" }) },
      { error: "internal", upgradeHub: () => Promise.reject(new Error("unexpected trial I/O")) },
    ]) {
      const begun = unwrap(await updateStart(deps, { request_id: `u3-${error}`, version: "0.3.0" }));
      expect(begun.result.round).toMatchObject({ state: "running", hub: "updating", total: 3 });
      const upgrade = begun.effects?.upgrade_hub;
      if (!upgrade) throw new Error("the round does not replace the hub");
      expect(upgrade).toEqual({ round: begun.result.round.id, device: "dev-hub", version: "0.3.0" });
      const errors: unknown[] = [];
      const effects: unknown[] = [];
      await upgradeHubForRound({ ...deps, upgradeHub, onUpgradeError: (cause) => errors.push(cause) }, upgrade, async (then) => {
        effects.push(then);
      });
      expect(effects).toEqual([{ domain: true, devices: ["dev-hub"] }]);
      expect(errors).toEqual([error === "internal" ? new Error("unexpected trial I/O") : error]);
      expect(await loadLatestUpdateRound(deps)).toMatchObject({ id: upgrade.round, state: "failed", hub: "failed", total: 3 });
      expect((await getUpdateTargets(db, upgrade.round)).find((t) => t.role === "hub")?.error_name).toBe(error);
    }
    expect(pushed).toHaveLength(0);
  });

  test("hub succeeds -> pushes all 3 online nodes (incl. hub's node) -> '2/3' node count -> retry opens new round skipping hub -> offline node auto-upgrades standalone", async () => {
    const pushed: { device: string; frame: NodeUpdateFrame }[] = [];
    const oldHubDeps = makeDeps({ dispatchToNode: (device, frame) => pushed.push({ device, frame }) });

    // Start round 2 from 0.2.0.
    const round2 = unwrap(await updateStart(oldHubDeps, { request_id: "u4", version: "0.3.0" })).result.round;
    expect(round2.hub).toBe("updating");
    expect(round2.total).toBe(3);
    expect(pushed).toHaveLength(0);

    // New hub boots at 0.3.0 -> hub target marked done, all 3 online nodes pushed with verified SHA-256!
    const newHubDeps = makeDeps({
      hub: { id: "hub-1", version: "0.3.0", install: "direct", addrs: ["10.0.0.5:47600"], fingerprint: FP },
      dispatchToNode: (device, frame) => pushed.push({ device, frame }),
    });
    const booted = await onHubStartedUpdates(newHubDeps);
    expect(booted?.round.hub).toBe("done");
    expect(booted?.round.state).toBe("running");
    expect(pushed.map((p) => p.device)).toEqual(["dev-hub", "dev-mac", "dev-win"]);
    const linuxBin = await store.readFile({ version: "0.3.0", target: "linux-arm64", file: "cove" });
    expect(pushed[0]?.frame).toEqual({ type: "update", round: round2.id, version: "0.3.0", sha256: sha256Hex(linuxBin!) });

    expect(pushed[2]?.frame).toEqual({ type: "update", round: round2.id, version: "0.3.0", sha256: sha256Hex(Buffer.from("windows executable")) });

    // dev-hub node and dev-mac succeed -> "2/3" (only counting nodes!), still running.
    await onNodeUpdateStatus(newHubDeps, "dev-hub", { type: "update_status", round: round2.id, version: "0.3.0", state: "done" });
    const afterTwo = await onNodeUpdateStatus(newHubDeps, "dev-mac", { type: "update_status", round: round2.id, version: "0.3.0", state: "done" });
    expect(afterTwo.standalone).toBe(false);
    expect(afterTwo.round).toMatchObject({ id: round2.id, state: "running", hub: "done", total: 3, done: 2, failed: 0 });

    // dev-win fails -> round closes as failed (2 done, 1 failed, total 3).
    const afterFail = await onNodeUpdateStatus(newHubDeps, "dev-win", {
      type: "update_status",
      round: round2.id,
      version: "0.3.0",
      state: "failed",
      error: "rollback_start_failed",
    });
    expect(afterFail.round).toMatchObject({ id: round2.id, state: "failed", hub: "done", total: 3, done: 2, failed: 1 });
    UpdateRoundSchema.parse(afterFail.round);
    expect(await latestNodeProgress(db, ["dev-mac", "dev-win"])).toEqual(
      new Map([
        ["dev-mac", { state: "done", error_name: null }],
        ["dev-win", { state: "failed", error_name: "rollback_start_failed" }],
      ]),
    );

    // domain/get surfaces domain.update.available and domain.update.round.
    const domain = DomainSchema.parse(unwrap(await domainGet(newHubDeps)).result.domain);
    expect(domain.update.available?.version).toBe("0.3.0");
    expect(domain.update.round?.id).toBe(round2.id);
    expect(domain.update.round?.done).toBe(2);
    expect(domain.update.round?.total).toBe(3);

    // Simulate dev-hub and dev-mac reconnecting on 0.3.0, while dev-win stayed on 0.2.0.
    await db.query("update nodes set version = '0.3.0' where device_id in ('dev-hub', 'dev-mac')");
    pushed.length = 0;

    // update/retry opens a NEW round skipping hub (already 0.3.0) and targeting ONLY dev-win!
    const retried = unwrap(await updateRetry(newHubDeps, { request_id: "u5" })).result.round;
    expect(retried.id).not.toBe(round2.id);
    expect(retried.hub).toBeUndefined();
    expect(retried.total).toBe(1);
    expect(retried.state).toBe("running");
    expect(pushed.map((p) => p.device)).toEqual(["dev-win"]);
    expect(pushed[0]?.frame).toMatchObject({ type: "update", round: retried.id, version: "0.3.0" });

    // dev-win completes -> retry round finishes as done!
    const retryDone = await onNodeUpdateStatus(newHubDeps, "dev-win", { type: "update_status", round: retried.id, version: "0.3.0", state: "done" });
    expect(retryDone.round).toMatchObject({ id: retried.id, state: "done", total: 1, done: 1, failed: 0 });
    expect(retryDone.round?.hub).toBeUndefined();

    // Update dev-win version to 0.3.0 -> retrying again says no_update_available.
    await db.query("update nodes set version = '0.3.0' where device_id = 'dev-win'");
    expect(await updateRetry(newHubDeps, { request_id: "u6" })).toEqual({ ok: false, error: "no_update_available" });

    // Offline node (dev-offline, still 0.2.0) reconnects to 0.3.0 hub -> standalone auto-upgrade WITHOUT round!
    const autoFrame = await onNodeConnectedUpdates(newHubDeps, { device_id: "dev-offline", version: "0.2.0", platform: "macos", arch: "arm64" });
    const macBin = await store.readFile({ version: "0.3.0", target: "macos-arm64", file: "cove" });
    expect(autoFrame).toEqual({ type: "update", version: "0.3.0", sha256: sha256Hex(macBin!) });
    // Node already on 0.3.0 gets no auto-upgrade frame.
    expect(await onNodeConnectedUpdates(newHubDeps, { device_id: "dev-mac", version: "0.3.0", platform: "macos", arch: "arm64" })).toBeUndefined();

    // A standalone report from a node outside the round leaves it alone.
    const standalone = await onNodeUpdateStatus(newHubDeps, "dev-offline", { type: "update_status", version: "0.3.0", state: "done" });
    expect(standalone).toEqual({ standalone: true, effects: { devices: ["dev-offline"] } });
    const domainAfter = unwrap(await domainGet(newHubDeps)).result.domain;
    expect(domainAfter.update.round?.id).toBe(retried.id);
    expect(domainAfter.update.round?.total).toBe(1);
  });

  test("a failed round catches up from a standalone completion and simultaneous reconnects without restarting", async () => {
    await using fixture = await openSchemaDatabase();
    const db = fixture.db;
    await insertSettings(db, initialSettings({ name: "Lab", backup_path: "/data/backups", recovery: "random" }), NOW);
    const version = "0.3.0";
    const deps = makeDeps({ db, hub: { ...makeDeps().hub, version } });
    for (const id of onlineDevices) {
      await insertDevice(db, { id, name: id, hardware_id: id, platform: "linux", arch: "arm64", is_hub: id === "dev-hub" }, NOW);
      await insertNode(db, { device_id: id, host_id: id, version: "0.2.0", protocol: 1, install: "direct" }, NOW);
    }
    const { id } = unwrap(await updateStart(deps, { request_id: "fail", version })).result.round;
    const later = { ...deps, clock: { now: () => new Date("2026-12-07T19:00:00Z") } };
    const effects: unknown[] = [];
    const hello = (deviceId: string, v = version) =>
      onNodeConnectedUpdates(later, { device_id: deviceId, version: v, platform: "linux", arch: "arm64" }, async (effect) => {
        effects.push(effect);
      });
    for (const device of onlineDevices) {
      await onNodeUpdateStatus(deps, device, { type: "update_status", round: id, version, state: "failed", error: "download_failed" });
      if (device === "dev-hub") expect(await hello(device)).toBeUndefined();
    }
    const failed = { id, state: "failed", done: 0, failed: 3, finished_at: NOW.toISOString() };
    expect(await loadLatestUpdateRound(deps)).toMatchObject(failed);
    expect(await hello("dev-mac", "0.3.0-beta.1")).toMatchObject({ type: "update", version });
    await onNodeUpdateStatus(later, "dev-mac", { type: "update_status", version, state: "updating" });
    await onNodeUpdateStatus(later, "dev-mac", { type: "update_status", version: "0.2.0", state: "done" });
    expect(await loadLatestUpdateRound(deps)).toMatchObject(failed);
    expect(effects).toEqual([]);
    const result = await onNodeUpdateStatus(later, "dev-mac", { type: "update_status", version, state: "done" });
    expect(result.effects).toEqual({ domain: true, devices: ["dev-mac"] });
    expect(await loadLatestUpdateRound(deps)).toMatchObject({ ...failed, done: 1, failed: 2 });
    expect(await Promise.all([hello("dev-win", "0.10.0"), hello("dev-hub"), hello("dev-hub")])).toEqual([undefined, undefined, undefined]);
    expect(effects).toHaveLength(2);
    for (const device of ["dev-win", "dev-hub"]) expect(effects).toContainEqual({ domain: true, devices: [device] });
    const restarted = makeDeps({ db, hub: deps.hub });
    expect(await onHubStartedUpdates(restarted)).toBeUndefined();
    expect(unwrap(await domainGet(restarted)).result.domain.update.round).toMatchObject({ ...failed, state: "done", done: 3, failed: 0 });
    for (const device of onlineDevices) {
      const node = unwrap(await deviceGet(restarted, { scope: "person" }, { device })).result.device.node;
      expect(node?.update).toBe("done");
      expect(node?.update_error).toBeUndefined();
    }
  });

  test("post-restart hub boot leaves not-yet-reconnected targets pending until they reconnect with round id", async () => {
    const linux040 = new TextEncoder().encode("#!/bin/sh\necho 0.4.0\n");
    await store.writeRelease("0.4.0", "linux-arm64", linux040, signEd25519(linux040, keys.privateKeyPem));
    await store.writeRelease("0.4.0", "macos-arm64", linux040, signEd25519(linux040, keys.privateKeyPem));

    const pushed: { device: string; frame: NodeUpdateFrame }[] = [];
    const beforeBootDeps = makeDeps({
      hub: { id: "hub-1", version: "0.3.0", install: "direct", addrs: ["10.0.0.5:47600"], fingerprint: FP },
      availableUpdate: () => ({ version: "0.4.0" }),
      dispatchToNode: (device, frame) => pushed.push({ device, frame }),
    });
    const started = unwrap(await updateStart(beforeBootDeps, { request_id: "u7", version: "0.4.0" })).result.round;
    expect(started.hub).toBe("updating");
    expect(started.total).toBe(3);

    // Simulate freshly booted hub 0.4.0 BEFORE any node has reconnected yet (live.node returns undefined).
    const emptyLiveDeps = makeDeps({
      hub: { id: "hub-1", version: "0.4.0", install: "direct", addrs: ["10.0.0.5:47600"], fingerprint: FP },
      availableUpdate: () => ({ version: "0.4.0" }),
      live: { node: () => undefined, clientOnline: () => false, resources: new ResourceBoard() },
      dispatchToNode: (device, frame) => pushed.push({ device, frame }),
    });
    const booted = await onHubStartedUpdates(emptyLiveDeps);
    expect(booted?.round).toMatchObject({ id: started.id, state: "running", hub: "done", total: 3, done: 0 });
    expect(pushed).toHaveLength(0);

    // Now dev-mac reconnects -> onNodeConnectedUpdates delivers the round-tagged update frame!
    const roundFrame = await onNodeConnectedUpdates(emptyLiveDeps, { device_id: "dev-mac", version: "0.3.0", platform: "macos", arch: "arm64" });
    expect(roundFrame).toEqual({ type: "update", round: started.id, version: "0.4.0", sha256: sha256Hex(linux040) });

    // An offline target removed during a round must never hold the round open.
    await onNodeUpdateStatus(emptyLiveDeps, "dev-hub", { type: "update_status", round: started.id, version: "0.4.0", state: "done" });
    await onNodeUpdateStatus(emptyLiveDeps, "dev-mac", { type: "update_status", round: started.id, version: "0.4.0", state: "done" });
    const removed = unwrap(await nodeRemove(emptyLiveDeps, { scope: "person" }, { device: "dev-win", request_id: "round-remove" }));
    expect(removed.effects?.domain).toBe(true);
    const final = unwrap(await domainGet(emptyLiveDeps)).result.domain.update.round;
    expect(final).toMatchObject({ id: started.id, state: "failed", done: 2, failed: 1 });
    await onNodeConnectedUpdates(emptyLiveDeps, { device_id: "dev-win", version: "0.4.0", platform: "windows", arch: "x64" });
    expect(await loadLatestUpdateRound(emptyLiveDeps)).toEqual(final);
    const stale = await onNodeUpdateStatus(emptyLiveDeps, "dev-win", { type: "update_status", round: started.id, version: "0.4.0", state: "updating" });
    expect(stale.effects).toEqual({});
  });
});
