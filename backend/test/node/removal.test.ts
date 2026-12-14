// A real node and hub: removing a device ends the agents its node runs. A connected node is told at once; a node that
// was offline then is told when it comes back, as it still presents the credential the removal revoked. What the node
// kept of those sessions is dropped, so the same machine joining again leaves the history the hub closed alone.
import { expect, test } from "bun:test";
import { access } from "node:fs/promises";
import { METHODS, SessionSummarySchema, utf8Encode } from "@agent-bridge/protocol";
import { insertSession } from "../../src/hub/db/repos/session-writes.js";
import type { NodeRuntime } from "../../src/node/runtime.js";
import { NODE_ROUTES } from "../../src/ops/http.js";
import { OPS } from "../../src/ops/index.js";
import { NODE_TICK_INTERVAL_MS } from "../../src/shared/constants.js";
import { readResult } from "../contract/case.js";
import { ids, now } from "../contract/fixtures.js";
import { HUB_VERSION } from "../contract/hub-fixture.js";
import type { Subscriber } from "../contract/topics.js";
import { probeAgent, RealHubNodeFixture } from "./real-hub-fixture.js";

const SESSION = "0190a8f0-0000-7000-b000-000000000101";
const identity = { device: ids.linuxDevice, host: ids.linuxHost };
const owner = { kind: "client", client: ids.ownerClient, device: ids.personalDevice } as const;

async function launchAndAsk(f: RealHubNodeFixture, node: NodeRuntime): Promise<void> {
  await insertSession(f.db, { id: SESSION, device: ids.linuxDevice, created_by: { kind: "device", device: ids.personalDevice, client: ids.ownerClient } }, new Date(now));
  const launch = await node.launcher.launch(SESSION, { abp_session: SESSION, mode: "new" }, { program: probeAgent, args: [], env: {} }, {});
  if (!launch.ok || launch.run === undefined || launch.terminal === undefined) throw new Error("fixture terminal did not start");
  await node.bridge.openSession({ id: SESSION, source: "terminal", agent: probeAgent, run: launch.run, terminal: launch.terminal });
  const asked = await node.bridge.onSessionHook(SESSION, utf8Encode(JSON.stringify({ event: "PermissionRequest", session_id: SESSION, id: "permission", tool: "fixture", subagent: true })));
  expect(asked.status).toBe(200);
  await node.bridge.idle();
  await f.scheduler.advanceBy(NODE_TICK_INTERVAL_MS);
  await node.bridge.idle();
  await f.wire.settled();
  await f.hub.idle();
}

/** Resolves once the node closes the session because its program ended. */
function closedOn(node: NodeRuntime): Promise<void> {
  const closed = Promise.withResolvers<void>();
  node.bridge.onInput((input) => {
    if (input.type === "close_session" && input.session === SESSION) closed.resolve();
  });
  return closed.promise;
}

async function remove(f: RealHubNodeFixture): Promise<void> {
  const { outcome, effects } = await f.hub.gateway.calls.call(owner, "node/remove", { request_id: "remove-linux-node", device: ids.linuxDevice });
  expect(outcome).toEqual({ ok: true, value: { ended_sessions: 1 } });
  await f.hub.gateway.applyEffects(effects);
  await f.hub.idle();
}

/** Closed in the hosted store, and nothing waits in what a client is served (its state there is unknown: the host is not connected). */
async function expectClosedOnHub(f: RealHubNodeFixture, client: Subscriber): Promise<void> {
  const row = (await f.db.query("select summary from abp_summaries where session = $1", [SESSION])).rows[0];
  expect(SessionSummarySchema.parse(JSON.parse(String(row?.summary)))).toMatchObject({ archived_at: expect.any(String), pending_interactions: 0, state: { presence: "exited" } });
  const snapshot = readResult(await client.call("session/subscribe", { session: SESSION }), METHODS["session/subscribe"].result);
  expect(snapshot).toMatchObject({ mode: "snapshot", snapshot: { session: { archived_at: expect.any(String) }, interactions: [{ id: "permission", state: "cancelled" }] } });
}

