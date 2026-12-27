// The session of a scheduled task: one that every run goes on in, and closing it after a success.
import { describe, expect, test } from "bun:test";

import { PostgresAbpStore } from "../../../src/hub/db/abp-store/store.js";
import { insertSession } from "../../../src/hub/db/repos/session-writes.js";
import type { TaskAction } from "../../../src/ops/index.js";
import { COVE_EXT } from "../../../src/ops/types/session.js";
import { ids } from "../../contract/fixtures.js";
import { command, every, inWorkspace, START, states, type TaskHub, toSession, useTaskHubs } from "./task-hub.js";

const start = useTaskHubs();

describe("a task that works in one session", () => {
  async function ran(more: { readonly close_session?: boolean } = {}) {
    const hub = await start();
    const task = await hub.create({ kind: "daily", time: "09:00" }, inWorkspace, { same_session: true, ...more });
    const first = await hub.run(task.id);
    const session = (await hub.runs(task.id))[0]!.session_id!;
    await hub.turn(session, first.id);
    return { hub, task, session };
  }
  const last = async (hub: TaskHub, task: string) => (await hub.runs(task)).at(-1)!;

  test("opens it with the first run and writes to it with the next ones", async () => {
    const { hub, task, session } = await ran();
    const { id } = await hub.run(task.id);
    expect(hub.launched).toHaveLength(2);
    expect(hub.launched[1]?.params).toEqual({ session, input_id: id, parts: [{ type: "text", text: "Check the build" }], when_busy: "queue" });
    expect(await last(hub, task.id)).toMatchObject({ state: "running", session_id: session });
    // The first run's turn is not this one's.
    await hub.turn(session, "someone-else");
    expect(states(await hub.runs(task.id))).toEqual(["ok", "running"]);
    await hub.turn(session, id);
    expect(states(await hub.runs(task.id))).toEqual(["ok", "ok"]);
  });

  test("resumes it from the archive, with the message", async () => {
    const { hub, task, session } = await ran();
    await hub.archive(session);
    const { id } = await hub.run(task.id);
    expect(hub.launched[1]?.params).toEqual({ request_id: `${id}/resume`, session, first_input: { input_id: id, parts: [{ type: "text", text: "Check the build" }] } });
    // Its record still says that it ended: that was the run before.
    await hub.schedules.sweep();
    await hub.settle();
    expect(await last(hub, task.id)).toMatchObject({ state: "running", session_id: session });
    await hub.archive(session);
    await hub.settle();
    expect(states(await hub.runs(task.id))).toEqual(["ok", "failed:session_closed"]);
  });

  test("opens a new one only when it cannot be resumed, and goes on in that", async () => {
    for (const [error, expected] of [
      ["location_required", ["ok", "running"]],
      ["not_resumable", ["ok", "running"]],
      ["host_unreachable", ["ok", "failed:host_unreachable"]],
      ["service_removed", ["ok", "failed:service_removed"]],
    ] as const) {
      const { hub, task, session } = await ran();
      await hub.archive(session);
      hub.answer(async (params) => ("session" in params ? { ok: false, error } : hub.make(params)));
      hub.pass(1);
      await hub.run(task.id);
      expect(states(await hub.runs(task.id))).toEqual([...expected]);
      const next = await last(hub, task.id);
      expect(hub.launched).toHaveLength(expected[1] === "running" ? 3 : 2);
      if (next.state !== "running") continue;
      expect(next.session_id).not.toBe(session);
      await hub.turn(next.session_id!, next.id);
      hub.answer(hub.make);
      await hub.run(task.id);
      expect(hub.launched.at(-1)?.params).toMatchObject({ session: next.session_id });
    }
  });

  test("waits for a session that is just closing", async () => {
    const { hub, task, session } = await ran({ close_session: true });
    await hub.minute();
    expect(hub.closed).toHaveLength(1);
    await hub.run(task.id);
    // Closing, not archived yet: nothing is sent to it.
    expect(hub.launched).toHaveLength(1);
    await hub.archive(session);
    await hub.advance(0.1, 2_000);
    expect(hub.launched[1]?.params).toMatchObject({ session, first_input: {} });
    const { id } = await last(hub, task.id);
    await hub.turn(session, id);
    await hub.summary(session);
    await hub.minute();
    expect(hub.closed).toHaveLength(2);
  });

  test("keeps it through a new message or name, and leaves it when it would start another one", async () => {
    const { hub, task, session } = await ran();
    await hub.update(task.id, { name: "Renamed", action: { ...inWorkspace, prompt: "Check it again" } });
    const second = await hub.run(task.id);
    expect(hub.launched[1]?.params).toMatchObject({ session, parts: [{ text: "Check it again" }] });
    await hub.turn(session, second.id);
    await hub.update(task.id, { action: { ...inWorkspace, config: { mode: "plan" } } });
    await hub.run(task.id);
    expect(hub.launched[2]?.params).toMatchObject({ title: "Renamed", config: { mode: "plan" } });
    expect((await last(hub, task.id)).session_id).not.toBe(session);
  });

  test("a session that was being opened when the task was changed is not the one it goes on in", async () => {
    for (const changes of [[{ action: { ...inWorkspace, config: { mode: "plan" } } }], [{ same_session: false }, { same_session: true }]]) {
      const hub = await start();
      const task = await hub.create({ kind: "daily", time: "09:00" }, inWorkspace, { same_session: true });
      hub.answer(async (params) => {
        for (const change of changes) await hub.edit(task.id, change);
        return hub.make(params);
      });
      await hub.run(task.id);
      const [first] = await hub.runs(task.id);
      await hub.turn(first!.session_id!, first!.id);
      hub.answer(hub.make);
      await hub.run(task.id);
      expect(hub.launched[1]?.params).toHaveProperty("title");
    }
  });

  test("goes on in the session whose opening got no answer", async () => {
    const hub = await start();
    const task = await hub.create({ kind: "daily", time: "09:00" }, inWorkspace, { same_session: true });
    hub.answer(async (params) => {
      await hub.make(params);
      return { ok: false, error: "result_unknown" };
    });
    const first = await hub.run(task.id);
    await hub.schedules.sweep();
    const session = (await last(hub, task.id)).session_id!;
    await hub.turn(session, first.id);
    hub.answer(hub.make);
    await hub.run(task.id);
    expect(hub.launched[1]?.params).toMatchObject({ session, when_busy: "queue" });
  });

  test("writes to a session the user is just resuming", async () => {
    const { hub, task, session } = await ran();
    await hub.archive(session);
    hub.answer(async (params) => {
      if (!("first_input" in params)) return hub.make(params);
      await hub.reopen(session);
      return { ok: false, error: "already_live" };
    });
    await hub.run(task.id);
    expect(states(await hub.runs(task.id))).toEqual(["ok", "running"]);
    await hub.advance(0.1, 2_000);
    expect(hub.launched.at(-1)?.params).toMatchObject({ session, when_busy: "queue" });
    expect(await last(hub, task.id)).toMatchObject({ state: "running", session_id: session });
  });

  test("finds its message after a restart", async () => {
    const { hub, task, session } = await ran();
    hub.answer(async () => ({ ok: false, error: "result_unknown" }));
    const { id } = await hub.run(task.id);
    const at = "2030-01-07T08:11:00.000Z";
    const input = { id, rev: 1, kind: "prompt", parts: [], state: "queued", created_at: at, updated_at: at };
    await hub.db.query("insert into abp_events (session, epoch, seq, envelope) values ($1, 1, 90, $2)", [
      session,
      JSON.stringify({ session, epoch: 1, seq: 90, at, event: { type: "input_updated", input } }),
    ]);
    const again = await hub.restart(3);
    expect(await last(again, task.id)).toMatchObject({ state: "running", session_id: session });
  });

  test("takes one run at a time, and no command", async () => {
    const hub = await start();
    const refused = (action: TaskAction, more: object) => hub.create(every(10), action, { same_session: true, ...more }).catch((error: Error) => error.message);
    expect(await Promise.all([refused(inWorkspace, { max_running: 2 }), refused(command, {}), refused(toSession, {})])).toEqual(["invalid_params", "invalid_params", "invalid_params"]);
    const task = await hub.create(every(10), inWorkspace, { max_running: 3 });
    expect(await hub.update(task.id, { same_session: true })).toMatchObject({ value: { result: { task: { same_session: true, max_running: 1 } } } });
    expect(await hub.update(task.id, { action: command })).toMatchObject({ value: { result: { task: { same_session: false } } } });
  });
});

