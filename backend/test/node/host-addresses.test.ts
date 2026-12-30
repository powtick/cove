import { expect, spyOn, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ShippedStore } from "@agent-bridge/bridge";

import { ControlLink } from "../../src/node/hub-link/control.js";
import { HubClient } from "../../src/node/hub-link/hub-client.js";
import { LinkManager } from "../../src/node/hub-link/links.js";
import { FileOutbox } from "../../src/node/hub-link/outbox.js";
import { RequestLedger } from "../../src/node/requests/ledger.js";
import { IdentityStore } from "../../src/node/storage/identity.js";
import { createNodePaths } from "../../src/node/storage/paths.js";
import { type NodeToHub, NodeToHubSchema } from "../../src/ops/node-control.js";
import type { WsConnection } from "../../src/platform/socket.js";
import { HUB_ADDRESS_INTERVAL_MS, HUB_CONTROL_PING_MS, NODE_PROTOCOL_MIN, NODE_RECONNECT_INITIAL_MS } from "../../src/shared/constants.js";
import { createFakeWsPair, FakeClock, FakeScheduler, FakeWsDialer, type FakeWsPeer, flushMicrotasks } from "./helpers.js";

const local = "127.0.0.1:47600";
const fingerprint = Buffer.alloc(32).toString("base64");
const vpn = "100.101.102.103";
const lan = "192.168.1.9";
const welcome = { type: "welcome", protocol: NODE_PROTOCOL_MIN, device_id: "d1", device_name: "Host", host_id: "h1", hub_version: "1.0.0", addrs: [local], resources_interval_s: 60 };

async function startLink(
  cleanup: AsyncDisposableStack,
  readNetworkHosts: () => Promise<string[]>,
  wrap?: (peer: FakeWsPeer) => WsConnection,
  addrs: string[] = [local],
  http?: import("../../src/platform/http.js").NodeHttpClient,
) {
  const dir = await mkdtemp(join(tmpdir(), "cove-node-address-"));
  cleanup.defer(() => rm(dir, { recursive: true, force: true }));
  const clock = new FakeClock();
  const scheduler = new FakeScheduler(clock);
  const dialer = new FakeWsDialer();
  if (wrap)
    dialer.setHandler((options) => {
      const peer = createFakeWsPair(options);
      dialer.history.push(peer);
      return wrap(peer);
    });
  const paths = createNodePaths(dir);
  const identity = new IdentityStore(paths.identityFile);
  await identity.save({ format: 1, device_id: "d1", host_id: "h1", credential: "test", hub: { id: "hub", addrs, fingerprint } });
  const store = await ShippedStore.open(new FileOutbox({ dir: paths.outboxDir }), { host: "h1", clock });
  const ledger = new RequestLedger({ path: paths.requestsFile, clock });
  await ledger.load();
  const hub = new HubClient({ dialer, http: http ?? { download: () => Promise.reject(new Error("no download expected")) }, identity, clock, scheduler });
  const link = new ControlLink({
    hub,
    scheduler,
    identity,
    ledger,
    links: new LinkManager({ hub, store, getBridge: () => undefined }),
    readFacts: async () => ({ node_version: "1.0.0", hostname: "Host", platform: "macos", arch: "arm64", os_version: "26", install: "direct" }),
    readNetworkHosts,
    onOpCall: async () => ({ ok: true, result: {} }),
  });
  cleanup.defer(() => link.stop());
  link.start();
  await flushMicrotasks();
  return { link, hub, dialer, scheduler, identity, paths };
}

test("a welcome saves the new list once, keeps the pin and retires the last route after a successful restart", async () => {
  await using cleanup = new AsyncDisposableStack();
  const { link, dialer, identity, paths } = await startLink(cleanup, async () => []);
  const next = [lan + ":47600"];
  const write = spyOn(identity, "updateHub");
  const saved = () => new IdentityStore(paths.identityFile).load();
  dialer.history[0]?.server.sendText(JSON.stringify({ ...welcome, addrs: next, fingerprint: "ignored" }));
  await link.idle();
  expect((await saved())?.hub).toEqual({ id: "hub", addrs: next, fallback: local, fingerprint });
  expect(write).toHaveBeenCalledTimes(1);
  link.stop();
  await identity.load();
  link.start();
  await flushMicrotasks();
  const peer = dialer.history.at(-1);
  expect(peer?.options.url).toBe("wss://" + next[0] + "/node");
  peer?.server.sendText(JSON.stringify({ ...welcome, addrs: next }));
  await link.idle();
  expect((await saved())?.hub).toEqual({ id: "hub", addrs: next, fingerprint });
  expect(write).toHaveBeenCalledTimes(2);
  for (const addrs of [[], [local], ["[::1]:47600"], next]) {
    peer?.server.sendText(JSON.stringify({ type: "addrs_changed", addrs, fingerprint }));
  }
  await link.idle();
  expect(write).toHaveBeenCalledTimes(2);
  peer?.server.sendText(JSON.stringify({ type: "addrs_changed", addrs: [vpn + ":47600"], fingerprint }));
  await link.idle();
  expect((await saved())?.hub).toMatchObject({ addrs: [vpn + ":47600"], fallback: next[0] });
});

