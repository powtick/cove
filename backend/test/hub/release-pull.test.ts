import { expect, test } from "bun:test";
import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FrameDecoder, parsePacket } from "@agent-bridge/wire";
import { ReleaseSourceSchema } from "../../src/hub/boot/config.js";
import { hasMacDesktop } from "../../src/hub/db/repos/updates.js";
import { serveHub } from "../../src/hub/server.js";
import { ReleaseCatalog } from "../../src/hub/updates/catalog.js";
import { ReleasePull } from "../../src/hub/updates/pull.js";
import { type ReleaseHttp, releaseSource } from "../../src/hub/updates/source.js";
import { ED25519_SIG_BYTES, generateEd25519KeyPair, SecretBox, sha256Hex, signEd25519 } from "../../src/platform/crypto.js";
import type { SqlDatabase } from "../../src/platform/db.js";
import type { HubListenOptions } from "../../src/platform/hub-server.js";
import {
  HUB_IDLE_TIMEOUT_S,
  RELEASE_API,
  RELEASE_CACHE_KEEP,
  RELEASE_DOWNLOAD_MS,
  RELEASE_INTERVAL_MS,
  RELEASE_MAX_BYTES,
  RELEASE_REPOSITORY,
  RELEASE_THROTTLE_MS,
  SECOND_MS,
} from "../../src/shared/constants.js";
import { createLogger, noopLogger } from "../../src/shared/log.js";
import { DESKTOP_SIGNATURE, DESKTOP_TARGET, DESKTOP_ZIP, desktopAsset, RELEASE_TARGETS, releaseAsset, sshReleaseMessage, sshReleaseSignature } from "../../src/shared/release.js";
import { ids, now } from "../contract/fixtures.js";
import { HUB_VERSION } from "../contract/hub-fixture.js";
import { openSchemaDatabase } from "../db/database.js";
import { FakeClock, FakeScheduler } from "../node/helpers.js";
import { startTestApp } from "./support/app.js";

const hub = "linux-arm64";
const node = "macos-x64";
const current = "1.0.0";
const zip = Buffer.from("stapled Mac zip");
const token = "never-log-this-token";