/** The session's hosted history: its events and its summary, as stored. */
async function hosted(f: RealHubNodeFixture): Promise<unknown> {
  const events = await f.db.query("select epoch, seq, envelope from abp_events where session = $1 order by epoch, seq", [SESSION]);
  const summary = await f.db.query("select archived, summary from abp_summaries where session = $1", [SESSION]);
  return { events: events.rows, summary: summary.rows };
}

/** The same machine joins again with a fresh join code: the hub hands it a new credential for its old device and host. */
async function rejoin(f: RealHubNodeFixture): Promise<string> {
  const { outcome } = await f.hub.gateway.calls.call(owner, "node/create_join", { request_id: "rejoin-linux" });
  if (!outcome.ok) throw new Error(outcome.error);
  const { command, token } = OPS["node/create_join"].result.parse(outcome.value);
  expect(command).toEndWith("/install.sh | sh");
  expect(command).not.toContain(token);
  const body = { node_version: HUB_VERSION, hostname: "fixture", platform: "linux", arch: "x64", os_version: "6.1", hardware_id: "fixture-hw-linux", install: "direct", token };
  const response = await f.http(new Request("https://hub.invalid/node/join", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
  const joined = NODE_ROUTES["POST /node/join"].response.parse(await response.json());
  expect([joined.device_id, joined.host_id]).toEqual([ids.linuxDevice, ids.linuxHost]);
  return joined.credential;
}

async function withHub(run: (f: RealHubNodeFixture, client: Subscriber) => Promise<void>): Promise<void> {
  const f = await RealHubNodeFixture.create();
  try {
    await f.startHub();
    const client = await f.openOwner();
    try {
      await run(f, client);
    } finally {
      await client.peer.close();
    }
  } finally {
    await f.close();
  }
}

test("a connected node is told it was removed and ends its agents; the hub closes the session, and the same machine joining again ships nothing of it", () =>
  withHub(async (f, client) => {
    const node = await f.startNode({ identity });
    await f.waitForLinks(node);
    await launchAndAsk(f, node);
    const closed = closedOn(node);

    await remove(f);
    await closed;
    await node.removed;
    expect(node.control.state).toBe("stopped");
    expect(node.identity.current).toBeUndefined();
    await expect(access(node.paths.identityFile)).rejects.toThrow();
    expect(f.wire.down.filter((frame) => frame.type === "node_removed")).toHaveLength(1);
    await expectClosedOnHub(f, client);

    // The node wrote the exit of its own; none of it may reach the history the hub closed.
    await node.bridge.idle();
    const closedHistory = await hosted(f);
    const credential = await rejoin(f);
    await node.stop();
    node.terminals.close();
    const back = await f.startNode({ identity: { ...identity, credential } });
    await f.waitForLinks(back);
    await f.hub.idle();
    expect(back.control.state).not.toBe("removed");
    expect(await hosted(f)).toEqual(closedHistory);
  }));

test("a node offline when it was removed is told when it comes back, and ends the agents that kept running", () =>
  withHub(async (f, client) => {
    const first = await f.startNode({ identity });
    await f.waitForLinks(first);
    await launchAndAsk(f, first);
    await first.stop();
    first.terminals.close();
    await f.wire.settled();

    await remove(f);
    expect(f.wire.down.filter((frame) => frame.type === "node_removed")).toHaveLength(0);
    await expectClosedOnHub(f, client);

    let closed: Promise<void> | undefined;
    const back = await f.startNode({
      identity,

      configure: async (next) => {
        closed = closedOn(next);
      },
    });
    expect(back.reattachedTerminals.map((terminal) => [terminal.session, terminal.alive])).toEqual([[SESSION, true]]);
    await closed;
    await back.removed;
    expect(back.control.state).toBe("stopped");
    expect(back.identity.current).toBeUndefined();
    expect(f.wire.down.filter((frame) => frame.type === "node_removed")).toHaveLength(1);
  }));
