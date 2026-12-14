import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ShippedStore } from "@agent-bridge/bridge";

import { ControlLink } from "../../src/node/hub-link/control.js";
import { LinkManager } from "../../src/node/hub-link/links.js";
import { FileOutbox } from "../../src/node/hub-link/outbox.js";
import { RequestLedger } from "../../src/node/requests/ledger.js";
import { IdentityStore } from "../../src/node/storage/identity.js";
import { createNodePaths } from "../../src/node/storage/paths.js";
import { type NodeToHub, NodeToHubSchema } from "../../src/ops/node-control.js";
import { HUB_ADDRESS_INTERVAL_MS, NODE_PROTOCOL_MIN, NODE_RECONNECT_INITIAL_MS } from "../../src/shared/constants.js";
import { FakeClock, FakeScheduler, FakeWsDialer, flushMicrotasks } from "./helpers.js";

const local = "127.0.0.1:47600";
const fingerprint = Buffer.alloc(32).toString("base64");
const vpn = "100.101.102.103";
const lan = "192.168.1.9";
const welcome = { type: "welcome", protocol: NODE_PROTOCOL_MIN, device_id: "d1", device_name: "Host", host_id: "h1", hub_version: "1.0.0", addrs: [local], resources_interval_s: 60 };

async function startLink(cleanup: AsyncDisposableStack, readNetworkHosts: () => Promise<string[]>) {
  const dir = await mkdtemp(join(tmpdir(), "cove-node-address-"));
  cleanup.defer(() => rm(dir, { recursive: true, force: true }));
  const clock = new FakeClock();
  const scheduler = new FakeScheduler(clock);
  const dialer = new FakeWsDialer();
  const paths = createNodePaths(dir);
  const identity = new IdentityStore(paths.identityFile);
  await identity.save({ format: 1, device_id: "d1", host_id: "h1", credential: "test", hub: { id: "hub", addrs: [local], fingerprint } });
  const store = await ShippedStore.open(new FileOutbox({ dir: paths.outboxDir }), { host: "h1", clock });
  const ledger = new RequestLedger({ path: paths.requestsFile, clock });
  await ledger.load();
  const link = new ControlLink({
    dialer,
    scheduler,
    identity,
    ledger,
    links: new LinkManager({ dialer, store, getBridge: () => undefined }),
    readFacts: async () => ({ node_version: "1.0.0", hostname: "Host", platform: "macos", arch: "arm64", os_version: "26", install: "direct" }),
    readNetworkHosts,
    onOpCall: async () => ({ ok: true, result: {} }),
  });
  cleanup.defer(() => link.stop());
  link.start();
  await flushMicrotasks();
  return { link, dialer, scheduler, identity };
}

test("only the host welcome starts reporting and the node keeps its loopback route through interface changes", async () => {
  await using cleanup = new AsyncDisposableStack();
  let hosts = [lan, vpn];
  let reads = 0;
  const { link, dialer, scheduler, identity } = await startLink(cleanup, async () => {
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
  expect(link.currentAddr).toBe(local);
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
