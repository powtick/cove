// Scheduled tasks against a real database: when they start, how runs meet, and how they end.
import { describe, expect, test } from "bun:test";

import { insertSession } from "../../../src/hub/db/repos/session-writes.js";
import type { TaskAction } from "../../../src/ops/index.js";
import { COVE_EXT } from "../../../src/ops/types/session.js";
import { agent, ids } from "../../contract/fixtures.js";
import { command, every, inWorkspace, START, states, toSession, useTaskHubs } from "./task-hub.js";

const start = useTaskHubs();

describe("a due task", () => {
  test("starts a session as the task, and moves on to its next time", async () => {
    const hub = await start();
    const task = await hub.create({ kind: "daily", time: "09:00" }, { ...inWorkspace, new_worktree: true, config: { mode: "plan" } });
    expect(task.next_at).toBe("2030-01-07T09:00:00.000Z");
    await hub.advance(59);
    expect(hub.launched).toEqual([]);
    await hub.advance(1);
    const [run] = await hub.runs(task.id);
    expect(run).toMatchObject({ state: "running", trigger: "schedule", planned_at: "2030-01-07T09:00:00.000Z", session_id: expect.any(String) });
    expect(hub.launched).toEqual([
      {
        as: { kind: "task", task: task.id, run: run!.id },
        params: {
          request_id: run!.id,
          device: ids.personalDevice,
          agent,
          title: "Fixture",
          place: { new_worktree: { workspace: ids.workspace } },
          config: { mode: "plan" },
          first_input: { input_id: run!.id, parts: [{ type: "text", text: "Check the build" }] },
        },
      },
    ]);
    expect((await hub.view(task.id)).task).toMatchObject({ next_at: "2030-01-08T09:00:00.000Z", last_run: { id: run!.id, state: "running" } });
  });

  test("ends with the turn it started, with the answer's first sentence", async () => {
    const hub = await start();
    const task = await hub.create(every(60));
    await hub.advance(60);
    const [run] = await hub.runs(task.id);
    const turn = await hub.turn(run!.session_id!, run!.id);
    expect(states(await hub.runs(task.id))).toEqual(["ok"]);
    // The message is recorded after the end of the turn.
    await hub.say(run!.session_id!, turn, "The build is green. Nothing to do.");
    expect((await hub.view(task.id)).task).toMatchObject({ last_run: { state: "ok", summary: "The build is green." }, unseen_failure: false });
    // The run tells it, and tells it again with the answer.
    expect(hub.told.map((notice) => [notice.run.id, notice.run.summary])).toEqual([
      [run!.id, null],
      [run!.id, "The build is green."],
    ]);
  });

  test("a one-time task is over once it ran, and a new time arms it again", async () => {
    const hub = await start();
    const task = await hub.create({ kind: "once", at: "2030-01-07T08:10" });
    await hub.advance(10);
    expect((await hub.view(task.id)).task).toMatchObject({ paused: true, paused_reason: "once_done" });
    expect(await hub.resume(task.id)).toMatchObject({ ok: false, error: "once_done" });
    expect(await hub.update(task.id, { triggers: [{ kind: "schedule", rule: { kind: "once", at: "2030-01-07T08:20" }, timezone: "UTC" }] })).toMatchObject({
      value: { result: { task: { paused: false, next_at: "2030-01-07T08:20:00.000Z" } } },
    });
  });

  test("an edited or paused task ignores the time it had", async () => {
    const hub = await start();
    const task = await hub.create(every(10));
    await hub.update(task.id, { triggers: [{ kind: "schedule", rule: every(15), timezone: "UTC" }] });
    await hub.advance(12);
    expect(await hub.runs(task.id)).toEqual([]);
    await hub.pause(task.id);
    await hub.advance(10);
    expect(await hub.runs(task.id)).toEqual([]);
    await hub.resume(task.id);
    await hub.advance(10);
    expect((await hub.runs(task.id)).map((run) => run.planned_at)).toEqual(["2030-01-07T08:30:00.000Z"]);
  });

  test("an edit that leaves the triggers alone leaves a time that has just come alone", async () => {
    const hub = await start();
    const task = await hub.create(every(10));
    await hub.advance(9.5);
    hub.pass(0.5);
    await hub.update(task.id, { name: "Renamed", triggers: [{ kind: "schedule", timezone: "UTC", rule: every(10) }] });
    expect((await hub.runs(task.id)).map((run) => run.planned_at)).toEqual(["2030-01-07T08:10:00.000Z"]);
    expect((await hub.view(task.id)).task).toMatchObject({ name: "Renamed", next_at: "2030-01-07T08:20:00.000Z" });
  });
});