async function fixture(publish?: () => Promise<void>, beforeZip?: (signal: AbortSignal) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), "cove-check-"));
  const root = join(dir, "releases");
  const path = join(dir, "token");
  const key = generateEd25519KeyPair();
  const box = new SecretBox(Buffer.alloc(32), (n) => Buffer.alloc(n, 1));
  const catalog = new ReleaseCatalog(root, key.publicKeyPem, hub, current);
  await catalog.load();
  const clock = new FakeClock();
  const scheduler = new FakeScheduler(clock);
  const requests: { url: string; accept: string | null; auth: string | null; redirect: RequestInit["redirect"] }[] = [];
  const log: string[] = [];
  const remote = { version: "1.0.1", status: 200, broken: "", changes: 0, downloadMs: 0, desktop: false, zipFetches: 0 };
  const binaries = RELEASE_TARGETS.flatMap((target) => {
    const bytes = Buffer.from("executable-" + target);
    const message = sshReleaseMessage(Buffer.from(sha256Hex(bytes), "hex"));
    const ssh = sshReleaseSignature(key.publicKeyPem.replace(/-----[^-]+-----|\s/g, ""), signEd25519(message, key.privateKeyPem));
    return [
      { name: releaseAsset(target, "cove"), bytes },
      { name: releaseAsset(target, "cove.sshsig"), bytes: Buffer.from(ssh) },
      { name: releaseAsset(target, "cove.sig"), bytes: signEd25519(bytes, key.privateKeyPem) },
    ];
  });
  const assets = binaries.map(({ name, bytes }, i) => ({ id: i + 1, name, size: bytes.length, url: "https://untrusted.example" }));
  const sidecar = sshReleaseSignature(key.publicKeyPem.replace(/-----[^-]+-----|\s/g, ""), signEd25519(sshReleaseMessage(Buffer.from(sha256Hex(zip), "hex")), key.privateKeyPem));
  const http: ReleaseHttp = async (url, init) => {
    const headers = new Headers(init.headers);
    requests.push({ url, accept: headers.get("accept"), auth: headers.get("authorization"), redirect: init.redirect });
    if (remote.broken === "network") throw new Error("leaked " + token);
    if (remote.status !== 200) return new Response(token, { status: remote.status });
    if (url.endsWith("/latest") || url.endsWith("/tags/v" + current)) {
      const version = url.endsWith("/latest") ? remote.version : current;
      const name = desktopAsset(version);
      const size = remote.broken === "oversize" ? RELEASE_MAX_BYTES + 1 : zip.length;
      const mac = [
        { name, id: 51, size },
        { name: `${name}.sshsig`, id: 52, size: sidecar.length },
      ];
      return Response.json({ tag_name: `v${version}`, assets: [...assets, ...mac.slice(0, remote.broken === "missing" ? 1 : 2)] });
    }
    const id = Number(url.split("/").at(-1));
    if (url.includes("/assets/")) return new Response(null, { status: 302, headers: { location: "https://download.example/" + id } });
    if (id === 52) return new Response(remote.broken === "zip-signature" ? sidecar.replace("BEGIN", "WRONG") : sidecar);
    if (id === 51) {
      remote.zipFetches++;
      if (beforeZip && init.signal) await beforeZip(init.signal);
      if (remote.broken === "zip-http") throw new Error(token);
      const data = remote.broken === "short" ? zip.subarray(1) : remote.broken === "long" ? Buffer.concat([zip, zip]) : zip;
      return new Response(
        new ReadableStream({
          start(stream) {
            stream.enqueue(data.subarray(0, 2));
            stream.enqueue(data.subarray(2));
            stream.close();
          },
        }),
      );
    }
    const entry = binaries[id - 1];
    if (!entry) throw new Error("unknown asset");
    if (remote.downloadMs && entry.name === releaseAsset("macos-arm64", "cove")) await scheduler.advanceBy(remote.downloadMs);
    if (remote.broken === "ssh" && entry.name === releaseAsset(node, "cove.sshsig")) return new Response(new Uint8Array(entry.bytes.length));
    if (remote.broken === "signature" && entry.name === releaseAsset(node, "cove.sig")) return new Response(new Uint8Array(ED25519_SIG_BYTES));
    if (remote.broken === "interrupted" && entry.name === releaseAsset(node, "cove")) return new Response(new Uint8Array(2));
    return new Response(Uint8Array.from(entry.bytes));
  };
  const source = releaseSource(ReleaseSourceSchema.parse({}), path, box, http);
  const pull = new ReleasePull({
    catalog,
    hub,
    current,
    source,
    now: () => clock.now(),
    hasMacDesktop: async () => remote.desktop,
    nodes: async () => [
      { platform: "macos", arch: "x64" },
      { platform: "macos", arch: "x64" },
      { platform: "windows", arch: null },
      { platform: "windows", arch: "x64" },
    ],
    changed: async () => {
      remote.changes++;
      await publish?.();
    },
    log: createLogger({ now: () => clock.now(), write: (line) => log.push(line) }),
  });
  return { publicKey: key.publicKeyPem, catalog, clock, scheduler, pull, source, remote, requests, log, root, path, box, http, [Symbol.asyncDispose]: () => rm(dir, { recursive: true, force: true }) };
}

/** This fake clock checks suspension. Restoring the idle timeout before sending the response is checked manually on a real Bun listener. */
async function downloadHub(cleanup: AsyncDisposableStack, f: Awaited<ReturnType<typeof fixture>>) {
  const db = cleanup.use(await openSchemaDatabase());
  const app = await startTestApp(db.db, { update: { releases: f.pull.downloads(f.scheduler) } });
  let route: HubListenOptions<unknown>["route"];
  const server = serveHub(
    app,
    (options) => {
      route = options.route;
      return { port: 0, stop: async () => undefined };
    },
    { hostname: "hub.test", port: 0, tls: { cert: "", key: "" }, maxMessageBytes: 1, maxBodyBytes: 1, newId: () => "unused", log: noopLogger },
  );
  cleanup.defer(() => server.stop());
  return async (version = current, target = "macos-arm64", file = "cove") => {
    const request = new Request(`https://hub.test/releases/${version}/${target}/${file}`);
    let disconnected = false;
    const idle = f.scheduler.scheduleOnce(() => {
      disconnected = true;
    }, HUB_IDLE_TIMEOUT_S * SECOND_MS);
    let suspended = false;
    const response = await route(request, "local", () => {
      suspended = true;
      idle.cancel();
    });
    expect(suspended).toBe(true);
    idle.cancel();
    expect(disconnected).toBe(false);
    if (!(response instanceof Response)) throw new Error("expected HTTP");
    return response;
  };
}

