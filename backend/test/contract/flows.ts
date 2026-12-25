import { expect } from "bun:test";
import { CursorSchema, ForkPreviewSchema, isJsonObject, type JsonObject, SessionResultSchema } from "@agent-bridge/protocol";

import { OPS, opMethod } from "../../src/ops/index.js";
import { HubToNodeSchema, NODE_REQUESTS, type NodeToHub } from "../../src/ops/node-control.js";
import { FS_EDIT_MAX_BYTES, RESOURCES_INTERVAL_S, RESOURCES_LIVE_INTERVAL_S } from "../../src/shared/constants.js";
import { type ContractPeer, type ContractTarget, expectError, readResult, rpc } from "./case.js";
import { type Actor, agent, branch, deviceName, ids, later, newerVersion, now, path, serviceKey } from "./fixtures.js";
import { operationFixtures } from "./operations.js";
import { changes, contains, subscriber, unwatch, watch } from "./topics.js";

async function withPeer(target: ContractTarget, actor: Actor, exercise: (call: ReturnType<typeof rpc>, peer: ContractPeer) => Promise<void>) {
  const peer = await target.open(actor);
  try {
    await exercise(rpc(peer), peer);
  } finally {
    await peer.close();
  }
}

function nodeTrace(target: ContractTarget, device: string) {
  if (target.nodeControl === undefined) throw new Error("the selected suite needs outgoing node control frames");
  const control = target.nodeControl(device);
  let seen = control.trace().length;
  return () => {
    const snapshot = control.trace();
    const recent = snapshot.slice(seen);
    seen = snapshot.length;
    return recent.map((message) => HubToNodeSchema.parse(message));
  };
}

async function sendNode(target: ContractTarget, device: string, message: NodeToHub) {
  if (target.sendNode === undefined) throw new Error("the selected suite needs incoming node control frames");
  return target.sendNode(device, message);
}

export async function checkNodeSampling(target: ContractTarget) {
  const peer = await target.open("owner");
  try {
    const client = subscriber(peer);
    const outgoing = nodeTrace(target, ids.personalDevice);
    const rates = () => outgoing().flatMap((frame): number[] => (frame.type === "resources_rate" && typeof frame.interval_s === "number" ? [frame.interval_s] : []));
    rates();
    await watch(client, "device_resources", undefined, undefined, true);
    expect(rates()).toEqual([RESOURCES_LIVE_INTERVAL_S]);
    await unwatch(client, "device_resources");
    expect(rates()).toEqual([RESOURCES_INTERVAL_S]);

    const listed = readResult(await client.call(opMethod("device/list"), {}), OPS["device/list"].result);
    await watch(client, "devices", listed.cursor);
    await sendNode(target, ids.personalDevice, {
      type: "agents_probed",
      agents: [{ agent, name: "Fixture agent", installed: true, installable: false, login: { state: "required" }, checked_at: now }],
    });
    const updates = changes(peer, "devices");
    expect(updates.some((entry) => contains(entry.raw, { upserts: [{ id: ids.personalDevice, node: { agents: [{ agent, login: { state: "required" } }] } }] }))).toBe(true);
  } finally {
    await peer.close();
  }
}

export async function checkLaunchOwnership(target: ContractTarget) {
  const query = { type: "launch_params", id: ids.request, session: ids.inFlightSession, launch_id: ids.launch } as const;
  const granted = HubToNodeSchema.parse(await sendNode(target, ids.personalDevice, query));
  if (granted.type !== "launch_params_result" || granted.ok !== true || !("result" in granted)) throw new Error("the node that owns an in-flight launch did not receive parameters");
  expect(granted.id).toBe(query.id);
  expect(NODE_REQUESTS.launch_params.result.parse(granted.result).subdir).toBe("docs");
  const denied = HubToNodeSchema.parse(await sendNode(target, ids.otherDevice, { ...query, id: ids.secondRequest }));
  if (denied.type !== "launch_params_result" || denied.ok !== false || !("error" in denied) || !isJsonObject(denied.error))
    throw new Error("a different node received the in-flight launch parameters");
  expect(denied.error.name).toBe("forbidden");
}

export async function checkFailedLaunchDoesNotMakeAnotherWorktree(target: ContractTarget) {
  await withPeer(target, "owner", async (call) => {
    const outgoing = nodeTrace(target, ids.personalDevice);
    const params = { request_id: ids.request, device: ids.personalDevice, agent, place: { new_worktree: { workspace: ids.workspace, branch: { new: branch } } } };
    const first = await call(opMethod("session/create"), params);
    expectError(first, "worktree_created_session_failed", { worktree: { branch } });
    const kept = first.error?.data.worktree;
    if (kept === undefined) throw new Error("the launch failure did not return its worktree");
    const repeated = await call(opMethod("session/create"), params);
    expectError(repeated, "worktree_created_session_failed", { worktree: { branch } });
    expect(repeated.error?.data.worktree?.id).toBe(kept.id);
    // A definite launch failure can send the same worktree step again. The node must not make another one.
    const keys = outgoing().flatMap((frame) => (frame.type === "op_call" && frame.op === "worktree/create" ? [frame.request_id] : []));
    expect([...new Set(keys)]).toEqual([`${ids.request}/worktree`]);
    const workspaces = readResult(await call(opMethod("worktree/list"), { device: ids.personalDevice }), OPS["worktree/list"].result);
    const trees = workspaces.items.flatMap((entry) => entry.worktrees).filter((tree) => tree.branch === branch);
    expect(trees.map((tree) => tree.id)).toEqual([kept.id]);
  });
}

