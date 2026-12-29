// A message to a session whose node is offline is not sent and not kept (docs/architecture/boundary.md
// “Where the gateway sits, what it does”): the App's `session/prompt` and a `cove send` forwarded by another node both get `host_unreachable` at
// once, and nothing waits at the hub for the node to come back.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import type { World } from "@agent-bridge/conformance";

import type { HubApp } from "../../../src/hub/app.js";
import { NODE_PROTOCOL_STEER } from "../../../src/shared/constants.js";
import { type ContractPeer, expectError, rpc } from "../../contract/case.js";
import { ids, now } from "../../contract/fixtures.js";
import { hello, initialize as initializeParams } from "../../contract/gateway.js";
import { hubDatabaseTemplate } from "../../contract/hub-database.js";
import { clientPeer, FakeNode } from "../../contract/hub-peers.js";
import { type TestDatabase, useDatabaseTemplate } from "../../db/database.js";
import { runTestApp } from "../support/app.js";
import { serveLinks } from "../support/world-node.js";

const openSeeded = useDatabaseTemplate(hubDatabaseTemplate);
let harness: TestDatabase;
let app: HubApp;
let node: FakeNode;
let world: World;
let owner: ContractPeer;
let session: string;

/** Lets the hub, its aggregator and the bridge catch up until `done` holds; a bounded number of rounds, no timers. */
async function until(done: () => boolean | Promise<boolean>): Promise<void> {
  for (let round = 0; round < 50; round++) {
    if (await done()) return;
    await app.idle();
    await world.settle();
  }
  throw new Error("the hub did not get there");
}

const connected = () => app.aggregator.engine.hosts().some((h) => h.host.id === ids.personalHost && h.status === "connected");

function prompt(inputId: string) {
  return { session, input_id: inputId, parts: [{ type: "text", text: "sent while the device is offline" }] };
}

async function kept(inputId: string): Promise<number> {
  return (await harness.db.query("select id from jobs where dedupe_key = $1", [inputId])).rows.length;
}

beforeAll(async () => {
  harness = await openSeeded();
  app = await runTestApp(harness.db, {});
  node = new FakeNode(() => app, ids.personalDevice, ids.personalHost);
  world = serveLinks(() => app, node, ids.personalHost, { now: () => Date.parse(now) });
  await node.setConnected(true);
  await until(connected);
  owner = await clientPeer(app, { kind: "client", client: ids.ownerClient, device: ids.personalDevice }, "desktop");
  const call = rpc(owner);
  await call("initialize", initializeParams);
  await call("_cove/hello", hello);
  session = ids.session;
  await node.setConnected(false);
  await until(() => !connected());
});

afterAll(async () => {
  await owner.close();
  await app.close();
  await harness.close();
});

describe("a message to a device not updated yet", () => {
  const steer = { ...prompt("0190a8f0-0000-7000-9000-00000000d004"), when_busy: "steer" };
  const answers = async (protocol: number) => {
    const old = new FakeNode(() => app, ids.personalDevice, ids.personalHost, { min: protocol, max: protocol });
    await old.setConnected(true);
    try {
      expect(await old.waitFor("welcome")).toMatchObject({ protocol });
      const names: unknown[] = [];
      for (const params of [steer, prompt("0190a8f0-0000-7000-9000-00000000d005")]) {
        const answer = await old.cli({ kind: "device" }, "session/prompt", { ...params, session });
        names.push(answer.type === "cli_call_result" && !answer.ok && answer.error.name);
      }
      return names;
    } finally {
      await old.setConnected(false);
    }
  };

  // No bridge is behind either node: what the gateway lets through ends there.
  test("stays connected, and only sending now in one request is refused", async () => {
    expect(await answers(NODE_PROTOCOL_STEER - 1)).toEqual(["capability_missing", "host_unreachable"]);
    expect(await answers(NODE_PROTOCOL_STEER)).toEqual(["host_unreachable", "host_unreachable"]);
  });
});

describe("a message to an offline device", () => {
  test("from the App: host_unreachable at once, nothing kept", async () => {
    expectError(await rpc(owner)("session/prompt", prompt("0190a8f0-0000-7000-9000-00000000d002")), "host_unreachable");
    expect(await kept("0190a8f0-0000-7000-9000-00000000d002")).toBe(0);
  });

  test("from `cove send` on another device: host_unreachable at once, nothing kept", async () => {
    const other = new FakeNode(() => app, ids.linuxDevice, ids.linuxHost);
    await other.setConnected(true);
    try {
      const answer = await other.cli({ kind: "device" }, "session/prompt", prompt("0190a8f0-0000-7000-9000-00000000d003"));
      expect(answer).toMatchObject({ type: "cli_call_result", ok: false, error: { name: "host_unreachable" } });
      expect(await kept("0190a8f0-0000-7000-9000-00000000d003")).toBe(0);
    } finally {
      await other.setConnected(false);
    }
  });
});