test("an empty, unchanged or loopback-only welcome does not replace a remote route or touch disk", async () => {
  for (const addrs of [[], [local], [lan + ":47600"]]) {
    await using cleanup = new AsyncDisposableStack();
    const { link, identity, dialer } = await startLink(cleanup, async () => [], undefined, [lan + ":47600"]);
    const write = spyOn(identity, "updateHub");
    dialer.history[0]?.server.sendText(JSON.stringify({ ...welcome, addrs }));
    await link.idle();
    expect(identity.current?.hub.addrs).toEqual([lan + ":47600"]);
    expect(write).not.toHaveBeenCalled();
  }
});

test("a failed write leaves the control connection usable and a later report can retry", async () => {
  await using cleanup = new AsyncDisposableStack();
  const { link, identity, dialer } = await startLink(cleanup, async () => []);
  const write = spyOn(identity, "updateHub").mockRejectedValueOnce(new Error("disk full"));
  const addrs = [lan + ":47600"];
  dialer.history[0]?.server.sendText(JSON.stringify({ ...welcome, addrs }));
  await link.idle();
  expect(link.connected).toBe(true);
  expect(write).toHaveBeenCalledTimes(1);
  dialer.history[0]?.server.sendText(JSON.stringify({ type: "addrs_changed", addrs, fingerprint }));
  await link.idle();
  expect(write).toHaveBeenCalledTimes(2);
  expect(identity.current?.hub.addrs).toEqual(addrs);
});

test("only the host welcome starts reporting and the node keeps its loopback route through interface changes", async () => {
  await using cleanup = new AsyncDisposableStack();
  let hosts = [lan, vpn];
  let reads = 0;
  const { link, hub, dialer, scheduler, identity } = await startLink(cleanup, async () => {
    reads++;
    return hosts;
  });
  const ordinary = dialer.history[0]?.server;
  if (!ordinary) throw new Error("missing ordinary connection");
  ordinary.sendText(JSON.stringify(welcome));
  await scheduler.advanceBy(HUB_ADDRESS_INTERVAL_MS);
  expect(link.connected).toBe(true);
  expect(reads).toBe(0);
  ordinary.close();
  await scheduler.advanceBy(NODE_RECONNECT_INITIAL_MS);
  await flushMicrotasks();
  const host = dialer.history[1]?.server;
  if (!host) throw new Error("missing host connection");
  const sent: NodeToHub[] = [];
  host.onText((text) => sent.push(NodeToHubSchema.parse(JSON.parse(text))));
  host.sendText(JSON.stringify({ ...welcome, addrs: [lan + ":47600"], report_host_addresses: true }));
  await link.idle();
  expect(sent).toEqual([{ type: "host_addresses", hosts }]);
  hosts = [vpn, lan];
  await scheduler.advanceBy(HUB_ADDRESS_INTERVAL_MS);
  await link.idle();
  expect(sent).toHaveLength(1);
  hosts = [vpn];
  await scheduler.advanceBy(HUB_ADDRESS_INTERVAL_MS);
  await link.idle();
  expect(sent[1]).toEqual({ type: "host_addresses", hosts });
  host.sendText(JSON.stringify({ type: "addrs_changed", addrs: [vpn + ":47600"], fingerprint }));
  await link.idle();
  expect(hub.addr).toBe(local);
  expect(identity.current?.hub.addrs).toEqual([local]);
  host.close();
  await scheduler.advanceBy(HUB_ADDRESS_INTERVAL_MS);
  expect(reads).toBe(3);
  expect(dialer.history[2]?.options.url).toBe("wss://" + local + "/node");
});

test("node_outdated stops host address sampling even if the process stays alive", async () => {
  await using cleanup = new AsyncDisposableStack();
  let reads = 0;
  const { link, dialer, scheduler } = await startLink(cleanup, async () => [++reads === 1 ? lan : vpn]);
  const host = dialer.history[0]?.server;
  if (!host) throw new Error("missing host connection");
  const sent: NodeToHub[] = [];
  host.onText((text) => sent.push(NodeToHubSchema.parse(JSON.parse(text))));
  host.sendText(JSON.stringify({ ...welcome, report_host_addresses: true }));
  await link.idle();
  expect(sent).toEqual([{ type: "host_addresses", hosts: [lan] }]);
  host.sendText(JSON.stringify({ type: "node_outdated", min_version: "9.9.9" }));
  await scheduler.advanceBy(HUB_ADDRESS_INTERVAL_MS);
  await link.idle();
  expect(reads).toBe(1);
  expect(sent).toHaveLength(1);
});