describe("a time nobody was there for", () => {
  test("missed while the hub was down, however short and however often: one skipped run", async () => {
    const hub = await start();
    const task = await hub.create(every(1));
    const again = await hub.restart(5.2);
    await again.settle();
    expect(states(await again.runs(task.id))).toEqual(["skipped:hub_offline"]);
    expect(again.launched).toEqual([]);
    expect(again.told).toEqual([]);
    await again.advance(1);
    expect(states(await again.runs(task.id))).toEqual(["skipped:hub_offline", "running"]);
  });

  test("missed while the hub's machine slept", async () => {
    const hub = await start();
    const task = await hub.create({ kind: "daily", time: "09:00" });
    await hub.sleep(180);
    expect(states(await hub.runs(task.id))).toEqual(["skipped:hub_offline"]);
    expect((await hub.view(task.id)).task.next_at).toBe("2030-01-08T09:00:00.000Z");
  });

  test("a device that is offline fails the run at once, and is told about", async () => {
    const hub = await start();
    const task = await hub.create(every(10));
    hub.answer(async () => ({ ok: false, error: "host_unreachable" }));
    await hub.advance(10);
    expect(states(await hub.runs(task.id))).toEqual(["failed:host_unreachable"]);
    expect(hub.launched).toHaveLength(1);
    expect(hub.told).toMatchObject([{ task: task.id, run: { state: "failed", reason: "host_unreachable" } }]);
    expect((await hub.view(task.id)).task.unseen_failure).toBe(true);
  });

  test("a failure is over once a later run succeeds, whether or not anybody looked", async () => {
    const hub = await start();
    const task = await hub.create(every(10));
    for (const [status, unseen] of [
      ["failed", true],
      ["completed", false],
    ] as const) {
      await hub.advance(10);
      const run = (await hub.runs(task.id)).at(-1)!;
      await hub.turn(run.session_id!, run.id, { status });
      expect((await hub.view(task.id)).task.unseen_failure).toBe(unseen);
    }
  });

  test("right after the hub started, its devices get a moment to connect", async () => {
    const hub = await start();
    const task = await hub.create({ kind: "daily", time: "09:00" });
    const again = await hub.restart(59.8);
    let tries = 0;
    again.answer(async () => (++tries < 3 ? { ok: false, error: "host_unreachable" } : { ok: true, session: ids.session }));
    // 12 seconds later it is due; asked again every other second.
    await again.advance(0.5, 2_000);
    expect(tries).toBe(3);
    expect(states(await again.runs(task.id))).toEqual(["running"]);
  });
});

