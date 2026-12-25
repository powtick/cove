import { expect } from "bun:test";
import { CursorSchema, InitializeResultSchema, isJsonObject, type JsonObject, METHOD_CATEGORIES, METHODS } from "@agent-bridge/protocol";
import * as z from "zod";

import { ABP_POLICY, type AbpMethod, type AbpPolicy, DEFAULT_MODULES, HelloResultSchema, OPS, opMethod } from "../../src/ops/index.js";
import { COVE_API_VERSION } from "../../src/shared/constants.js";
import { type ContractTarget, expectError, readResult, rpc } from "./case.js";
import { agent, ids, later, now } from "./fixtures.js";
import { changes, subscriber, watch } from "./topics.js";

export const initialize = { protocol_versions: ["draft"], client: { name: "contract fixture", version: "9.0.0" } };
export const hello = { api: [COVE_API_VERSION], client: { kind: "desktop", version: initialize.client.version } };
const live = { session: ids.session };
const parts = [{ type: "text", text: "synthetic contract input" }];
const answer = { ...live, interaction: "fixture-interaction", occurrence: "fixture-occurrence" };

export const abpParams: Readonly<Record<AbpMethod, JsonObject>> = {
  initialize,
  ping: {},
  "hosts/list": {},
  "sessions/list": {},
  "sessions/watch": { watch: true },
  "sessions/import": {},
  "session/create": { agent, host: ids.personalHost, idempotency_key: ids.request },
  "session/resume": { session: ids.archivedSession, idempotency_key: ids.request },
  "session/adopt": { ...live, idempotency_key: ids.request },
  "session/close": { ...live, mode: "terminate" },
  "session/subscribe": live,
  "session/unsubscribe": live,
  "session/history": { ...live, before: "fixture-page", epoch: 1 },
  "session/turn": { ...live, turn: "fixture-turn", epoch: 1 },
  "item/content": { ...live, item: "fixture-item", field: "text" },
  "session/set_meta": { ...live, title: "Fixture title" },
  "session/prompt": { ...live, input_id: ids.request, parts },
  "session/steer": { ...live, input_id: ids.request, parts },
  "session/command": { ...live, input_id: ids.request, name: "fixture-command" },
  "session/interrupt": live,
  "session/agent_message": { ...live, agent: "fixture-child", text: "continue" },
  "session/background_stop": { ...live, task: "fixture-shell" },
  "input/cancel": { ...live, input_id: ids.request },
  "input/resume": live,
  "input/update": { ...live, input_id: ids.request, parts, expected_rev: 1 },
  "input/move": { ...live, input_id: ids.request },
  "input/send_now": { ...live, input_id: ids.request },
  "session/rewind": { ...live, preview: true, to: "fixture-turn" },
  "session/fork": { ...live, preview: true },
  "session/set_config": { ...live, id: "fixture-config", value: "fixture-value" },
  "session/action": { ...live, action: "fixture-action" },
  "interaction/respond": { ...answer, option: "allow" },
  "interaction/approve_edited": { ...answer, edited_input: {} },
  "interaction/release": answer,
  "terminal/attach": live,
  "terminal/detach": live,
  "terminal/resize": { ...live, cols: 80, rows: 24 },
  "terminal/take_control": live,
};

export const abpMethods = Object.keys(abpParams) as AbpMethod[];

function forwarded(target: ContractTarget) {
  if (target.takeForwarded === undefined) throw new Error("gateway checks require a trace at the gateway/aggregator seam");
  return target.takeForwarded();
}

export async function checkAbpPolicy(target: ContractTarget, method: AbpMethod): Promise<void> {
  const policy: AbpPolicy = ABP_POLICY[method];
  const peer = await target.open("owner", method === "initialize" ? "raw" : undefined);
  try {
    if (policy.kind !== "gateway") forwarded(target);
    const reply = await rpc(peer)(method, abpParams[method]);
    if (policy.kind === "reject") {
      expectError(reply, "forbidden", { category: METHOD_CATEGORIES[method] });
      expect(forwarded(target)).toHaveLength(0);
    } else if (policy.kind === "pass") {
      // Upstream can reject an action not supported by the fixture's agent. Admission is the assertion here.
      expect(forwarded(target).some((packet) => packet.method === method)).toBe(true);
      if (reply.error === undefined) readResult<unknown>(reply, METHODS[method].result);
    } else if (method === "initialize") {
      const result = readResult(reply, InitializeResultSchema);
      expect(result.protocol_version).toBe("draft");
      expect(result.capabilities).not.toHaveProperty("bridge.import@1");
    } else readResult<unknown>(reply, METHODS[method].result);
  } finally {
    await peer.close();
  }
}

export async function checkHandshake(target: ContractTarget): Promise<void> {
  const peer = await target.open("owner", "raw");
  try {
    const call = rpc(peer);
    expectError(await call(opMethod("domain/get"), {}), "not_initialized");
    readResult(await call("initialize", initialize), InitializeResultSchema);
    expectError(await call(opMethod("domain/get"), {}), "not_initialized");
    const greeting = readResult(await call(opMethod("hello"), hello), HelloResultSchema);
    expect(greeting).toMatchObject({ api: COVE_API_VERSION, hub: { id: ids.hub }, client: { id: ids.ownerClient, device: ids.personalDevice } });
    expect(greeting).not.toHaveProperty("member");
    expect(greeting.modules).toEqual(expect.arrayContaining([...DEFAULT_MODULES]));
    expect(greeting.server_time).toBe(now);
    readResult(await call(opMethod("domain/get"), {}), OPS["domain/get"].result);
  } finally {
    await peer.close();
  }
  const mismatch = await target.open("owner", "raw");
  try {
    const call = rpc(mismatch);
    readResult(await call("initialize", initialize), InitializeResultSchema);
    expectError(await call(opMethod("hello"), { ...hello, api: [COVE_API_VERSION + 1] }), "unsupported_version", { api: [COVE_API_VERSION] });
  } finally {
    await mismatch.close();
  }
}

