// The hub's own ABP calls, end to end: `_cove/session/create` and `_cove/session/resume` from a client go through
// the gateway to the session handlers, which call the aggregator on the hub's own connection; the aggregator reaches
// a real bridge behind the personal node's links. A session whose process ends is archived on its own.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import type { World } from "@agent-bridge/conformance";
import { isJsonObject } from "@agent-bridge/protocol";

import type { HubApp } from "../../src/hub/app.js";
import { type ContractPeer, rpc } from "../contract/case.js";
import { ids, now } from "../contract/fixtures.js";
import { hello, initialize as initializeParams } from "../contract/gateway.js";
import { clientPeer, FakeNode } from "../contract/hub-peers.js";
import { openSchemaDatabase, type TestDatabase } from "../db/database.js";
import { startTestApp } from "./support/app.js";
import { serveLinks } from "./support/world-node.js";

/** `ext` namespace of Cove's stamps. */
const COVE = "_cove";

const cleanup = new AsyncDisposableStack();
let harness: TestDatabase;
let app: HubApp;
let node: FakeNode;
let world: World;
let owner: ContractPeer;

/** Lets the hub, its aggregator and the bridge catch up until `done` holds; a bounded number of rounds, no timers. */
async function until(done: () => boolean | Promise<boolean>): Promise<void> {
  for (let round = 0; round < 50; round++) {
    if (await done()) return;
    await app.idle();
    await world.settle();
  }
  throw new Error("the hub did not get there");
}

beforeAll(async () => {
  harness = cleanup.use(await openSchemaDatabase());
  app = await startTestApp(harness.db);
  cleanup.defer(() => app.close());
  node = new FakeNode(() => app, ids.personalDevice, ids.personalHost);
  cleanup.defer(() => node.setConnected(false));
  world = serveLinks(() => app, node, ids.personalHost, { now: () => Date.parse(now) });
  await node.setConnected(true);
  await until(() => app.aggregator.engine.hosts().some((h) => h.host.id === ids.personalHost && h.status === "connected"));
  owner = await clientPeer(app, { kind: "client", client: ids.ownerClient, device: ids.personalDevice }, "desktop");
  cleanup.defer(() => owner.close());
  const call = rpc(owner);
  await call("initialize", initializeParams);
  await call("_cove/hello", hello);
});

afterAll(() => cleanup.disposeAsync());

describe("session/create", () => {
  test("starts the session on the node with the launch stamped, and records it", async () => {
    const answer = await rpc(owner)("_cove/session/create", { request_id: "0190a8f0-0000-7000-9000-00000000c001", device: ids.personalDevice, agent: "echo", place: { workspace: ids.workspace } });
    const session = isJsonObject(answer.result) && isJsonObject(answer.result.session) ? String(answer.result.session.id) : undefined;
    expect(session).toBeString();
    const launched = world.launches.at(-1);
    expect(launched?.session).toBe(session);
    expect(launched?.ext).toMatchObject({ [COVE]: { launch: expect.any(String), created_by: { kind: "device", device: ids.personalDevice, client: ids.ownerClient } } });
    const row = await harness.db.query("select node_device_id, created_by from sessions where id = $1", [session ?? ""]);
    expect(row.rows[0]).toEqual({ node_device_id: ids.personalDevice, created_by: { kind: "device", device: ids.personalDevice, client: ids.ownerClient } });
  });

  test("an offline node is unreachable and nothing is recorded", async () => {
    await node.setConnected(false);
    await until(() => app.aggregator.engine.hosts().every((h) => h.host.id !== ids.personalHost || h.status !== "connected"));
    const before = world.launches.length;
    const answer = await rpc(owner)("_cove/session/create", { request_id: "0190a8f0-0000-7000-9000-00000000c002", device: ids.personalDevice, agent: "echo", place: { workspace: ids.workspace } });
    expect(answer).toMatchObject({ error: { data: { name: "host_unreachable" } } });
    expect(world.launches.length).toBe(before);
    await node.setConnected(true);
    await until(() => app.aggregator.engine.hosts().some((h) => h.host.id === ids.personalHost && h.status === "connected"));
  });
});