describe("a task that closes its sessions", () => {
  async function succeeded(over: { readonly status?: string } = {}) {
    const hub = await start();
    const task = await hub.create({ kind: "daily", time: "09:00" }, inWorkspace, { close_session: true });
    const { id } = await hub.run(task.id);
    const session = (await hub.runs(task.id))[0]!.session_id!;
    const turn = await hub.turn(session, id, over);
    return { hub, task, session, turn, id };
  }
  const wrote = async (hub: TaskHub, session: string, turn: string, id: string, pos: number, over: object) => {
    const item = {
      id,
      turn,
      pos,
      rev: 1,
      actor: { kind: "user" },
      created_at: "2030-01-07T08:10:00.000Z",
      final: true,
      fallback: "hi",
      body: { type: "user_message", text: "hi", origin: "client" },
      source: { decoder: "fixture", decoder_version: "1", channel: "transcript" },
      ...over,
    };
    await new PostgresAbpStore(hub.db).putItem(session, 1, item as never);
  };
  const from = (author: object) => ({ ext: { [COVE_EXT]: { from: author } } });

  test("closes one once its run succeeded, and only then", async () => {
    const { hub, session, turn, id } = await succeeded();
    await wrote(hub, session, turn, "m1", 2_000, from({ kind: "task" }));
    expect(hub.closed).toEqual([]);
    await hub.minute();
    expect(hub.closed).toEqual([{ session, mode: "terminate", idempotency_key: `${id}/close` }]);
    await hub.minute();
    expect(hub.closed).toHaveLength(1);
    const failed = await succeeded({ status: "failed" });
    await failed.hub.minute();
    expect(failed.hub.closed).toEqual([]);
  });

  test("waits for a card and for a message in the queue", async () => {
    const { hub, session } = await succeeded();
    for (const busy of [{ pending_interactions: 1 }, { pending_inputs: 1 }]) {
      await hub.summary(session, busy);
      await hub.minute();
      expect(hub.closed).toEqual([]);
    }
    await hub.summary(session);
    await hub.minute();
    expect(hub.closed).toHaveLength(1);
  });

  test("waits for background work, and for the sessions its agent opened", async () => {
    const { hub, session } = await succeeded();
    const state = { presence: "live", activity: "idle", since: "2030-01-07T08:10:00.000Z", fresh: true };
    await hub.summary(session, { state: { ...state, background: { count: 1 } } });
    await hub.minute();
    await hub.summary(session, { state });
    await insertSession(hub.db, { id: ids.missing, device: ids.personalDevice, created_by: { kind: "agent", session }, request_id: "sent-out" }, new Date(START));
    await hub.summary(ids.missing, { state: { ...state, activity: "working" } });
    await hub.minute();
    expect(hub.closed).toEqual([]);
    await hub.summary(ids.missing, { state });
    await hub.minute();
    expect(hub.closed).toHaveLength(1);
  });

  test("leaves one the user wrote in; what another agent writes is no reason", async () => {
    for (const [author, count] of [
      [{ kind: "device" }, 0],
      [{ kind: "agent" }, 1],
    ] as const) {
      const { hub, session, turn } = await succeeded();
      // The run's own message is not matched to it: it still is the one that started the turn.
      await wrote(hub, session, turn, "m1", 2_000, { body: { type: "user_message", text: "Check the build" } });
      await wrote(hub, session, turn, "m2", 2_001, from(author));
      await hub.minute();
      await hub.minute();
      expect(hub.closed).toHaveLength(count);
    }
  });

  test("asks again while the device is away, also after a restart", async () => {
    const { hub, task } = await succeeded();
    hub.closing({ ok: false, error: "host_unreachable" });
    await hub.minute();
    await hub.minute();
    expect(hub.closed).toHaveLength(2);
    const again = await hub.restart(1);
    await again.settle();
    expect(again.closed).toHaveLength(1);
    await again.minute();
    expect([again.closed.length, states(await again.runs(task.id))]).toEqual([1, ["ok"]]);
  });

  test("has nothing to close where it only writes, or runs a command", async () => {
    const hub = await start();
    for (const action of [toSession, command]) {
      expect(await hub.create(every(10), action, { close_session: true }).catch((error: Error) => error.message)).toBe("invalid_params");
      const task = await hub.create(every(10), inWorkspace, { close_session: true });
      expect(await hub.update(task.id, { action })).toMatchObject({ value: { result: { task: { close_session: false } } } });
    }
  });
});