describe("runs that meet", () => {
  test("wait in order, however many there are", async () => {
    const hub = await start();
    const task = await hub.create(every(1));
    await hub.advance(5);
    expect(states(await hub.runs(task.id))).toEqual(["running", "queued", "queued", "queued", "queued"]);
    expect((await hub.view(task.id)).task).toMatchObject({ queued: 4, last_run: { state: "running" }, recent_runs: [{ state: "running" }] });
    const [first] = await hub.runs(task.id);
    await hub.turn(first!.session_id!, first!.id);
    expect(states(await hub.runs(task.id))).toEqual(["ok", "running", "queued", "queued", "queued"]);
    expect(hub.launched).toHaveLength(2);
  });

  test("go on together up to the limit", async () => {
    const hub = await start();
    const task = await hub.create(every(1), inWorkspace, { max_running: 2 });
    await hub.advance(4);
    expect(states(await hub.runs(task.id))).toEqual(["running", "running", "queued", "queued"]);
    // A higher limit takes effect at once.
    await hub.update(task.id, { max_running: 3 });
    expect(states(await hub.runs(task.id))).toEqual(["running", "running", "running", "queued"]);
  });

  test("a task that skips leaves out what comes due meanwhile, with one record for each run in the way", async () => {
    const hub = await start();
    const task = await hub.create(every(1), inWorkspace, { when_full: "skip" });
    await hub.advance(4);
    expect(states(await hub.runs(task.id))).toEqual(["running", "skipped:still_running"]);
    expect((await hub.view(task.id)).task).toMatchObject({ when_full: "skip", queued: 0, unseen_failure: false, last_run: { state: "running" } });
    const [first] = await hub.runs(task.id);
    await hub.turn(first!.session_id!, first!.id);
    expect(states(await hub.runs(task.id))).toEqual(["ok", "skipped:still_running"]);
    await hub.advance(3);
    expect(states(await hub.runs(task.id))).toEqual(["ok", "skipped:still_running", "running", "skipped:still_running"]);
    // Only the one that ended is told, not what was left out.
    expect([hub.launched.length, hub.told.map((notice) => notice.run.id)]).toEqual([2, [first!.id]]);
  });

  test("a task that skips still queues what is started by hand, and skips only over its limit", async () => {
    const hub = await start();
    const task = await hub.create(every(10), inWorkspace, { max_running: 2, when_full: "skip" });
    await hub.advance(20);
    expect((await hub.run(task.id)).state).toBe("queued");
    await hub.advance(10);
    expect(states(await hub.runs(task.id))).toEqual(["running", "running", "queued", "skipped:still_running"]);
    const [first] = await hub.runs(task.id);
    await hub.turn(first!.session_id!, first!.id);
    expect(states(await hub.runs(task.id))).toEqual(["ok", "running", "running", "skipped:still_running"]);
    // Changed back, the next one waits.
    expect(await hub.update(task.id, { when_full: "queue" })).toMatchObject({ value: { result: { task: { when_full: "queue", max_running: 2 } } } });
    await hub.advance(10);
    expect(states(await hub.runs(task.id)).at(-1)).toBe("queued");
  });

  test("a run that waited and is now in the way gets a record of its own for what it keeps out", async () => {
    const hub = await start();
    const task = await hub.create(every(1), inWorkspace, { when_full: "skip" });
    await hub.advance(1);
    await hub.run(task.id);
    await hub.advance(1);
    const [first] = await hub.runs(task.id);
    await hub.turn(first!.session_id!, first!.id);
    expect(states(await hub.runs(task.id))).toEqual(["ok", "running", "skipped:still_running"]);
    await hub.advance(2);
    expect(states(await hub.runs(task.id))).toEqual(["ok", "running", "skipped:still_running", "skipped:still_running"]);
  });

  test("a queued run can be taken out, one that started cannot", async () => {
    const hub = await start();
    const task = await hub.create({ kind: "daily", time: "09:00" });
    const first = await hub.run(task.id);
    const second = await hub.run(task.id);
    expect([first.state, second.state]).toEqual(["running", "queued"]);
    expect(await hub.cancel(second.id)).toMatchObject({ value: { result: { run: { state: "skipped", reason: "cancelled" } } } });
    expect(await hub.cancel(first.id)).toMatchObject({ ok: false, error: "run_started" });
  });

  test("a task that writes to a session never does so twice at once", async () => {
    const hub = await start();
    const made = await hub.create(every(10), toSession, { max_running: 2 }).catch((error: Error) => error.message);
    expect(made).toBe("invalid_params");
  });
});

describe("pausing all", () => {
  test("leaves no records, keeps the queue, and still runs what is started by hand", async () => {
    const hub = await start();
    const task = await hub.create(every(1));
    await hub.advance(2);
    await hub.pauseAll(true);
    await hub.advance(3);
    expect(states(await hub.runs(task.id))).toEqual(["running", "queued"]);
    const [first] = await hub.runs(task.id);
    await hub.turn(first!.session_id!, first!.id);
    expect(states(await hub.runs(task.id))).toEqual(["ok", "queued"]);
    expect((await hub.run(task.id)).state).toBe("running");
    expect(states(await hub.runs(task.id))).toEqual(["ok", "queued", "running"]);
    const manual = (await hub.runs(task.id))[2];
    await hub.turn(manual!.session_id!, manual!.id);
    await hub.pauseAll(false);
    expect(states(await hub.runs(task.id))).toEqual(["ok", "running", "ok"]);
    expect((await hub.view(task.id)).task.paused).toBe(false);
  });
});

