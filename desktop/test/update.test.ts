import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { AppUpdater, type UpdaterOptions } from "../src/main/update";
import { openUpdateFeed } from "../src/main/update-feed";
import { afterDownload, selectUpdate, type UpdateSource, updateState } from "../src/main/update-state";
import { createPreviewUpdate } from "../src/renderer/src/platform/preview-update";
import type { UpdateState } from "../src/shared/bridge";
import { FakeAutoUpdater, FakeClock, FP, HUB, info, OTHER_FP } from "./hub-fakes";
import { makeCert, TestHub } from "./hub-server";

const version = "0.10.0";
const bytes = Buffer.from("signed archive");
const release = { version, size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"), target: "macos-arm64" } as const;
const offer = info({ hub_version: version, latest_client: { desktop: release } });
const mandatory = info({ ...offer, min_client: { desktop: version, ios: "0.1.0" } });
const cert = makeCert();
const path = `/releases/${version}/macos-arm64/Cove.zip`;
const hub = new TestHub(cert, { update: { path, bytes } });
const target = () => ({ addr: hub.addr, fingerprint: cert.fingerprint });
beforeAll(() => hub.start());
afterAll(() => hub.stop());

test("newest compatible package wins, the current hub breaks ties and any hub may require an update", () => {
  const source = (hubId: string, v: string, required = false): UpdateSource => ({ hubId, target: { addr: hubId, fingerprint: FP }, release: { ...release, version: v }, required });
  const a = source("a", "0.9.0", true);
  const b = source("b", version);
  const c = source("c", version);
  const selected = selectUpdate("0.8.0", true, [a, b, c], "a");
  expect(selected.offer?.target).toEqual(b.target);
  expect(updateState(selected)).toEqual({ kind: "available", version, required: true });
  expect(selectUpdate("0.8.0", true, [a, b, c], "c").offer?.target).toEqual(c.target);
  expect(updateState(selectUpdate(version, true, [a, b]))).toEqual({ kind: "none", required: true });
  expect(updateState(selectUpdate("0.8.0", false, [a, b]))).toEqual({ kind: "none", required: false });
  expect(updateState(selectUpdate("0.8.0", true, [b]))).toEqual({ kind: "available", version, required: false });
});

test("both the byte count and digest must match before preparation", () => {
  expect(afterDownload(release, bytes.length, release.sha256, false)).toEqual({ kind: "preparing", required: false });
  for (const [size, digest] of [
    [0, release.sha256],
    [bytes.length + 1, release.sha256],
    [bytes.length, "0".repeat(64)],
  ] as const) {
    expect(afterDownload(release, size, digest, true)).toEqual({ kind: "failed", reason: "integrity", required: true });
  }
});

async function fixture(options: Partial<UpdaterOptions> = {}) {
  const userData = await mkdtemp(join(tmpdir(), "cove-update-"));
  const states: UpdateState[] = [];
  const native = new FakeAutoUpdater();
  const clock = new FakeClock();
  const app = new AppUpdater({
    enabled: true,
    installed: "0.1.0",
    userData,
    executable: join(userData, "Cove.app/Contents/MacOS/Cove"),
    native,
    clock,
    emit: (state) => states.push(state),
    ...options,
  });
  return {
    app,
    states,
    native,
    clock,
    userData,
    async [Symbol.asyncDispose]() {
      app.stop();
      await rm(userData, { recursive: true, force: true });
    },
  };
}

function wrongHost(url: string) {
  return new Promise<number | undefined>((resolve, reject) => {
    const req = request(url, { headers: { Host: "localhost" } }, (response) => {
      response.resume();
      resolve(response.statusCode);
    });
    req.on("error", reject);
    req.end();
  });
}

test("a feed accepts one GET at each unguessable loopback path and nothing else", async () => {
  await using f = await fixture();
  const file = join(f.userData, "Cove.zip");
  await writeFile(file, bytes);
  const feed = await openUpdateFeed(file, bytes.length);
  try {
    const url = new URL(feed.url);
    expect(url.hostname).toBe("127.0.0.1");
    expect(url.pathname).toMatch(/^\/[0-9a-f-]{36}$/);
    expect((await fetch(url.origin)).status).toBe(404);
    expect((await fetch(url, { method: "POST" })).status).toBe(404);
    expect((await fetch(`${url}/Cove.zip`)).status).toBe(404);
    expect(await wrongHost(feed.url)).toBe(404);
    const reply = await fetch(url);
    expect(await reply.json()).toEqual({ url: `${url}/Cove.zip` });
    expect((await fetch(url)).status).toBe(404);
    expect((await fetch(`${url}/other.zip`)).status).toBe(404);
    expect(await wrongHost(`${url}/Cove.zip`)).toBe(404);
    const asset = await fetch(`${url}/Cove.zip`);
    expect(asset.headers.get("content-length")).toBe(String(bytes.length));
    expect(await asset.text()).toBe(bytes.toString());
    expect((await fetch(`${url}/Cove.zip`)).status).toBe(404);
  } finally {
    feed.close();
  }
});

test("a pinned credential-free download prepares once, exposes no route, and restarts only on request", async () => {
  await using f = await fixture();
  const before = hub.requests.length;
  f.app.beginPairing()(target(), mandatory);
  expect(f.app.state).toEqual({ kind: "available", required: true, version });
  f.app.install();
  expect(f.native.installs).toBe(0);
  const ready = once(f.native, "checking");
  const transfer = f.app.start(HUB);
  await f.app.start(HUB);
  await ready;
  expect(hub.requests.slice(before)).toEqual([{ line: `GET ${path}`, authorization: undefined, body: "" }]);
  expect(f.states).toContainEqual({ kind: "downloading", required: true, version, received: bytes.length, total: bytes.length });
  expect(f.app.state).toEqual({ kind: "preparing", required: true });
  const feed = z.object({ url: z.url() }).parse(await (await fetch(f.native.url)).json());
  expect(await (await fetch(feed.url)).text()).toBe(bytes.toString());
  f.native.emit("update-downloaded");
  await transfer;
  expect(f.app.state).toEqual({ kind: "ready", version, required: true });
  expect(await readdir(join(f.userData, "updates", version))).toEqual([]);
  expect(JSON.stringify(f.states)).not.toContain(cert.fingerprint);
  expect(JSON.stringify(f.states)).not.toContain(hub.addr);
  expect(f.native.checks).toBe(1);
  expect(f.native.installs).toBe(0);
  f.app.install();
  f.app.install();
  expect(f.native.installs).toBe(1);
});

test("a bad pin sends nothing, and a mismatched size or digest deletes the download before retry", async () => {
  await using f = await fixture();
  const before = hub.requests.length;
  f.app.observe({ ...target(), fingerprint: OTHER_FP }, offer);
  await f.app.start();
  expect(f.app.state).toMatchObject({ kind: "failed", reason: "download" });
  expect(hub.requests).toHaveLength(before);
  for (const mismatch of [{ size: bytes.length + 1 }, { size: bytes.length - 1 }, { sha256: "0".repeat(64) }]) {
    f.app.observe(target(), info({ latest_client: { desktop: { ...release, ...mismatch } } }));
    await f.app.start();
    expect(f.app.state).toEqual({ kind: "failed", required: false, reason: "integrity" });
    expect(await readdir(join(f.userData, "updates", version))).toEqual([]);
  }
  expect(f.native.checks).toBe(0);
});

test("Squirrel errors are sanitized and retryable, including a read-only volume", async () => {
  await using f = await fixture();
  f.app.observe(target(), offer);
  for (const [message, reason] of [
    ["Code signature at private path", "prepare"],
    ["read-only volume", "move_to_applications"],
  ] as const) {
    const checking = once(f.native, "checking");
    const transfer = f.app.start();
    await checking;
    f.native.emit("error", new Error(message));
    await transfer;
    expect(f.app.state).toEqual({ kind: "failed", required: false, reason });
  }
  expect(f.native.checks).toBe(2);
});

test("disabled builds do not check or download and translocated apps refuse before download", async () => {
  const before = hub.requests.length;
  await using off = await fixture({ enabled: false });
  off.app.observe(target(), mandatory);
  off.app.beginPairing()(target(), mandatory);
  expect(await off.app.check()).toEqual({ kind: "none", required: false });
  await off.app.start();
  expect(existsSync(join(off.userData, "updates"))).toBe(false);
  await using moved = await fixture({ executable: "/private/tmp/AppTranslocation/Cove.app/Contents/MacOS/Cove" });
  moved.app.observe(target(), mandatory);
  await moved.app.start();
  expect(moved.states.map(({ kind }) => kind)).toEqual(["available", "failed"]);
  expect(moved.app.state).toMatchObject({ kind: "failed", reason: "move_to_applications" });
  expect(hub.requests).toHaveLength(before);
});

test("dismissing a blocked pairing restores just the paired domains and ignores a late refresh", async () => {
  const delayed = Promise.withResolvers<ReturnType<typeof info>>();
  await using f = await fixture({ info: () => delayed.promise });
  f.app.beginPairing()(target(), mandatory);
  expect(f.app.state).toEqual({ kind: "available", required: true, version });
  const check = f.app.check();
  f.app.dismissPairing();
  expect(f.app.state).toEqual({ kind: "none", required: false });
  delayed.resolve(mandatory);
  expect(await check).toEqual({ kind: "none", required: false });
  const paired = info({ ...offer, hub_id: "paired", latest_client: { desktop: { ...release, version: "0.2.0" } } });
  f.app.observe(target(), paired);
  f.app.beginPairing()(target(), mandatory);
  f.app.dismissPairing();
  expect(f.app.state).toEqual({ kind: "available", required: false, version: "0.2.0" });
  f.app.observe(target(), info({ ...paired, min_client: mandatory.min_client }));
  f.app.dismissPairing();
  expect(f.app.state.required).toBe(true);
});

test("an unreachable or changed hub cannot keep a required update on another domain", async () => {
  await using f = await fixture({
    info: async ({ addr }) => {
      if (addr === "gone") throw new Error("offline");
      return offer;
    },
  });
  for (const addr of ["gone", "changed"]) f.app.observe({ addr, fingerprint: FP }, info({ ...mandatory, hub_id: addr }));
  f.app.observe(target(), offer);
  expect(f.app.state.required).toBe(true);
  expect(await f.app.check()).toEqual({ kind: "available", version, required: false });
});

test("a silent native updater releases the feed and ZIP on timeout and allows a retry", async () => {
  await using f = await fixture();
  f.app.observe(target(), offer);
  const checking = once(f.native, "checking");
  const transfer = f.app.start();
  await checking;
  expect(f.clock.pending()).toEqual([5 * 60_000]);
  f.clock.next();
  await transfer;
  expect(f.app.state).toEqual({ kind: "failed", reason: "prepare", required: false });
  expect(await readdir(join(f.userData, "updates", version))).toEqual([]);
  await expect(fetch(f.native.url)).rejects.toThrow();
  f.native.emit("update-downloaded");
  expect(f.app.state.kind).toBe("failed");
  const again = once(f.native, "checking");
  const retry = f.app.start();
  await again;
  f.native.emit("update-downloaded");
  await retry;
  expect(f.app.state).toEqual({ kind: "ready", version, required: false });
  expect(f.clock.pending()).toEqual([]);
});

test("About refreshes every pinned source, discards unreachable offers and ignores late replies after leave", async () => {
  const delayed = Promise.withResolvers<ReturnType<typeof info>>();
  const seen: string[] = [];
  await using f = await fixture({
    info: async ({ addr }) => {
      seen.push(addr);
      if (addr === "slow") return delayed.promise;
      if (addr === "down") throw new Error("unreachable");
      return offer;
    },
  });
  f.app.observe({ addr: "slow", fingerprint: FP }, info({ hub_id: "other" }));
  f.app.observe({ addr: "down", fingerprint: FP }, info({ ...offer, hub_id: "lost", latest_client: { desktop: { ...release, version: "2.0.0" } } }));
  f.app.observe(target(), info());
  const check = f.app.check();
  f.app.forget("other");
  delayed.resolve(info({ ...mandatory, hub_id: "other" }));
  expect(await check).toEqual({ kind: "available", required: false, version });
  expect(seen).toEqual(["slow", "down", hub.addr]);
  f.app.forget(HUB);
  expect(f.app.state).toEqual({ kind: "none", required: false });
});

test("the browser preview shares the snapshot contract without a native updater", async () => {
  const pairing = createPreviewUpdate("?update=available&required=1&pairing=1");
  await pairing.dismissPairing();
  expect(await pairing.check()).toEqual({ kind: "none", required: false });
  const previewUpdate = createPreviewUpdate("");
  expect(await createPreviewUpdate("?update=downloading&required=1").check()).toMatchObject({ kind: "downloading", received: 42, total: 100, required: true });
  const seen: string[] = [];
  const unsubscribe = previewUpdate.onState((state) => seen.push(state.kind));
  previewUpdate.set({ kind: "available", required: true, version });
  await previewUpdate.dismissPairing();
  await previewUpdate.start();
  previewUpdate.set({ kind: "preparing", required: true });
  previewUpdate.set({ kind: "failed", required: true, reason: "prepare" });
  previewUpdate.set({ kind: "ready", required: true, version });
  expect(await previewUpdate.check()).toEqual({ kind: "ready", required: true, version });
  await previewUpdate.install();
  unsubscribe();
  expect(seen).toEqual(["none", "available", "downloading", "preparing", "failed", "ready", "none"]);
});