test("a first release download outlasts the listener's idle timeout and then serves the verified cache", async () => {
  await using f = await fixture();
  await using cleanup = new AsyncDisposableStack();
  const get = await downloadHub(cleanup, f);
  f.remote.version = current;
  f.remote.downloadMs = (HUB_IDLE_TIMEOUT_S + 1) * SECOND_MS;
  const first = await get();
  expect(first.status).toBe(200);
  expect(await first.text()).toBe("executable-macos-arm64");
  expect(await f.catalog.has(current, "macos-arm64", true)).toBe(true);
  const count = f.requests.length;
  f.remote.status = 503;
  expect(await (await get()).text()).toBe("executable-macos-arm64");
  expect(f.requests).toHaveLength(count);
  expect(f.scheduler.pendingCount()).toBe(0);
});

test("a failed release download returns a safe reason even during throttling, while unknown versions stay 404", async () => {
  await using f = await fixture();
  await using cleanup = new AsyncDisposableStack();
  const get = await downloadHub(cleanup, f);
  f.remote.broken = "network";
  for (const reply of [await get(), await get()]) {
    expect(reply.status).toBe(503);
    const body = await reply.text();
    expect(JSON.parse(body)).toMatchObject({ error: { name: "release_check_failed", reason: "network", retryable: true, message: expect.stringContaining("download") } });
    expect(body).not.toContain(token);
  }
  expect((await get("5.0.0")).status).toBe(404);
  expect(f.requests).toHaveLength(1);
  f.remote.broken = "";
  expect(await (await get(current, "linux-x64")).text()).toBe("executable-linux-x64");
  expect((await get()).status).toBe(503);
  expect(f.scheduler.pendingCount()).toBe(0);
});

test("Mac update requests suspend the idle timer but never start or inherit a node pull for the same target", async () => {
  await using f = await fixture();
  await using cleanup = new AsyncDisposableStack();
  const get = await downloadHub(cleanup, f);
  const update = (file: typeof DESKTOP_ZIP | typeof DESKTOP_SIGNATURE) => get(current, DESKTOP_TARGET, file);
  f.remote.version = current;
  f.remote.desktop = true;
  f.remote.broken = "network";
  expect((await update(DESKTOP_ZIP)).status).toBe(404);
  expect((await update(DESKTOP_SIGNATURE)).status).toBe(404);
  expect(f.requests).toHaveLength(0);
  expect((await get()).status).toBe(503);
  expect((await update(DESKTOP_ZIP)).status).toBe(404);
  expect((await get()).status).toBe(503);
  expect(f.requests).toHaveLength(1);

  f.remote.broken = "";
  f.clock.advance(RELEASE_THROTTLE_MS);
  await f.pull.check();
  await f.pull.settled();
  const count = f.requests.length;
  expect(await (await update(DESKTOP_ZIP)).text()).toBe(zip.toString());
  expect(await (await update(DESKTOP_SIGNATURE)).text()).toContain("BEGIN SSH SIGNATURE");

  // A sidecar can disappear after discovery. Neither that miss nor the unverified ZIP after reload may fetch upstream.
  await rm(join(f.root, current, DESKTOP_TARGET, DESKTOP_SIGNATURE));
  f.clock.advance(RELEASE_THROTTLE_MS);
  expect((await update(DESKTOP_SIGNATURE)).status).toBe(404);
  await f.catalog.load();
  expect((await update(DESKTOP_ZIP)).status).toBe(404);
  expect(f.requests).toHaveLength(count);
  expect(f.scheduler.pendingCount()).toBe(0);
});