describe("how a run ends", () => {
  async function running(action: TaskAction) {
    const hub = await start();
    const task = await hub.create(every(10), action);
    await hub.advance(10);
    const [run] = await hub.runs(task.id);
    return { hub, task, run: run!, session: run!.session_id! };
  }

  test("a command ends with its exit code and last line", async () => {
    for (const [exit, expected] of [
      [
        { code: 0, last_line: "42 passed" },
        { state: "ok", reason: null, exit_code: 0, summary: "42 passed" },
      ],
      [
        { code: 3, last_line: "2 failed" },
        { state: "failed", reason: "command_failed", exit_code: 3, summary: "2 failed" },
      ],
    ] as const) {
      const { hub, task, session } = await running(command);
      expect(hub.launched[0]?.params).toMatchObject({ agent: "shell", form: "terminal", config: { command: "npm test" } });
      expect(hub.launched[0]?.params).not.toHaveProperty("first_input");
      await hub.summary(session, {
        agent: { id: "shell", name: "Shell", support: "supported" },
        state: { presence: "exited", activity: "unknown", since: "2030-01-07T08:10:00.000Z", fresh: true },
        exit,
      });
      await hub.settle();
      expect((await hub.runs(task.id))[0]).toMatchObject(expected);
      // No turn tells about it, so the run does.
      expect(hub.told).toMatchObject([{ run: expected }]);
    }
  });

  test("a run that went well is told unless its task says not to, and by the session once the user joined in", async () => {
    const { hub, task, session, run } = await running(inWorkspace);
    await hub.turn(session, run.id);
    expect(hub.told).toMatchObject([{ task: task.id, run: { id: run.id, state: "ok" } }]);

    const quiet = await running(inWorkspace);
    await quiet.hub.edit(quiet.task.id, { report: false });
    await quiet.hub.turn(quiet.session, quiet.run.id);
    expect(states(await quiet.hub.runs(quiet.task.id))).toEqual(["ok"]);
    expect(quiet.hub.told).toEqual([]);

    const joined = await running(inWorkspace);
    await joined.hub.turn(joined.session, joined.run.id, { ext: { [COVE_EXT]: { from: { kind: "device", device: "laptop" } } } });
    expect(states(await joined.hub.runs(joined.task.id))).toEqual(["ok"]);
    expect(joined.hub.told).toEqual([]);
  });

  test("a failed turn fails it, an interrupted one stops it", async () => {
    const failed = await running(inWorkspace);
    await failed.hub.turn(failed.session, failed.run.id, { status: "failed", error: { name: "api", message: "Rate limited" } });
    expect((await failed.hub.runs(failed.task.id))[0]).toMatchObject({ state: "failed", reason: "session_error", summary: "Rate limited" });
    const stopped = await running(inWorkspace);
    await stopped.hub.turn(stopped.session, stopped.run.id, { status: "interrupted", stop_reason: "cancelled" });
    expect(states(await stopped.hub.runs(stopped.task.id))).toEqual(["stopped:interrupted"]);
    expect([failed.hub.told, stopped.hub.told]).toEqual([[], []]);
    expect((await stopped.hub.view(stopped.task.id)).task.unseen_failure).toBe(false);
  });

  test("a session that ends under it: closed by the user, or gone", async () => {
    const exited = { state: { presence: "exited", activity: "unknown", since: "2030-01-07T08:10:00.000Z", fresh: true } };
    const closed = await running(inWorkspace);
    await closed.hub.summary(closed.session, { ...exited, close: { at: "2030-01-07T08:10:00.000Z" } });
    await closed.hub.settle();
    expect(states(await closed.hub.runs(closed.task.id))).toEqual(["stopped:session_closed"]);
    const gone = await running(inWorkspace);
    await gone.hub.summary(gone.session, exited);
    await gone.hub.settle();
    expect(states(await gone.hub.runs(gone.task.id))).toEqual(["failed:session_closed"]);
    expect(gone.hub.told).toHaveLength(1);
  });

  test("a message to a session ends with its own turn, not with others", async () => {
    const { hub, task, run, session } = await running(toSession);
    expect(session).toBe(ids.secondSession);
    expect(hub.launched[0]?.params).toMatchObject({ session, input_id: run.id, when_busy: "queue" });
    await hub.turn(session, "someone-else");
    expect(states(await hub.runs(task.id))).toEqual(["running"]);
    await hub.turn(session, run.id);
    expect(states(await hub.runs(task.id))).toEqual(["ok"]);
  });

  test("a message's turn is found behind any number of later ones", async () => {
    const { hub, task, run, session } = await running(toSession);
    // Nobody hears of them: the hub was down.
    await hub.record(session, run.id, { pos: 1 });
    for (let pos = 2; pos < 32; pos++) await hub.record(session, `later-${pos}`, { pos });
    const again = await hub.restart(1);
    expect(states(await again.runs(task.id))).toEqual(["ok"]);
  });

  test("a message that never arrives ends it", async () => {
    const { hub, task, run, session } = await running(toSession);
    const at = "2030-01-07T08:11:00.000Z";
    const input = { id: run.id, rev: 2, kind: "prompt", parts: [], state: "failed", error: { name: "gone", message: "Not delivered" }, created_at: at, updated_at: at };
    hub.schedules.written(session, [{ session, epoch: 1, seq: 9, event: { type: "input_updated", input } } as never]);
    await hub.settle();
    expect((await hub.runs(task.id))[0]).toMatchObject({ state: "failed", reason: "session_error", summary: "Not delivered" });
  });
});

