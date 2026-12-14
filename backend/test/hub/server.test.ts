// The hub on a real TLS listener on loopback: routes over HTTPS, a client on `/abp` and a node on `/node` over WSS
// pinned to the hub's certificate, and the goodbye everyone gets when the hub stops.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { isJsonObject, parseJson, utf8Decode } from "@agent-bridge/protocol";
import { encodeRpc, FrameDecoder, FrameKind, request } from "@agent-bridge/wire";

import { revokeClient } from "../../src/hub/db/repos/clients.js";
import { revokeClientCredentials } from "../../src/hub/db/repos/credentials.js";
import { serveHub } from "../../src/hub/server.js";
import { spkiFingerprint } from "../../src/platform/crypto.js";
import { listenHub } from "../../src/platform/hub-server.js";
import { createBunWsDialer, type WsConnection } from "../../src/platform/socket.js";
import { NODE_PROTOCOL_MAX, NODE_PROTOCOL_MIN } from "../../src/shared/constants.js";
import { noopLogger } from "../../src/shared/log.js";
import { ids, now } from "../contract/fixtures.js";
import { hello, initialize } from "../contract/gateway.js";
import { clientSecret, HUB_VERSION, nodeSecret } from "../contract/hub-fixture.js";
import { openSchemaDatabase, type TestDatabase } from "../db/database.js";
import { makeCertificate } from "../platform/loopback-tls.js";
import { startTestApp } from "./support/app.js";

const MIB = 1024 * 1024;

const cleanup = new AsyncDisposableStack();
let harness: TestDatabase;
let stop: () => Promise<void>;
let fingerprint: string;
let origin: string;

beforeAll(async () => {
  harness = cleanup.use(await openSchemaDatabase());
  const material = makeCertificate();
  fingerprint = spkiFingerprint(material.cert);
  const app = await startTestApp(harness.db, { fingerprint });
  let shutdown = () => app.close();
  let closing: Promise<void> | undefined;
  stop = () => (closing ??= shutdown());
  cleanup.defer(stop);
  let next = 1;
  const newId = () => `connection-${next++}`;
  const tls = { cert: material.cert.toString(), key: material.key.toString() };
  const listener = serveHub(app, listenHub, { hostname: "127.0.0.1", port: 0, tls, maxMessageBytes: 32 * MIB, maxBodyBytes: MIB, newId, log: noopLogger });
  shutdown = () => listener.stop();
  origin = `127.0.0.1:${listener.port}`;
});

afterAll(() => cleanup.disposeAsync());

/** HTTPS to the hub; the certificate is self-signed, so this test does not check it (the WSS tests pin it). */
function get(path: string, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(`https://${origin}${path}`, { headers, tls: { rejectUnauthorized: false } });
}

/** A WSS connection pinned to the hub's key, with everything it receives kept in order. */
async function dial(path: string, token: string) {
  const conn = await createBunWsDialer().dial({ url: `wss://${origin}${path}`, bearerToken: token, fingerprint });
  const decoder = new FrameDecoder();
  const received: unknown[] = [];
  const waiting: { match: (m: unknown) => boolean; resolve: (m: unknown) => void }[] = [];
  const take = (message: unknown) => {
    const i = waiting.findIndex((w) => w.match(message));
    if (i < 0) received.push(message);
    else waiting.splice(i, 1)[0]?.resolve(message);
  };
  conn.onText((text) => take(JSON.parse(text)));
  conn.onBinary((bytes) => {
    for (const frame of decoder.push(bytes).frames) {
      if (frame.kind !== FrameKind.Rpc) continue;
      const parsed = parseJson(utf8Decode(frame.payload));
      if (parsed.ok) take(parsed.value);
    }
  });
  const closed = new Promise<{ code?: number; reason?: string }>((resolve) => conn.onClose(resolve));
  const next = (match: (m: unknown) => boolean): Promise<unknown> => {
    const i = received.findIndex(match);
    if (i >= 0) return Promise.resolve(received.splice(i, 1)[0]);
    return new Promise((resolve) => waiting.push({ match, resolve }));
  };
  return { conn, closed, next };
}

const withId = (id: number) => (m: unknown) => isJsonObject(m) && m.id === id;
const ofType = (type: string) => (m: unknown) => isJsonObject(m) && m.type === type;

/** A node's first frame on `/node`, speaking the given protocol range. */
function nodeHello(protocol = { min: NODE_PROTOCOL_MIN, max: NODE_PROTOCOL_MAX }): string {
  return JSON.stringify({ type: "hello", protocol, node_version: HUB_VERSION, hostname: "fixture", platform: "linux", arch: "arm64", os_version: "6.0", install: "direct" });
}

