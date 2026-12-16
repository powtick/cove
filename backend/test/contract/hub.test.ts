// The contract against the real hub, in the everyday test run: the blocks it implements must stay green.
import { expect, test } from "bun:test";

import { OPS, opMethod } from "../../src/ops/index.js";
import { useDatabaseTemplate } from "../db/database.js";
import { type ContractTarget, expectError, readResult, rpc } from "./case.js";
import { agent, ids, now, standard, variant } from "./fixtures.js";
import { hubDatabaseTemplate } from "./hub-database.js";
import { hubTarget } from "./hub-target.js";
import { registerContract, withTarget } from "./suite.js";
import { workspace } from "./topic-fixtures.js";

const hub = hubTarget(useDatabaseTemplate(hubDatabaseTemplate));
registerContract(hub);

test("an agent can start a backup and read the audit entry attributed to its session", async () => {
  await withTarget(hub, standard, async (target) => {
    const call = rpc(await target.open("owner_agent"));
    const op = opMethod("backup/run");
    const backup = readResult(await call(op, { request_id: ids.request }), OPS["backup/run"].result);
    expect(backup.domain.hub_id).toBe(ids.hub);
    const audit = readResult(await call(opMethod("audit/list"), {}), OPS["audit/list"].result);
    expect(audit.items).toContainEqual(expect.objectContaining({ op, request_id: ids.request, actor: { kind: "agent", session: ids.session }, outcome: "ok" }));
  });
});

test("worktree/remove and session/create report the same CLI conflict for duplicate worktree names", async () => {
  await withTarget(hub, standard, async (target) => {
    const twins = ["a", "b"].map((id) => ({ id, name: "twin", path: `${workspace.path}.${id}/twin`, main: false, live_sessions: 0 }));
    await target.sendNode!(ids.personalDevice, { type: "worktrees", workspaces: [{ ...workspace, worktrees: [...workspace.worktrees, ...twins] }] });
    const cli = rpc(await target.open("owner_cli"));
    const place = { cwd: workspace.path, worktree: "twin" };
    const removal = await cli(opMethod("worktree/remove"), place);
    const creation = await cli(opMethod("session/create"), { request_id: ids.request, agent, place });
    expectError(removal, "conflict");
    expect(removal.error?.data.message).toContain("Use the worktree ID");
    expect(creation.error).toEqual(removal.error);
  });
});

test("overlapping contract targets keep their own seeded data", async () => {
  const version = async (target: ContractTarget) => {
    const call = rpc(await target.open("owner"));
    return readResult(await call(opMethod("device/get"), { device: ids.personalDevice }), OPS["device/get"].result).device.version;
  };
  await withTarget(hub, standard, async (first) => {
    const initial = await version(first);
    await withTarget(hub, variant("stale_device_version"), async (second) => {
      expect(await version(second)).toBe(initial + 1);
      expect(await version(first)).toBe(initial);
    });
    expect(await version(first)).toBe(initial);
  });
});

test("background reads stay in the chosen session and item, including offline and CLI reads", async () => {
  await withTarget(hub, standard, async (target) => {
    const call = rpc(await target.open("owner"));
    const cli = rpc(await target.open("owner_cli"));
    const session = ids.secondSession;
    const row = readResult(await call(opMethod("session/list"), { session }), OPS["session/list"].result).items[0]!;
    expect(row.summary.state.activity).toBe("idle");
    expect(row.background).toEqual({ count: 2, status: "running" });
    const output = opMethod("session/task_output");
    expect(readResult(await cli(output, { session, task: "two" }), OPS["session/task_output"].result)).toEqual({ items: ["other"] });
    const events = opMethod("session/monitor_events");
    const eventPage = OPS["session/monitor_events"].result;
    expect(readResult(await cli(events, { session, task: "summary-only" }), eventPage)).toStrictEqual({ items: [{ text: "last update" }] });

    await target.nodeControl!(ids.personalDevice).setConnected(false);
    const page = readResult(await call(output, { session, task: "one", limit: 1 }), OPS["session/task_output"].result);
    expect(page.items).toEqual(["\x1b[32mb\x1b[0m"]);
    expectError(await call(output, { session, task: "two", after: page.next! }), "invalid_params");
    expectError(await call(output, { session: ids.session, task: "one" }), "unknown_task");
    expectError(await call(output, { session, task: "watch" }), "unknown_task");
    expectError(await call(events, { session, task: "watch", after: "invalid" }), "invalid_params");
    expectError(await call(events, { session, task: "one" }), "unknown_task");
    let after: string | undefined;
    for (const seq of [3, 2, 1]) {
      const batch = readResult(await call(events, { session, task: "watch", limit: 1, ...(after && { after }) }), eventPage);
      expect(batch.items).toEqual([{ id: `watch-${seq}`, at: now, seq, text: `event ${seq}` }]);
      after = batch.next;
      if (seq > 1) expect(after).toBeString();
    }
    expect(after).toBeUndefined();
  });
});