export async function checkSessionSearch(target: ContractTarget) {
  await withPeer(target, "owner", async (call) => {
    const list = opMethod("session/list");
    const initial = await call(list, {});
    expect(CursorSchema.safeParse(readResult(initial, OPS["session/list"].result).cursor).success).toBe(true);
    // Title, repository and branch are shared by the fixtures; the device name picks the sessions on one device.
    for (const query of ["Unique fixture title", "fixture/project", "main"]) {
      const reply = await call(list, { query });
      const found = readResult(reply, OPS["session/list"].result);
      expect(found.items.some((item) => item.summary.id === ids.session)).toBe(true);
      expect(found.items.some((item) => item.summary.id === ids.otherSession)).toBe(true);
      expect(found.items.some((item) => item.summary.id === ids.archivedSession)).toBe(false);
      expect(reply.result).not.toHaveProperty("cursor");
    }
    const byDevice = await call(list, { query: deviceName });
    expect(readResult(byDevice, OPS["session/list"].result).items.map((item) => item.summary.id)).toEqual(expect.arrayContaining([ids.session, ids.secondSession]));
    expect(byDevice.result).not.toHaveProperty("cursor");
  });
}

export async function checkForkLocation(target: ContractTarget) {
  await withPeer(target, "owner", async (call, peer) => {
    const owner = subscriber(peer);
    const preview = readResult(await call("session/fork", { session: ids.archivedSession, preview: true }), ForkPreviewSchema);
    const before = readResult(await call(opMethod("session/list"), {}), OPS["session/list"].result);
    if (peer.waitForNotice !== undefined) await watch(owner, "sessions", before.cursor);
    const confirm = { session: ids.archivedSession, token: preview.token, idempotency_key: ids.request };
    const { session } = readResult(await call("session/fork", confirm), SessionResultSchema);
    expect(before.items.some((entry) => entry.summary.id === session.id)).toBe(false);
    expect(session.origin).toMatchObject({ kind: "fork", from_session: ids.archivedSession });
    // The fork reply records the session row; its list view also needs the summary from the separate store link.
    await peer.waitForNotice?.((frame) => isJsonObject(frame) && frame.method === opMethod("changed") && contains(frame.params, { topic: "sessions", upserts: [{ summary: { id: session.id } }] }));
    const after = readResult(await call(opMethod("session/list"), {}), OPS["session/list"].result);
    // A successful ABP answer alone is not enough: the hub must stamp the inherited worktree and record the session.
    expect({
      stamp: session.ext?._cove,
      listed: after.items.some((entry) => entry.summary.id === session.id),
    }).toMatchObject({
      stamp: { created_by: { kind: "device", device: ids.personalDevice, client: ids.ownerClient }, worktree: ids.mainWorktree, launch: expect.any(String) },
      listed: true,
    });
    const repeated = readResult(await call("session/fork", confirm), SessionResultSchema);
    expect(repeated.session.id).toBe(session.id);
  });
}

export async function checkUpgradeRollback(target: ContractTarget) {
  await withPeer(target, "owner", async (call) => {
    const get = opMethod("domain/get");
    const before = readResult(await call(get, {}), OPS["domain/get"].result).domain;
    const personal = nodeTrace(target, ids.personalDevice);
    const linux = nodeTrace(target, ids.linuxDevice);
    readResult(await call(opMethod("update/start"), { version: newerVersion, request_id: ids.request }), OPS["update/start"].result);
    const after = readResult(await call(get, {}), OPS["domain/get"].result).domain;
    expect(after.hub_version).toBe(before.hub_version);
    expect(after.update.round?.state).toBe("failed");
    expect([...personal(), ...linux()].some((frame) => frame.type === "update")).toBe(false);
  });
}

export async function checkServiceRedaction(target: ContractTarget) {
  await withPeer(target, "owner", async (call) => {
    const created = await call(opMethod("provider/create"), operationFixtures["provider/create"].params);
    const { provider: service } = readResult(created, OPS["provider/create"].result);
    expect(JSON.stringify(created.result)).not.toContain(serviceKey);
    const list = await call(opMethod("provider/list"), {});
    const found = readResult(list, OPS["provider/list"].result).items.find((item) => item.id === service.id);
    expect(JSON.stringify(list.result)).not.toContain(serviceKey);
    expect({ created: service.key_last4, listed: found?.key_last4 }).toEqual({ created: serviceKey.slice(-4), listed: serviceKey.slice(-4) });
  });
}