test("a release download exceeding the upstream limit gets an HTTP error without cancelling the shared check", async () => {
  await using f = await fixture();
  await using cleanup = new AsyncDisposableStack();
  const get = await downloadHub(cleanup, f);
  // Both the latest and running versions need the new platform. Each asset fits the limit individually.
  f.remote.downloadMs = RELEASE_DOWNLOAD_MS / 2 + 1;
  const reply = await get();
  await f.pull.check();
  expect(reply.status).toBe(503);
  expect(await reply.json()).toMatchObject({ error: { name: "release_check_failed", reason: "network" } });
  expect(await f.catalog.has(current, "macos-arm64")).toBe(true);
});

test("one signed release, only required platforms, one request per asset and no credentials on redirects", async () => {
  await using f = await fixture();
  await f.source.save(token);
  expect((await stat(f.path)).mode & 0o777).toBe(0o600);
  expect(await readFile(f.path, "utf8")).not.toContain(token);
  const first = f.pull.check();
  expect(f.pull.check()).toBe(first);
  await first;
  expect(f.catalog.available(current)).toEqual({ version: "1.0.1" });
  expect((await readdir(join(f.root, "1.0.1"))).sort()).toEqual([hub, node, "windows-x64"]);
  expect((await readFile(join(f.root, "1.0.1", node, "cove.sshsig"), "utf8")).startsWith("-----BEGIN SSH SIGNATURE-----")).toBe(true);
  expect(f.remote.changes).toBe(2);
  expect(f.requests).toHaveLength(19);
  for (const req of f.requests) {
    expect(req.redirect).toBe("manual");
    expect(req.auth).toBe(req.url.startsWith(RELEASE_API + "/repos/" + RELEASE_REPOSITORY + "/releases/") ? "Bearer " + token : null);
    if (!req.url.endsWith("/latest")) expect(req.accept).toBe("application/octet-stream");
  }
  await f.pull.check();
  expect(f.requests).toHaveLength(19);
  f.clock.advance(RELEASE_THROTTLE_MS);
  await f.pull.check();
  expect(f.requests).toHaveLength(20);
  expect(f.remote.changes).toBe(4);
  const anonymous = releaseSource({ api_url: "https://public.example", repository: "public/release" }, f.path, f.box, f.http);
  await (await anonymous.open(new AbortController().signal)).release();
  expect(f.requests.at(-1)?.auth).toBeNull();
});

test("start, six-hour tick, no downgrade, bootstrap and lazy installation of another current platform", async () => {
  await using f = await fixture();
  f.remote.version = "0.9.9";
  const stop = f.pull.start(f.scheduler);
  await f.pull.check();
  expect(f.requests).toHaveLength(1);
  expect(await readdir(f.root)).toEqual([]);
  f.remote.version = current;
  await f.scheduler.advanceBy(RELEASE_INTERVAL_MS);
  expect(f.pull.status.checking).toBe(true);
  await f.pull.check();
  expect(f.catalog.available(current)).toBeUndefined();
  expect(f.requests.every(({ auth }) => auth === null)).toBe(true);
  expect(await f.catalog.has(current, hub)).toBe(true);
  const store = f.pull.downloads(f.scheduler);
  const file = { version: current, target: "linux-x64", file: "cove" } as const;
  expect(await store.openDownload?.({ ...file, version: "5.0.0" })).toBeUndefined();
  f.remote.version = "1.0.2";
  // A download that goes on gets the rest, even when the hub had to fetch the file again meanwhile.
  const response = await store.openDownload?.(file, "executable-".length);
  expect(await new Response(response).text()).toBe("linux-x64");
  expect(f.catalog.available(current)).toEqual({ version: "1.0.2" });
  expect(await f.catalog.has("1.0.2", file.target)).toBe(true);
  await stop();
  expect(f.scheduler.pendingCount()).toBe(0);
});

test("an upgraded hub fills in the verified OpenSSH signature without replacing the cached binary", async () => {
  await using f = await fixture();
  f.remote.version = current;
  await f.pull.check();
  const dir = join(f.root, current, node);
  const inode = (await stat(join(dir, "cove"))).ino;
  const signature = await readFile(join(dir, "cove.sshsig"), "utf8");
  await rm(join(dir, "cove.sshsig"));
  const response = await f.pull.downloads(f.scheduler).openDownload?.({ version: current, target: node, file: "cove.sshsig" });
  expect(await new Response(response).text()).toBe(signature);
  expect((await stat(join(dir, "cove"))).ino).toBe(inode);
});

