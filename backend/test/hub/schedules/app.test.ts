// Scheduled tasks in the running hub: a run goes out through the gateway, and a failure without a session is told to
// the clients by the task itself.
import { expect, test } from "bun:test";

import { desktopSnapshot } from "../../../src/hub/db/repos/notifications.js";
import type { Principal } from "../../../src/hub/gateway/policy/index.js";
import { OPS, type OpName } from "../../../src/ops/index.js";
import { ids, now } from "../../contract/fixtures.js";
import { openSchemaDatabase } from "../../db/database.js";
import { startTestApp } from "../support/app.js";

const owner: Principal = { kind: "client", client: ids.ownerClient, device: ids.personalDevice };

test("a run whose device is offline fails and notifies, until the user looks at the task", async () => {
  await using fixture = await openSchemaDatabase();
  const { db } = fixture;
  let at = Date.parse(now);
  const app = await startTestApp(db, { clock: { now: () => new Date(at) } });
  try {
    const call = async <Op extends OpName>(op: Op, params: object) => {
      const { outcome, effects } = await app.gateway.calls.call(owner, op, JSON.parse(JSON.stringify(params)));
      await app.gateway.applyEffects(effects);
      if (!outcome.ok) throw new Error(outcome.error);
      return OPS[op].result.parse(outcome.value);
    };
    // The fixture's devices are offline. Past the hub's first moments that counts.
    at += 60_000;
    app.schedules?.look();
    const { run } = OPS["task/run"].result.parse(await call("task/run", { request_id: "run-1", task: ids.task }));
    expect(run.state).toBe("running");
    await app.idle();
    const { items } = OPS["task/runs"].result.parse(await call("task/runs", { task: ids.task }));
    expect(items[0]).toMatchObject({ id: run.id, state: "failed", reason: "host_unreachable" });
    // This task writes to a session, so the notification carries it; the task says what it is about.
    expect(await desktopSnapshot(db, ids.hub, ids.ownerClient)).toMatchObject([
      { kind: "error", session: ids.session, title: "Existing fixture task", agent: expect.any(String), task: { id: ids.task, reason: "host_unreachable" }, request: run.id },
    ]);
    await call("task/mark_seen", { task: ids.task });
    expect(await desktopSnapshot(db, ids.hub, ids.ownerClient)).toEqual([]);
    expect(OPS["task/get"].result.parse(await call("task/get", { task: ids.task })).task.unseen_failure).toBe(false);
  } finally {
    await app.close();
  }
});

test("a run without any session is told under the task's own id", async () => {
  await using fixture = await openSchemaDatabase();
  const { db } = fixture;
  let at = Date.parse(now);
  const app = await startTestApp(db, { clock: { now: () => new Date(at) } });
  try {
    const call = async (op: OpName, params: object) => {
      const { outcome, effects } = await app.gateway.calls.call(owner, op, JSON.parse(JSON.stringify(params)));
      await app.gateway.applyEffects(effects);
      return outcome;
    };
    const made = await call("task/create", {
      request_id: "make",
      name: "Nightly check",
      triggers: [{ kind: "schedule", rule: { kind: "daily", time: "03:00" }, timezone: "UTC" }],
      action: { kind: "create", device: ids.personalDevice, agent: "shell", workspace: ids.workspace, new_worktree: false, config: {}, prompt: "npm test", attachments: [] },
    });
    const { task } = OPS["task/create"].result.parse(made.ok ? made.value : undefined);
    at += 60_000;
    app.schedules?.look();
    await call("task/run", { request_id: "run", task: task.id });
    await app.idle();
    expect(await desktopSnapshot(db, ids.hub, ids.ownerClient)).toMatchObject([
      { kind: "error", session: task.id, title: "Nightly check", agent: "shell", task: { id: task.id, reason: "host_unreachable" } },
    ]);
    // Gone with its task.
    await call("task/delete", { task: task.id });
    expect(await desktopSnapshot(db, ids.hub, ids.ownerClient)).toEqual([]);
  } finally {
    await app.close();
  }
});

test("plugin events cannot create a command or replace the trigger of a scheduled command", async () => {
  await using fixture = await openSchemaDatabase();
  const app = await startTestApp(fixture.db, { clock: { now: () => new Date(now) } });
  try {
    const action = { kind: "create", device: ids.personalDevice, agent: "shell", form: "terminal", workspace: ids.workspace, new_worktree: false, config: {}, prompt: "npm test", attachments: [] };
    const triggers = [{ kind: "event", plugin: ids.plugin, types: ["message"] }];
    const command = { name: "Nightly", action };
    const rejected = await app.gateway.calls.call(owner, "task/create", { ...command, request_id: "never", triggers });
    expect(rejected.outcome).toMatchObject({ ok: false, error: "invalid_params" });
    const made = await app.gateway.calls.call(owner, "task/create", { ...command, request_id: "time", triggers: [{ kind: "schedule", rule: { kind: "daily", time: "03:00" }, timezone: "UTC" }] });
    const { task } = OPS["task/create"].result.parse(made.outcome.ok ? made.outcome.value : undefined);
    const edit = await app.gateway.calls.call(owner, "task/update", { task: task.id, version: task.version, changes: { triggers } });
    expect(edit.outcome).toMatchObject({ ok: false, error: "invalid_params" });
    const read = await app.gateway.calls.call(owner, "task/get", { task: task.id });
    expect(OPS["task/get"].result.parse(read.outcome.ok ? read.outcome.value : undefined).task).toEqual(task);
  } finally {
    await app.close();
  }
});