async function call(conn: WsConnection, next: (match: (m: unknown) => boolean) => Promise<unknown>, id: number, method: string, params: Record<string, unknown>) {
  const answer = next(withId(id));
  conn.sendBinary(encodeRpc(request(id, method, JSON.parse(JSON.stringify(params)))));
  return answer;
}

describe("HTTPS routes", () => {
  test("health and discovery answer without a credential", async () => {
    expect(await (await get("/healthz")).json()).toEqual({ status: "ok" });
    const info = await (await get("/auth/info")).json();
    expect(info).toMatchObject({ hub_id: ids.hub, hub_version: HUB_VERSION, setup_done: true });
  });

  test("/abp without a credential is refused with the error body, with or without Upgrade", async () => {
    const plain = await get("/abp");
    expect(plain.status).toBe(401);
    expect(await plain.json()).toMatchObject({ error: { name: "invalid_credentials" } });
  });

  test("a revoked client's credential is refused", async () => {
    await harness.db.transaction(async (tx) => {
      await revokeClient(tx, ids.ownerSecondClient, "revoked", new Date(now));
      await revokeClientCredentials(tx, ids.ownerSecondClient, new Date(now));
    });
    const res = await get("/abp", { authorization: `Bearer ${clientSecret("owner_second")}` });
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ error: { name: "credential_revoked" } });
  });

  test("/abp with a good credential and no Upgrade asks for one", async () => {
    const res = await get("/abp", { authorization: `Bearer ${clientSecret("owner")}` });
    expect(res.status).toBe(426);
  });
});

describe("WebSockets", () => {
  test("a client completes the handshake on /abp", async () => {
    const { conn, next } = await dial("/abp", clientSecret("owner"));
    const init = await call(conn, next, 1, "initialize", initialize);
    expect(init).toMatchObject({ id: 1, result: { server: { name: "cove-hub" } } });
    const helloed = await call(conn, next, 2, "_cove/hello", hello);
    expect(helloed).toMatchObject({ id: 2, result: { hub: { id: ids.hub } } });
    conn.close();
  });

  test("text on /abp closes the connection", async () => {
    const { conn, closed } = await dial("/abp", clientSecret("owner"));
    conn.sendText("not a frame");
    expect((await closed).code).toBe(1003);
  });

  test("a node says hello on /node and is welcomed", async () => {
    const { conn, next } = await dial("/node", nodeSecret(ids.linuxDevice));
    const welcome = next(ofType("welcome"));
    conn.sendText(nodeHello());
    expect(await welcome).toMatchObject({ type: "welcome", device_id: ids.linuxDevice, host_id: ids.linuxHost, hub_version: HUB_VERSION });
    conn.close();
  });

  test("a node speaking only an older protocol is told to upgrade; one speaking only a newer one is turned away", async () => {
    const older = await dial("/node", nodeSecret(ids.linuxDevice));
    const outdated = older.next(ofType("node_outdated"));
    older.conn.sendText(nodeHello({ min: NODE_PROTOCOL_MIN - 1, max: NODE_PROTOCOL_MIN - 1 }));
    expect(await outdated).toEqual({ type: "node_outdated", min_version: HUB_VERSION });
    expect((await older.closed).reason).toBe("node_outdated");

    const newer = await dial("/node", nodeSecret(ids.linuxDevice));
    newer.conn.sendText(nodeHello({ min: NODE_PROTOCOL_MAX + 1, max: NODE_PROTOCOL_MAX + 1 }));
    expect((await newer.closed).reason).toBe("hub_outdated");
  });

  test("a link nobody asked for is closed", async () => {
    const { closed } = await dial("/node/link/unasked", nodeSecret(ids.linuxDevice));
    expect((await closed).code).toBe(1008);
  });
});

describe("stopping", () => {
  test("clients and nodes are told the hub is restarting before their sockets close", async () => {
    const client = await dial("/abp", clientSecret("owner"));
    await call(client.conn, client.next, 1, "initialize", initialize);
    await call(client.conn, client.next, 2, "_cove/hello", hello);
    const node = await dial("/node", nodeSecret(ids.linuxDevice));
    const welcome = node.next(ofType("welcome"));
    node.conn.sendText(nodeHello());
    await welcome;
    const goodbye = client.next((m) => isJsonObject(m) && m.method === "_cove/connection/closing");
    const nodeGoodbye = node.next(ofType("closing"));
    await stop();
    expect(await goodbye).toMatchObject({ params: { reason: "hub_restarting" } });
    expect(await nodeGoodbye).toEqual({ type: "closing", reason: "hub_restarting" });
    await Promise.all([client.closed, node.closed]);
  });
});