test("an invalid OpenSSH signature prevents publishing a partially verified release", async () => {
  await using f = await fixture();
  f.remote.broken = "ssh";
  await f.pull.check();
  expect(f.pull.status.check_error?.name).toBe("release_check_failed");
  expect(await readdir(f.root)).toEqual([]);
});

test("a bad newer bundle never blocks a first installation of the current version", async () => {
  await using f = await fixture();
  f.remote.broken = "signature";
  const file = { version: current, target: "linux-x64", file: "cove" } as const;
  const response = await f.pull.downloads(f.scheduler).openDownload?.(file);
  expect(await new Response(response).text()).toBe("executable-linux-x64");
  expect(f.pull.status.check_error?.name).toBe("release_check_failed");
  expect(f.catalog.available(current)).toBeUndefined();
  expect(await readdir(f.root)).toEqual([current]);
});

test("only classified errors reach logs and subscribers, rotating a token bypasses throttling", async () => {
  await using f = await fixture();
  for (const [status, reason] of [
    [401, "unauthorized"],
    [404, "not_found"],
    [200, "network"],
  ] as const) {
    f.remote.status = status;
    if (status === 200) f.remote.broken = "network";
    await f.pull.replaceToken(token);
    await f.pull.check();
    expect(f.pull.status.check_error).toEqual({ name: "release_check_failed", reason });
  }
  expect(f.log).toHaveLength(3);
  expect(f.log.join("")).not.toContain(token);
  f.remote.broken = "";
  await f.pull.replaceToken("new-secret");
  await f.pull.check();
  expect(f.pull.status).toEqual({ checking: false });
  expect(f.remote.changes).toBe(8);
  expect(f.requests.filter((req) => req.url.endsWith("/latest")).at(-1)?.auth).toBe("Bearer new-secret");
});

test("manual check bypasses the throttle, shares an in-flight check and publishes checking", async () => {
  await using f = await fixture();
  f.remote.version = current;
  await f.pull.check();
  const requests = f.requests.length;
  const changes = f.remote.changes;
  const first = f.pull.checkNow();
  expect(f.pull.status.checking).toBe(true);
  expect(f.pull.checkNow()).toBe(first);
  await first;
  expect(f.requests).toHaveLength(requests + 1);
  expect(f.remote.changes).toBe(changes + 2);
  expect(f.pull.status).toEqual({ checking: false });
});

test("rotating a token during a failed domain notification still rechecks and logs only the safe cause", async () => {
  let rotated = false;
  await using f = await fixture(async () => {
    if (!rotated && f.pull.status.check_error !== undefined) {
      rotated = true;
      f.remote.status = 200;
      await f.pull.replaceToken(token);
      throw Object.assign(new Error("sensitive detail " + token), { code: "EPIPE" });
    }
  });
  // Cache the current build first, so only the explicit token rotation can bypass throttling.
  f.remote.version = current;
  await f.pull.check();
  f.clock.advance(RELEASE_THROTTLE_MS);
  f.remote.status = 401;
  await f.pull.check();
  await f.pull.check();
  expect(f.requests.filter(({ url }) => url.endsWith("/latest")).map(({ auth }) => auth)).toEqual([null, null, "Bearer " + token]);
  expect(f.pull.status).toEqual({ checking: false });
  expect(f.remote.changes).toBe(6);
  expect(f.log.map((line) => JSON.parse(line))).toContainEqual(expect.objectContaining({ event: "release_publish_failed", error: "EPIPE" }));
  expect(f.log.join("")).not.toContain(token);
});