export async function checkHelloOrder(target: ContractTarget): Promise<void> {
  const peer = await target.open("owner", "raw");
  try {
    expectError(await rpc(peer)(opMethod("hello"), hello), "not_initialized");
  } finally {
    await peer.close();
  }
}

export async function checkStamps(target: ContractTarget): Promise<void> {
  const peer = await target.open("owner");
  try {
    const call = rpc(peer);
    forwarded(target);
    const coveNamespace = "_cove";
    const fixtureNamespace = "_fixture";
    const spoof = { [coveNamespace]: { from: { kind: "device", device: ids.otherDevice }, injected: true }, [fixtureNamespace]: { kept: true } };
    await call("session/prompt", { ...abpParams["session/prompt"], ext: spoof });
    const prompt = forwarded(target).find((packet) => packet.method === "session/prompt");
    if (prompt === undefined || !isJsonObject(prompt.params)) throw new Error("prompt did not reach the aggregator");
    expect(prompt.params.ext).toEqual({
      [fixtureNamespace]: { kept: true },
      [coveNamespace]: { from: { kind: "device", device: ids.personalDevice, client: ids.ownerClient } },
    });
    expectError(await call("session/set_meta", { ...live, ext: { [coveNamespace]: null } }), "forbidden");
    expect(forwarded(target)).toHaveLength(0);
  } finally {
    await peer.close();
  }
}

const listCursor = z.object({ cursor: CursorSchema });
/** One domain, no per-person visibility: every client sees every session and every change, on its own connection. */
export async function checkSessionStreams(target: ContractTarget): Promise<void> {
  const owner = subscriber(await target.open("owner"));
  const second = subscriber(await target.open("owner_second"));
  const other = subscriber(await target.open("other"));
  try {
    const list = async (client: typeof owner) => {
      const reply = await client.call(opMethod("session/list"), {});
      return { page: readResult(reply, OPS["session/list"].result), cursor: listCursor.parse(reply.result).cursor };
    };
    const a = await list(owner);
    const b = await list(second);
    const c = await list(other);
    const sessionIds = (result: typeof a) => result.page.items.map((item) => item.summary.id);
    for (const result of [a, b, c]) {
      expect(sessionIds(result)).toContain(ids.session);
      expect(sessionIds(result)).toContain(ids.otherSession);
    }
    expect(sessionIds(a)).toEqual(sessionIds(b));
    expect(sessionIds(a)).toEqual(sessionIds(c));
    expect(a.cursor).toEqual(b.cursor);
    expect(a.cursor).toEqual(c.cursor);
    await watch(owner, "sessions", a.cursor);
    await watch(second, "sessions", b.cursor);
    await watch(other, "sessions", c.cursor);

    readResult(await owner.call(opMethod("session/mark_seen"), { session: ids.session, seen_at: now }), OPS["session/mark_seen"].result);
    const first = changes(owner.peer, "sessions");
    expect(first).toHaveLength(1);
    expect(first[0]?.cursor).toEqual({ epoch: a.cursor.epoch, seq: a.cursor.seq + 1 });
    expect(changes(second.peer, "sessions")).toEqual(first);
    expect(changes(other.peer, "sessions")).toEqual(first);

    readResult(await other.call(opMethod("session/mark_seen"), { session: ids.otherSession, seen_at: now }), OPS["session/mark_seen"].result);
    const next = changes(other.peer, "sessions");
    expect(next).toHaveLength(1);
    expect(next[0]?.cursor).toEqual({ epoch: a.cursor.epoch, seq: a.cursor.seq + 2 });
    expect(changes(owner.peer, "sessions")).toEqual(next);
    expect(changes(second.peer, "sessions")).toEqual(next);

    readResult(await second.call(opMethod("session/mark_seen"), { session: ids.session, seen_at: later }), OPS["session/mark_seen"].result);
    const last = changes(owner.peer, "sessions");
    expect(last).toHaveLength(1);
    expect(last[0]?.cursor).toEqual({ epoch: a.cursor.epoch, seq: a.cursor.seq + 3 });
    expect(changes(second.peer, "sessions")).toEqual(last);
    expect(changes(other.peer, "sessions")).toEqual(last);
    expect(sessionIds(await list(owner))).toEqual(sessionIds(a));
  } finally {
    await Promise.all([owner.peer.close(), second.peer.close(), other.peer.close()]);
  }
}

export async function checkRestart(target: ContractTarget): Promise<void> {
  const old = subscriber(await target.open("owner"));
  let after: z.output<typeof CursorSchema>;
  try {
    const listed = await old.call(opMethod("session/list"), {});
    after = listCursor.parse(listed.result).cursor;
    await watch(old, "sessions", after);
  } finally {
    await old.peer.close();
  }
  if (target.restartHub === undefined) throw new Error("restart acceptance needs the target to restart its dispatcher over the fixture store");
  await target.restartHub();
  const rejoined = subscriber(await target.open("owner"));
  try {
    const resumed = await watch(rejoined, "sessions", after);
    expect(resumed.reset).toBe(true);
    expect(resumed.cursor.epoch).not.toBe(after.epoch);
    const listed = readResult(await rejoined.call(opMethod("session/list"), {}), OPS["session/list"].result);
    expect(listed.items.map((item) => item.summary.id)).toContain(ids.session);
  } finally {
    await rejoined.peer.close();
  }
}