describe("after a restart", () => {
  test("a run goes on where its session is", async () => {
    const hub = await start();
    const task = await hub.create(every(60));
    await hub.advance(60);
    const [run] = await hub.runs(task.id);
    const again = await hub.restart(1);
    expect(states(await again.runs(task.id))).toEqual(["running"]);
    await again.turn(run!.session_id!, run!.id);
    expect(states(await again.runs(task.id))).toEqual(["ok"]);
  });

  test("a launch that was cut off fails once no session came of it", async () => {
    const hub = await start();
    const task = await hub.create(every(60));
    hub.answer(async () => ({ ok: false, error: "result_unknown" }));
    await hub.advance(60);
    const again = await hub.restart(1);
    expect(states(await again.runs(task.id))).toEqual(["running"]);
    await again.advance(2);
    await again.schedules.sweep();
    expect(states(await again.runs(task.id))).toEqual(["failed:hub_restarted"]);
  });

  test("a session that came up after all is found by its request", async () => {
    const hub = await start();
    const task = await hub.create(every(60));
    hub.answer(async () => ({ ok: false, error: "result_unknown" }));
    await hub.advance(60);
    const [run] = await hub.runs(task.id);
    await insertSession(hub.db, { id: ids.missing, device: ids.personalDevice, created_by: { kind: "task", task: task.id, run: run!.id }, request_id: run!.id }, new Date(START));
    await hub.schedules.sweep();
    expect((await hub.runs(task.id))[0]).toMatchObject({ state: "running", session_id: ids.missing });
  });
});

describe("event action validation", () => {
  const triggers = [{ kind: "event", plugin: ids.plugin, types: ["message"] }];
  test("the effective trigger also guards action-only edits, including an existing shell session", async () => {
    const hub = await start();
    const task = await hub.create(every(10));
    // Restored triggers are open-ended. Exercise the hub independently of the client's input schema.
    await hub.db.query("update tasks set triggers=$2::text::jsonb,next_at=null where id=$1", [task.id, JSON.stringify(triggers)]);
    const before = await hub.view(task.id);
    for (const action of [command, { ...inWorkspace, form: "terminal" as const, config: { command: "npm test" } }]) {
      expect(await hub.update(task.id, { action })).toMatchObject({ ok: false, error: "invalid_params" });
    }
    await hub.summary(ids.secondSession, { agent: { id: "shell", name: "Shell", support: "supported" } });
    expect(await hub.update(task.id, { action: toSession })).toMatchObject({ ok: false, error: "invalid_params" });
    expect(await hub.view(task.id)).toEqual(before);
    expect(await hub.update(task.id, { action: { ...inWorkspace, prompt: "Review the event" } })).toMatchObject({ ok: true });
  });
  test("a restored event command never reaches the launcher", async () => {
    const hub = await start();
    const task = await hub.create(every(10), command);
    await hub.db.query("update tasks set triggers=$2::text::jsonb,next_at=null where id=$1", [task.id, JSON.stringify(triggers)]);
    expect(await hub.schedules.runNow(task.id)).toMatchObject({ ok: false, error: "invalid_params" });
    expect(hub.launched).toEqual([]);
    expect(await hub.runs(task.id)).toEqual([]);
  });
});