test("Devices and domain/get do not check; update/check runs a check now and subscribers see checking, failure and recovery", async () => {
  await using db = await openSchemaDatabase();
  const messages: unknown[] = [];
  await using f = await fixture(() => app.gateway.publisher.domain());
  const app = await startTestApp(db.db, { update: { releasePull: f.pull, availableUpdate: () => f.catalog.available(current) } });
  try {
    const { watchers, calls } = app.gateway;
    watchers.attach({
      id: "phone",
      push: (bytes) => {
        const frame = new FrameDecoder().push(bytes).frames[0];
        if (frame) messages.push(parsePacket(frame.payload));
      },
    });
    await watchers.watch("phone", [{ topic: "domain" }]);
    f.remote.status = 401;
    await watchers.watch("phone", [{ topic: "device_resources", live: true }]);
    const who = { kind: "client", client: ids.ownerClient, device: ids.personalDevice } as const;
    const before = await calls.call(who, "domain/get", {});
    expect(before.outcome).toMatchObject({ ok: true, value: { domain: { update: {} } } });
    expect(JSON.stringify(before.outcome)).not.toMatch(/checking|check_error/);
    expect(f.requests).toHaveLength(0);
    const started = await calls.call(who, "update/check", {});
    expect(started.outcome.ok).toBe(true);
    await f.pull.check();
    // The check can be over a moment before its result is sent.
    const told = () => messages.some((m) => JSON.stringify(m).includes('"check_error"'));
    for (let round = 0; round < 200 && !told(); round++) await db.db.query("select 1");
    const checkError = { name: "release_check_failed", reason: "unauthorized" } as const;
    expect(f.pull.status).toEqual({ checking: false, check_error: checkError });
    expect(messages.some((m) => JSON.stringify(m).includes('"checking":true'))).toBe(true);
    expect(told()).toBe(true);
    expect(f.requests).toHaveLength(1);
    f.remote.status = 200;
    await f.pull.checkNow();
    expect(f.pull.status).toEqual({ checking: false });
    const last = JSON.stringify(messages.at(-1));
    expect(last).not.toContain("check_error");
    expect(last).toContain("available");
    expect(JSON.stringify(messages)).not.toContain(token);
  } finally {
    await app.close();
  }
});

test("a domain update that was read first is not overtaken by a later one", async () => {
  await using database = await openSchemaDatabase();
  const { db } = database;
  let slow = false;
  const query: SqlDatabase["query"] = async (text, params) => {
    if (slow && text.includes("state <> 'running'")) {
      slow = false;
      for (let round = 0; round < 50; round++) await db.query("select 1");
    }
    return db.query(text, params);
  };
  let version = 0;
  const laggard: SqlDatabase = { query, script: (text) => db.script(text), transaction: (run) => db.transaction(run), connection: (run) => db.connection(run), close: () => db.close() };
  const app = await startTestApp(laggard, { update: { availableUpdate: () => ({ version: `9.0.${++version}` }) } });
  try {
    const sent: string[] = [];
    app.gateway.watchers.attach({
      id: "phone",
      push: (bytes) => {
        const frame = new FrameDecoder().push(bytes).frames[0];
        const found = frame && /"version":"(9\.0\.\d+)"/.exec(JSON.stringify(parsePacket(frame.payload)));
        if (found?.[1]) sent.push(found[1]);
      },
    });
    await app.gateway.watchers.watch("phone", [{ topic: "domain" }]);
    sent.length = 0;
    version = 0;
    slow = true;
    await Promise.all([app.gateway.publisher.domain(), app.gateway.publisher.domain()]);
    expect(sent).toEqual(["9.0.1", "9.0.2"]);
  } finally {
    await app.close();
  }
});

for (const failure of ["signature", "interrupted"]) {
  test(failure + " on the last platform leaves no partial cache or advertised release", async () => {
    await using f = await fixture();
    f.remote.broken = failure;
    await f.pull.check();
    expect(f.pull.status.check_error?.name).toBe("release_check_failed");
    expect(await readdir(f.root)).toEqual([]);
    expect(f.catalog.available(current)).toBeUndefined();
  });
}

test("cache retention uses numeric order and pins the current installation", async () => {
  await using f = await fixture();
  f.remote.desktop = true;
  for (const version of [current, "1.0.8", "1.0.9", "1.0.10", "1.0.11"]) {
    f.remote.version = version;
    f.clock.advance(RELEASE_THROTTLE_MS);
    await f.pull.check();
    await f.pull.settled();
  }
  expect(f.catalog.clientRelease(current)?.desktop?.version).toBe(current);
  expect(f.catalog.clientRelease("1.0.9")?.desktop).toBeUndefined();
  expect(await readdir(f.root)).toHaveLength(RELEASE_CACHE_KEEP);
  expect((await readdir(f.root)).sort()).toEqual([current, "1.0.10", "1.0.11"]);
});

