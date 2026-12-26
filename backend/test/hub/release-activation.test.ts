// Exercise the signed catalog and the launcher's real child IPC using fixture executables.
import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { superviseHub } from "../../src/hub/boot/command.js";
import { prepareTrial } from "../../src/hub/updates/activation.js";
import { ReleaseCatalog } from "../../src/hub/updates/catalog.js";
import { FileReleaseStore } from "../../src/hub/updates/releases.js";
import { generateEd25519KeyPair, signEd25519 } from "../../src/platform/crypto.js";
import type { WorkerPhase } from "../../src/platform/hub-worker.js";
import { createBunCommandRunner } from "../../src/platform/process.js";
import { HUB_UPDATE_HEALTH_MS, HUB_UPDATE_PREPARATION_MS } from "../../src/shared/constants.js";
import type { ReleaseTarget } from "../../src/shared/release.js";
import { FakeClock, FakeScheduler } from "../node/helpers.js";

const hubTarget = "linux-x64";

test("a catalog advertises complete hub targets, keeps immutable releases, and rejects a whole invalid import", async () => {
  const root = await mkdtemp(join(tmpdir(), "cove-catalog-"));
  try {
    const bundle = join(root, "bundle");
    const cached = join(root, "cached");
    const source = new FileReleaseStore(bundle);
    const key = generateEd25519KeyPair();
    const bytes = Buffer.from("signed executable");
    const signature = signEd25519(bytes, key.privateKeyPem);
    const catalog = new ReleaseCatalog(cached, key.publicKeyPem, hubTarget);
    await catalog.load();
    async function supply(version: string, target: ReleaseTarget) {
      await source.writeRelease(version, target, bytes, signature);
      return catalog.importBundle(join(bundle, version));
    }
    expect(await supply("1.1.0", hubTarget)).toBe("1.1.0");
    expect(await supply("1.2.0", "macos-arm64")).toBe("1.2.0");
    expect(await supply("1.2.0", "windows-x64")).toBe("1.2.0");
    expect(await catalog.has("1.2.0", "windows-x64")).toBe(true);
    expect(catalog.available("1.0.0")).toEqual({ version: "1.1.0" });
    expect(catalog.available("1.1.0")).toBeUndefined();

    const afterRestart = new ReleaseCatalog(cached, key.publicKeyPem, hubTarget);
    await afterRestart.load();
    expect(afterRestart.available("1.0.0")).toEqual({ version: "1.1.0" });
    await source.writeRelease("1.2.0", hubTarget, bytes, Buffer.alloc(64));
    expect(await catalog.importBundle(join(bundle, "1.2.0"))).toBeUndefined();
    expect(await catalog.store.readFile({ version: "1.2.0", target: hubTarget, file: "cove" })).toBeUndefined();
    expect(await supply("1.2.0", hubTarget)).toBe("1.2.0");
    expect(catalog.available("1.1.0")).toEqual({ version: "1.2.0" });

    const changed = Buffer.from("different signed executable");
    await source.writeRelease("1.2.0", hubTarget, changed, signEd25519(changed, key.privateKeyPem));
    expect(await catalog.importBundle(join(bundle, "1.2.0"))).toBeUndefined();
    expect(await catalog.store.readFile({ version: "1.2.0", target: hubTarget, file: "cove" })).toEqual(bytes);
    expect(await catalog.importBundle(join(bundle, "1.3.0"))).toBeUndefined();
    const loop = join(bundle, "1.4.0");
    await symlink(loop, loop);
    await expect(catalog.importBundle(loop)).rejects.toMatchObject({ code: "ELOOP" });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

function worker(version: string, ready: string, trace: string, stall?: WorkerPhase) {
  return Buffer.from(`#!/usr/bin/env bun
import { appendFileSync } from "node:fs";
if (process.argv[2] === "version") {
  console.log(${JSON.stringify(version)});
} else {
  const record = (state) => appendFileSync(${JSON.stringify(trace)}, [process.argv[3], ${JSON.stringify(version)}, state].join(" ") + "\\n");
  record("started");
  process.once("message", (reply) => {
    if (reply.accepted !== true) process.exit(1);
    record("accepted");
    process.exit(0);
  });
  const stall = ${JSON.stringify(stall ?? null)};
  if (process.argv[3] === "trial") {
    process.send({ phase: "preparing" });
    if (stall !== "preparing") process.send({ phase: "prepared" });
  }
  if (!stall) process.send({ ready: ${JSON.stringify(ready)} });
}
`);
}

test("the launcher promotes a ready candidate, and resumes the active binary after rejecting the next trial", async () => {
  const root = await mkdtemp(join(tmpdir(), "cove-launcher-"));
  try {
    const bin = join(root, "bin");
    const trace = join(root, "workers");
    const active = join(bin, "cove");
    const source = new FileReleaseStore(join(root, "feed"));
    const key = generateEd25519KeyPair();
    const old = worker("1.0.0", "1.0.0", trace);
    const good = worker("1.1.0", "1.1.0", trace);
    await mkdir(bin);
    await writeFile(active, old, { mode: 0o755 });
    async function trial(version: string, bytes: Buffer<ArrayBuffer>) {
      await source.writeRelease(version, hubTarget, bytes, signEd25519(bytes, key.privateKeyPem));
      const staged = await prepareTrial({ bin, store: source, publicKeyPem: key.publicKeyPem, version, target: hubTarget, runner: createBunCommandRunner() });
      expect(staged.ok).toBe(true);
      expect(await readFile(join(bin, "trial", "cove"))).toEqual(bytes);
      const exit = await superviseHub(root, [active], [], Promise.withResolvers<void>().promise, new FakeScheduler(new FakeClock()));
      expect(exit).toBe(0);
      expect(await readdir(bin)).not.toContain("trial");
    }
    await trial("1.1.0", good);
    expect(await readFile(active)).toEqual(good);
    expect(await readFile(`${active}.prev`)).toEqual(old);
    await trial("1.2.0", worker("1.2.0", "unexpected", trace));
    expect(await readFile(active)).toEqual(good);
    expect(await readFile(`${active}.prev`)).toEqual(old);
    expect((await readFile(trace, "utf8")).trim().split("\n")).toEqual(["trial 1.1.0 started", "trial 1.1.0 accepted", "trial 1.2.0 started", "serve 1.1.0 started", "serve 1.1.0 accepted"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the new program migrates before it becomes the trial, and a failure or a stop in the middle leaves the old one", async () => {
  await using cleanup = new AsyncDisposableStack();
  const root = await mkdtemp(join(tmpdir(), "cove-online-"));
  cleanup.defer(() => rm(root, { recursive: true, force: true }));
  const bin = join(root, "bin");
  const trace = join(root, "workers");
  const active = join(bin, "cove");
  const source = new FileReleaseStore(join(root, "feed"));
  const key = generateEd25519KeyPair();
  const next = worker("1.1.0", "1.1.0", trace);
  await mkdir(bin);
  await writeFile(active, worker("1.0.0", "1.0.0", trace), { mode: 0o755 });
  await source.writeRelease("1.1.0", hubTarget, next, signEd25519(next, key.privateKeyPem));
  const prepare = (migrate: (program: string) => Promise<{ ok: true } | { ok: false; error: string }>) =>
    prepareTrial({ bin, store: source, publicKeyPem: key.publicKeyPem, version: "1.1.0", target: hubTarget, runner: createBunCommandRunner(), migrate });

  const seen: string[][] = [];
  const refused = await prepare(async (program) => {
    expect(await readFile(program)).toEqual(next);
    seen.push((await readdir(bin)).sort());
    return { ok: false, error: "schema_backup_failed" };
  });
  expect(refused).toEqual({ ok: false, error: "schema_backup_failed" });
  expect(seen).toEqual([[expect.stringMatching(/^\.staging-/), "cove"]]);
  expect(await readdir(bin)).toEqual(["cove"]);

  // Killed while the new program migrated.
  await mkdir(join(bin, ".staging-left"));
  await writeFile(join(bin, ".staging-left", "cove"), next);
  const start = () => superviseHub(root, [active], [], Promise.withResolvers<void>().promise, new FakeScheduler(new FakeClock()));
  expect(await start()).toBe(0);
  expect(await readdir(bin)).toEqual(["cove"]);

  expect(await prepare(async () => ({ ok: true }))).toMatchObject({ ok: true });
  expect(await start()).toBe(0);
  expect((await readFile(trace, "utf8")).trim().split("\n")).toEqual(["serve 1.0.0 started", "serve 1.0.0 accepted", "trial 1.1.0 started", "trial 1.1.0 accepted"]);
});

for (const stall of ["preparing", "prepared"] as const) {
  test(`a trial stalled at ${stall} is killed at the phase deadline and the previous executable takes over`, async () => {
    await using cleanup = new AsyncDisposableStack();
    const root = await mkdtemp(join(tmpdir(), "cove-trial-deadline-"));
    cleanup.defer(() => rm(root, { recursive: true, force: true }));
    const bin = join(root, "bin");
    const trace = join(root, "workers");
    const active = join(bin, "cove");
    const candidate = join(bin, "trial");
    await mkdir(candidate, { recursive: true });
    await writeFile(active, worker("1.0.0", "1.0.0", trace), { mode: 0o755 });
    await writeFile(join(candidate, "cove"), worker("1.1.0", "1.1.0", trace, stall), { mode: 0o755 });
    await writeFile(join(candidate, "version"), "1.1.0");

    const scheduler = new FakeScheduler(new FakeClock());
    const schedule = scheduler.scheduleOnce.bind(scheduler);
    const armed = Promise.withResolvers<void>();
    const limits: number[] = [];
    scheduler.scheduleOnce = (fn, delay) => {
      const timer = schedule(fn, delay);
      limits.push(delay);
      // Let preparation consume more than a full health window before the next IPC message.
      if (stall === "prepared" && delay === HUB_UPDATE_PREPARATION_MS) scheduler.clock.advance(HUB_UPDATE_HEALTH_MS + 1);
      if (limits.length === (stall === "preparing" ? 2 : 3)) armed.resolve();
      return timer;
    };
    const stop = Promise.withResolvers<void>();
    const exited = superviseHub(root, [active], [], stop.promise, scheduler);
    cleanup.defer(async () => {
      stop.resolve();
      await exited;
    });
    await Promise.race([armed.promise, exited]);
    const expected = [HUB_UPDATE_HEALTH_MS, HUB_UPDATE_PREPARATION_MS];
    if (stall === "prepared") expected.push(HUB_UPDATE_HEALTH_MS);
    expect(limits).toEqual(expected);
    if (stall === "preparing") {
      await scheduler.advanceBy(HUB_UPDATE_HEALTH_MS);
      expect(scheduler.pendingCount()).toBe(1);
      await scheduler.advanceBy(HUB_UPDATE_PREPARATION_MS - HUB_UPDATE_HEALTH_MS - 1);
    } else await scheduler.advanceBy(HUB_UPDATE_HEALTH_MS - 1);
    expect(scheduler.pendingCount()).toBe(1);
    expect(await readdir(bin)).toContain("trial");
    await scheduler.advanceBy(1);
    expect(await exited).toBe(0);
    expect(scheduler.pendingCount()).toBe(0);
    expect(await readdir(bin)).not.toContain("trial");
    expect((await readFile(trace, "utf8")).trim().split("\n")).toEqual(["trial 1.1.0 started", "serve 1.0.0 started", "serve 1.0.0 accepted"]);
  });
}