test("a control connection that falls silent is given up after two unanswered pings and opened again", async () => {
  await using cleanup = new AsyncDisposableStack();
  let pings = 0;
  let activity: () => void = () => undefined;
  const { hub, link, dialer, scheduler } = await startLink(
    cleanup,
    async () => [lan],
    (peer) => ({
      ...peer.client,
      ping: () => {
        pings++;
      },
      onActivity: (listener) => {
        activity = listener;
        return () => undefined;
      },
    }),
  );
  dialer.history[0]?.server.sendText(JSON.stringify(welcome));
  expect(link.connected).toBe(true);
  for (let i = 1; i <= 4; i++) {
    await scheduler.advanceBy(HUB_CONTROL_PING_MS);
    expect(pings).toBe(i);
    activity();
  }
  let closed = false;
  dialer.history[0]?.server.onClose(() => {
    closed = true;
  });
  await scheduler.advanceBy(2 * HUB_CONTROL_PING_MS);
  expect([link.connected, closed]).toEqual([true, false]);
  await scheduler.advanceBy(HUB_CONTROL_PING_MS);
  expect([link.connected, closed]).toEqual([false, true]);
  expect(hub.addr).toBe(local);
  await scheduler.advanceBy(NODE_RECONNECT_INITIAL_MS);
  expect(dialer.history).toHaveLength(2);
});

test.each([false, true])("a Docker host without a verified loopback retains the working route (advertised local: %s)", async (listed) => {
  await using cleanup = new AsyncDisposableStack();
  const old = "vpn.example:443";
  const { link, identity, dialer } = await startLink(cleanup, async () => [], undefined, listed ? [old, local] : [old]);
  dialer.history[0]?.server.sendText(JSON.stringify({ ...welcome, addrs: [local, lan + ":47600"], report_host_addresses: true }));
  await link.idle();
  expect(identity.current?.hub.addrs).toEqual([lan + ":47600"]);
  expect(identity.current?.hub.fallback).toBe(old);
  dialer.history[0]?.server.sendText(JSON.stringify({ type: "addrs_changed", addrs: [vpn + ":47600"], fingerprint }));
  await link.idle();
  expect(identity.current?.hub).toMatchObject({ addrs: [vpn + ":47600"], fallback: old });
});

test("a pinned probe checks identity and an active download defers an ordinary reconnect", async () => {
  await using cleanup = new AsyncDisposableStack();
  const relay = "relay:8443",
    direct = lan + ":47600";
  const file = Promise.withResolvers<{ ok: boolean; status: number }>();
  let id = "wrong",
    checks = 0;
  const { link, hub, dialer, scheduler, identity } = await startLink(cleanup, async () => [lan], undefined, [relay], {
    async download({ url, bearerToken, fingerprint: pin, signal }) {
      if (url.endsWith("/file")) return file.promise;
      expect(bearerToken).toBeUndefined();
      expect(pin).toBe(fingerprint);
      expect(signal?.aborted).toBe(false);
      const health = url.endsWith("/healthz");
      if (health) checks++;
      return {
        ok: true,
        status: 200,
        bytes: Buffer.from(
          JSON.stringify(health ? { status: "ok" } : { hub_id: id, domain_name: "d", hub_version: "1.0.0", api: { min: 1, max: 1 }, min_client: { desktop: "1", ios: "1" }, setup_done: true }),
        ),
      };
    },
  });
  const updated = { ...welcome, addrs: [direct, relay], relay_addr: relay };
  dialer.history[0]?.server.sendText(JSON.stringify(updated));
  await link.idle();
  hub.recovery.changed();
  await flushMicrotasks();
  expect(link.connected).toBe(true);
  const transfer = hub.download("/file");
  id = "hub";
  await scheduler.advanceBy(30_000);
  expect(checks).toBe(2);
  expect(dialer.history.length).toBe(1);
  expect(link.connected).toBe(true);
  file.resolve({ ok: true, status: 200 });
  await transfer;
  expect(link.connected).toBe(false);
  await scheduler.advanceBy(NODE_RECONNECT_INITIAL_MS);
  expect(dialer.history.map((p) => new URL(p.options.url).host)).toEqual([relay, direct]);
  link.stop();
  await identity.load();
  link.start();
  await flushMicrotasks();
  expect(dialer.history.slice(2).map((p) => new URL(p.options.url).host)).toEqual([direct]);
});