test("a token saved during an outage remains usable by the next scheduled check", async () => {
  await using f = await fixture();
  f.remote.version = current;
  f.remote.broken = "network";
  const stop = f.pull.start(f.scheduler);
  try {
    await f.pull.check();
    await f.pull.replaceToken(token);
    await f.pull.check();
    expect(f.pull.status.check_error?.reason).toBe("network");
    expect(await readFile(f.path, "utf8")).not.toContain(token);
    f.remote.broken = "";
    await f.scheduler.advanceBy(RELEASE_INTERVAL_MS);
    await f.pull.check();
    expect(f.requests.filter(({ url }) => url.endsWith("/latest")).map(({ auth }) => auth)).toEqual([null, "Bearer " + token, "Bearer " + token]);
    expect(f.pull.status).toEqual({ checking: false });
  } finally {
    await stop();
  }
});

test("only unrevoked desktop clients on Macs still in the domain count", async () => {
  await using db = await openSchemaDatabase();
  const app = await startTestApp(db.db);
  try {
    expect(await hasMacDesktop(db.db)).toBe(true);
    await db.db.query("update clients set revoked_at = $1, revoke_reason = 'revoked' where device_id = $2 and kind = 'desktop'", [now, ids.personalDevice]);
    expect(await hasMacDesktop(db.db)).toBe(true);
    await db.db.query("update devices set removed_at = $1 where id = $2", [now, ids.otherDevice]);
    expect(await hasMacDesktop(db.db)).toBe(false);
  } finally {
    await app.close();
  }
});

test("a pending desktop ZIP neither delays a new node platform nor publishes unverified bytes", async () => {
  const started = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  await using f = await fixture(undefined, async () => {
    started.resolve();
    await resume.promise;
  });
  f.remote.desktop = true;
  const binaries = f.pull.check();
  await started.promise;
  try {
    expect(f.pull.status.checking).toBe(false);
    expect(f.remote.changes).toBe(2);
    expect(f.catalog.available(current)).toEqual({ version: f.remote.version });
    expect(f.catalog.clientRelease(current)?.desktop).toBeUndefined();
    const file = { version: current, target: DESKTOP_TARGET, file: "cove" } as const;
    const body = await f.pull.downloads(f.scheduler).openDownload?.(file);
    expect(await new Response(body).text()).toBe("executable-macos-arm64");
    expect(f.catalog.clientRelease(current)?.desktop).toBeUndefined();
    expect(f.remote.zipFetches).toBe(1);
  } finally {
    resume.resolve();
    await binaries;
  }
  await f.pull.settled();
  expect(f.remote.zipFetches).toBe(2);
  expect(f.catalog.clientRelease(current)?.desktop?.version).toBe(current);
  expect(await f.catalog.has(current, DESKTOP_TARGET, true)).toBe(true);
});

test("shutdown aborts the separate desktop fetch and cleans up its temporary directory", async () => {
  const started = Promise.withResolvers<void>();
  await using f = await fixture(undefined, async (signal) => {
    started.resolve();
    await new Promise<void>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
  });
  f.remote.desktop = true;
  const stop = f.pull.start(f.scheduler);
  await started.promise;
  await stop();
  expect(f.catalog.clientRelease(current)?.desktop).toBeUndefined();
  expect(await readdir(f.root)).toEqual([f.remote.version]);
  expect(f.scheduler.pendingCount()).toBe(0);
});