/** What was typed to sign in and what the plugin got for it stay in the hub. */
export async function checkPluginRedaction(target: ContractTarget) {
  await withPeer(target, "owner", async (call) => {
    const { login, turn } = operationFixtures["plugin/login_answer"].params;
    const plugin = { plugin: ids.plugin };
    const replies = [await call(opMethod("plugin/login_answer"), { ...plugin, login, turn, values: { token: "typed-password" } })];
    for (const op of ["plugin/list", "plugin/get", "plugin/logs", "plugin/events", "plugin/restart"] as const) replies.push(await call(opMethod(op), op === "plugin/list" ? {} : plugin));
    for (const reply of replies) {
      expect(reply.error).toBeUndefined();
      expect(JSON.stringify(reply.result)).not.toMatch(/typed-password|fixture-token/);
    }
  });
}

export async function checkRemovedServiceChoice(target: ContractTarget) {
  await withPeer(target, "owner", async (call) => {
    readResult(await call(opMethod("provider/remove"), { provider: ids.service }), OPS["provider/remove"].result);
    const continuation = opMethod("session/resume");
    expectError(await call(continuation, { request_id: ids.request, session: ids.archivedSession }), "service_removed");
    const continued = readResult(await call(continuation, { request_id: ids.secondRequest, session: ids.archivedSession, service: null }), OPS["session/resume"].result);
    expect(continued.session.id).toBe(ids.archivedSession);
    expect(continued.session.archived_at).toBeUndefined();
  });
}

export async function checkFileVersions(target: ContractTarget) {
  await withPeer(target, "owner", async (call) => {
    const read = opMethod("fs/read");
    const write = opMethod("fs/write");
    const session = { session: ids.session };
    const file = { ...session, path: path.file };
    const before = readResult(await call(read, file), OPS["fs/read"].result);
    const large = readResult(await call(read, { ...session, path: path.bigFile, length: 16 }), OPS["fs/read"].result);
    expect(large.total_bytes).toBeGreaterThan(FS_EDIT_MAX_BYTES);
    expect(large.editable).toBe(false);
    const text = "new fixture content";
    const first = readResult(await call(write, { ...file, text, base_version: before.version, request_id: ids.request }), OPS["fs/write"].result);
    expect(first.version).not.toBe(before.version);
    await withPeer(target, "recipient", async (other) => {
      expectError(await other(write, { ...file, text: "stale edit", base_version: before.version, request_id: ids.secondRequest }), "file_changed", { current_version: first.version });
    });
    const after = readResult(await call(read, file), OPS["fs/read"].result);
    expect(after.version).toBe(first.version);
    expect(after.content_base64).toBe(btoa(text));
  });
}

const previewResult = OPS["task/preview"].result;
export const taskRules: readonly (readonly [JsonObject, string])[] = [
  [{ kind: "daily", time: "09:00" }, later],
  [{ kind: "weekdays", time: "09:00" }, later],
  [{ kind: "weekly", days: [1], time: "09:00" }, later],
  [{ kind: "every", minutes: 30 }, "2030-01-07T08:30:00.000Z"],
  [{ kind: "once", at: "2030-01-07T09:00" }, later],
  [{ kind: "cron", expr: "0 9 * * *" }, later],
];

export async function checkSchedulePreview(target: ContractTarget) {
  if (target.advance === undefined) throw new Error("the selected suite needs an injected clock");
  await target.advance(Date.parse("2030-01-07T08:01:00.000Z"));
  await withPeer(target, "owner", async (call) => {
    const previews: Record<string, string[]> = {};
    for (const [rule] of taskRules) {
      const result = readResult(await call(opMethod("task/preview"), { rule, timezone: "UTC", count: 1 }), previewResult);
      previews[String(rule.kind)] = result.next;
    }
    if (target.advance === undefined) throw new Error("the selected suite needs an injected clock");
    await target.advance(Date.parse("2030-03-09T13:00:00.000Z"));
    const dst = readResult(await call(opMethod("task/preview"), { rule: { kind: "daily", time: "09:00" }, timezone: "America/New_York", count: 2 }), previewResult);
    expect({ previews, dst: dst.next }).toEqual({
      previews: Object.fromEntries(taskRules.map(([rule, next]) => [String(rule.kind), [next]])),
      dst: ["2030-03-09T14:00:00.000Z", "2030-03-10T13:00:00.000Z"],
    });
  });
}

export async function checkRunningTask(target: ContractTarget) {
  await withPeer(target, "owner", async (call) => {
    const run = readResult(await call(opMethod("task/run"), { request_id: ids.request, task: ids.task }), OPS["task/run"].result).run;
    expect(run).toMatchObject({ task: ids.task, trigger: "manual", state: "skipped", reason: "previous_running" });
  });
}
