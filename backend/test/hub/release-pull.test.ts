import { expect, test } from "bun:test";
import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FrameDecoder, parsePacket } from "@agent-bridge/wire";
import { ReleaseSourceSchema } from "../../src/hub/boot/config.js";
import { ReleaseCatalog } from "../../src/hub/updates/catalog.js";
import { ReleasePull } from "../../src/hub/updates/pull.js";
import { type ReleaseHttp, releaseSource } from "../../src/hub/updates/source.js";
import { ED25519_SIG_BYTES, generateEd25519KeyPair, SecretBox, sha256Hex, signEd25519 } from "../../src/platform/crypto.js";
import { RELEASE_API, RELEASE_CACHE_KEEP, RELEASE_INTERVAL_MS, RELEASE_REPOSITORY, RELEASE_THROTTLE_MS } from "../../src/shared/constants.js";
import { createLogger } from "../../src/shared/log.js";
import { RELEASE_TARGETS, releaseAsset, sshReleaseMessage, sshReleaseSignature } from "../../src/shared/release.js";
import { ids } from "../contract/fixtures.js";
import { openSchemaDatabase } from "../db/database.js";
import { FakeClock, FakeScheduler } from "../node/helpers.js";
import { startTestApp } from "./support/app.js";

const hub = "linux-arm64";
const node = "macos-x64";
const current = "1.0.0";
const token = "never-log-this-token";

async function fixture(publish?: () => Promise<void>) {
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
  const remote = { version: "1.0.1", status: 200, broken: "", changes: 0 };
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
  const http: ReleaseHttp = async (url, init) => {
    const headers = new Headers(init.headers);
    requests.push({ url, accept: headers.get("accept"), auth: headers.get("authorization"), redirect: init.redirect });
    if (remote.broken === "network") throw new Error("leaked " + token);
    if (remote.status !== 200) return new Response(token, { status: remote.status });
    if (url.endsWith("/latest") || url.endsWith("/tags/v" + current)) return Response.json({ tag_name: "v" + (url.endsWith("/latest") ? remote.version : current), assets });
    const id = Number(url.split("/").at(-1));
    if (url.includes("/assets/")) return new Response(null, { status: 302, headers: { location: "https://download.example/" + id } });
    const entry = binaries[id - 1];
    if (!entry) throw new Error("unknown asset");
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
    nodes: async () => [
      { platform: "macos", arch: "x64" },
      { platform: "macos", arch: "x64" },
      { platform: "windows", arch: null },
    ],
    changed: async () => {
      remote.changes++;
      await publish?.();
    },
    log: createLogger({ now: () => clock.now(), write: (line) => log.push(line) }),
  });
  return { catalog, clock, scheduler, pull, source, remote, requests, log, root, path, box, http, [Symbol.asyncDispose]: () => rm(dir, { recursive: true, force: true }) };
}

test("one signed release, only required platforms, one request per asset and no credentials on redirects", async () => {
  await using f = await fixture();
  await f.source.save(token);
  expect((await stat(f.path)).mode & 0o777).toBe(0o600);
  expect(await readFile(f.path, "utf8")).not.toContain(token);
  const first = f.pull.check();
  expect(f.pull.check()).toBe(first);
  await first;
  expect(f.catalog.available(current)).toEqual({ version: "1.0.1" });
  expect((await readdir(join(f.root, "1.0.1"))).sort()).toEqual([hub, node]);
  expect((await readFile(join(f.root, "1.0.1", node, "cove.sshsig"), "utf8")).startsWith("-----BEGIN SSH SIGNATURE-----")).toBe(true);
  expect(f.remote.changes).toBe(1);
  expect(f.requests).toHaveLength(13);
  for (const req of f.requests) {
    expect(req.redirect).toBe("manual");
    expect(req.auth).toBe(req.url.startsWith(RELEASE_API + "/repos/" + RELEASE_REPOSITORY + "/releases/") ? "Bearer " + token : null);
    if (!req.url.endsWith("/latest")) expect(req.accept).toBe("application/octet-stream");
  }
  await f.pull.check();
  expect(f.requests).toHaveLength(13);
  f.clock.advance(RELEASE_THROTTLE_MS);
  await f.pull.check();
  expect(f.requests).toHaveLength(14);
  expect(f.remote.changes).toBe(1);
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
  const store = f.pull.downloads();
  const file = { version: current, target: "linux-x64", file: "cove" } as const;
  expect(await store.openDownload?.({ ...file, version: "5.0.0" })).toBeUndefined();
  f.remote.version = "1.0.2";
  const response = await store.openDownload?.(file);
  expect(await new Response(response).text()).toBe("executable-linux-x64");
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
  const response = await f.pull.downloads().openDownload?.({ version: current, target: node, file: "cove.sshsig" });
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
  const response = await f.pull.downloads().openDownload?.(file);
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
  expect(f.remote.changes).toBe(4);
  expect(f.requests.filter((req) => req.url.endsWith("/latest")).at(-1)?.auth).toBe("Bearer new-secret");
});

test("rotating a token during a failed domain notification still rechecks and logs only the safe cause", async () => {
  await using f = await fixture(async () => {
    if (f.remote.changes === 1) {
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
  expect(f.requests.filter(({ url }) => url.endsWith("/latest")).map(({ auth }) => auth)).toEqual([null, null, "Bearer " + token]);
  expect(f.pull.status).toEqual({ checking: false });
  expect(f.remote.changes).toBe(2);
  expect(f.log.map((line) => JSON.parse(line))).toContainEqual(expect.objectContaining({ event: "release_publish_failed", error: "EPIPE" }));
  expect(f.log.join("")).not.toContain(token);
});

test("Devices triggers a background check and domain subscribers see both failure and recovery", async () => {
  await using db = await openSchemaDatabase();
  const messages: unknown[] = [];
  await using f = await fixture(() => app.gateway.publisher.domain());
  const app = await startTestApp(db.db, { update: { releasePull: f.pull } });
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
    expect(f.pull.status.checking || f.pull.status.check_error !== undefined).toBe(true);
    await f.pull.check();
    const checkError = { name: "release_check_failed", reason: "unauthorized" };
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({ ok: true, value: { message: { params: { topic: "domain", value: { update: { check_error: checkError } } } } } });
    const who = { kind: "client", client: ids.ownerClient, device: ids.personalDevice } as const;
    const reply = await calls.call(who, "domain/get", {});
    expect(reply.outcome).toMatchObject({ ok: true, value: { domain: { update: { check_error: checkError } } } });
    expect(f.requests).toHaveLength(1);
    f.remote.status = 200;
    await f.pull.replaceToken(token);
    await f.pull.check();
    expect(messages).toHaveLength(2);
    expect(JSON.stringify(messages[1])).not.toContain("check_error");
    expect(JSON.stringify(messages)).not.toContain(token);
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
  for (const version of [current, "1.0.8", "1.0.9", "1.0.10", "1.0.11"]) {
    f.remote.version = version;
    f.clock.advance(RELEASE_THROTTLE_MS);
    await f.pull.check();
  }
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