test("a paired Mac caches both tags, reloads verified metadata and can later install a Mac node", async () => {
  await using f = await fixture();
  await f.pull.check();
  await f.pull.settled();
  expect(f.remote.zipFetches).toBe(0);
  expect(f.catalog.clientRelease(current)).toEqual({ ios: { version: current } });
  f.remote.desktop = true;
  f.clock.advance(RELEASE_THROTTLE_MS);
  await f.pull.check();
  await f.pull.settled();
  expect(f.remote.zipFetches).toBe(2);
  const loaded = new ReleaseCatalog(f.root, f.publicKey, hub, current);
  await loaded.load();
  for (const version of [current, f.remote.version]) {
    const desktop = { version, size: zip.length, target: DESKTOP_TARGET, sha256: sha256Hex(zip) } as const;
    expect(loaded.clientRelease(version)).toEqual({ desktop, ios: { version } });
    expect(f.catalog.clientRelease(version)).toEqual(loaded.clientRelease(version));
  }
  const file = { version: current, target: DESKTOP_TARGET, file: "cove" } as const;
  expect(await new Response(await f.pull.downloads(f.scheduler).openDownload?.(file)).text()).toBe("executable-macos-arm64");
  expect(await readFile(join(f.root, current, DESKTOP_TARGET, DESKTOP_ZIP))).toEqual(zip);
  expect(f.remote.zipFetches).toBe(2);
  await rm(join(f.root, current, DESKTOP_TARGET, DESKTOP_SIGNATURE));
  await loaded.load();
  expect(loaded.clientRelease(current)?.desktop).toBeUndefined();
  const unsigned = new ReleaseCatalog(f.root, undefined, hub, current);
  await unsigned.load();
  expect(unsigned.clientRelease(current)).toBeUndefined();
});

test.each(["missing", "zip-http", "zip-signature", "short", "long", "oversize"])("optional desktop failure (%s) leaves verified binaries and retries on the next check", async (failure) => {
  await using f = await fixture();
  f.remote.desktop = true;
  f.remote.broken = failure;
  await f.pull.check();
  await f.pull.settled();
  expect(f.pull.status).toEqual({ checking: false });
  expect(f.remote.changes).toBe(2);
  expect(f.catalog.available(current)).toEqual({ version: f.remote.version });
  expect(f.catalog.clientRelease(current)?.desktop).toBeUndefined();
  expect(f.catalog.clientRelease(f.remote.version)?.desktop).toBeUndefined();
  expect(await readdir(f.root)).toEqual([f.remote.version]);
  expect((await readdir(join(f.root, f.remote.version))).sort()).toEqual([hub, node, "windows-x64"]);
  expect(f.log.join("")).not.toContain(token);
  if (failure === "missing" || failure === "oversize") expect(f.remote.zipFetches).toBe(0);
  if (failure !== "missing") expect(f.log).toHaveLength(2);
  f.remote.broken = "";
  f.clock.advance(RELEASE_THROTTLE_MS);
  await f.pull.check();
  await f.pull.settled();
  expect(f.catalog.clientRelease(current)?.desktop?.version).toBe(current);
  expect(f.catalog.clientRelease(f.remote.version)?.desktop?.version).toBe(f.remote.version);
});

test("unauthenticated discovery serves only the running version and cached desktop routes never trigger a download", async () => {
  await using db = await openSchemaDatabase();
  await using f = await fixture();
  const app = await startTestApp(db.db, { update: { releases: f.pull.downloads(f.scheduler) } });
  const get = async (path: string) => {
    const result = await app.http.handle(new Request(`https://hub.test${path}`), "local");
    if (result.kind !== "response") throw new Error("Expected a response");
    return result.response;
  };
  try {
    const path = `/releases/${HUB_VERSION}/macos-arm64/Cove.zip`;
    expect(await (await get("/auth/info")).json()).toMatchObject({ latest_client: { ios: { version: HUB_VERSION } } });
    expect((await get(path)).status).toBe(404);
    expect(f.requests).toHaveLength(0);
    f.remote.desktop = true;
    f.remote.version = HUB_VERSION;
    await f.pull.check();
    await f.pull.settled();
    const requests = f.requests.length;
    const info = await (await get("/auth/info")).json();
    expect(info).toMatchObject({ hub_version: HUB_VERSION, latest_client: { ios: { version: HUB_VERSION }, desktop: { version: HUB_VERSION, size: zip.length, sha256: sha256Hex(zip) } } });
    expect(await (await get(path)).text()).toBe(zip.toString());
    expect(await (await get(`${path}.sshsig`)).text()).toContain("BEGIN SSH SIGNATURE");
    expect(f.requests).toHaveLength(requests);
  } finally {
    await app.close();
  }
});
