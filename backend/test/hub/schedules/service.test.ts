// Scheduled tasks against a real database: due times through the job runner, runs through a launch the test answers,
// and their ends through what the hosted store holds.
import { afterEach, describe, expect, test } from "bun:test";
import type { JsonObject } from "@agent-bridge/protocol";

import { PostgresAbpStore } from "../../../src/hub/db/abp-store/store.js";
import { insertSession } from "../../../src/hub/db/repos/session-writes.js";
import { updateSetting } from "../../../src/hub/db/repos/settings.js";
import { pageRuns, type RunRow } from "../../../src/hub/db/repos/task-runs.js";
import { getTask } from "../../../src/hub/db/repos/tasks.js";
import type { HandlerDeps } from "../../../src/hub/handlers/context.js";
import { JobRunner } from "../../../src/hub/jobs/runner.js";
import { taskJobHandlers } from "../../../src/hub/schedules/jobs.js";
import type { Answer } from "../../../src/hub/schedules/launch.js";
import { type TaskDeps, taskCancelRun, taskCreate, taskGet, taskPause, taskResume, taskRun, taskUpdate } from "../../../src/hub/schedules/ops.js";
import { type RunNotice, Schedules } from "../../../src/hub/schedules/service.js";
import type { OpParams, Rule, TaskAction } from "../../../src/ops/index.js";
import { COVE_EXT } from "../../../src/ops/types/session.js";
import type { SqlDatabase } from "../../../src/platform/db.js";
import { noopLogger } from "../../../src/shared/log.js";
import { agent, ids } from "../../contract/fixtures.js";
import { seedHub } from "../../contract/hub-fixture.js";
import { createSchemaTemplate, useDatabaseTemplate } from "../../db/database.js";
import { FakeScheduler } from "../support/fakes.js";

const openSeeded = useDatabaseTemplate(() => createSchemaTemplate((db) => seedHub(db, { kind: "standard" })));
const START = Date.parse("2030-01-07T08:00:00.000Z");
const MINUTE = 60_000;
const by = { kind: "device", device: ids.personalDevice, client: ids.ownerClient } as const;
const open: AsyncDisposable[] = [];

afterEach(async () => {
  for (const item of open.splice(0)) await item[Symbol.asyncDispose]();
});

const inWorkspace: TaskAction = { kind: "create", device: ids.personalDevice, agent, workspace: ids.workspace, new_worktree: false, config: {}, prompt: "Check the build", attachments: [] };
const command: TaskAction = { ...inWorkspace, agent: "shell", prompt: "npm test" };
const toSession: TaskAction = { kind: "send", session: ids.secondSession, prompt: "Go on", attachments: [] };
const every = (minutes: number): Rule => ({ kind: "every", minutes });

type Launched = { readonly as: unknown; readonly params: JsonObject | OpParams<"session/create"> };

async function start(options: { readonly at?: number; readonly db?: SqlDatabase } = {}) {
  let now = options.at ?? START;
  let db = options.db;
  if (!db) {
    const fixture = await openSeeded();
    open.push(fixture);
    db = fixture.db;
    // The seeded tasks have tests of their own.
    await db.query("delete from tasks");
    await db.query("delete from jobs");
  }
  const store = new PostgresAbpStore(db);
  const clock = { now: () => new Date(now) };
  const scheduler = new FakeScheduler(() => now);
  let next = now - START;
  const newId = () => `0190a8f0-0000-7000-b000-${(next++).toString(16).padStart(12, "0")}`;
  const launched: Launched[] = [];
  const told: RunNotice[] = [];
  const closed: JsonObject[] = [];
  let closing: Answer = { ok: true, session: "" };
  let answer: (params: JsonObject | OpParams<"session/create">) => Promise<Answer> = async (params) => makeSession(String("request_id" in params ? params.request_id : params.input_id), params);

  /** What `session/create` leaves behind: a session row stamped with the request, and its summary. */
  async function makeSession(request: string, params: JsonObject | OpParams<"session/create">): Promise<Answer> {
    if ("session" in params) return { ok: true, session: String(params.session) };
    const id = newId();
    await insertSession(database, { id, device: ids.personalDevice, created_by: { kind: "task", task: "t", run: request }, request_id: request, workspace_id: ids.workspace }, clock.now());
    await summary(id, { agent: { id: String(params.agent), name: "Agent", support: "supported" } });
    return { ok: true, session: id };
  }
  const database = db;
  async function summary(id: string, over: object = {}) {
    const [seeded] = (await database.query<{ summary: string }>("select summary from abp_summaries where session = $1", [ids.secondSession])).rows;
    const { state, ...idle } = JSON.parse(seeded!.summary);
    const { background: _background, ...quiet } = state;
    await store.putSummary({ ...idle, id, state: quiet, ...over });
    schedules.summaryChanged(id);
  }
  const launch = (as: Launched["as"], params: Launched["params"]) => {
    launched.push({ as, params });
    return answer(params);
  };
  const schedules: Schedules = new Schedules({
    db,
    clock,
    scheduler,
    newId,
    log: noopLogger,
    wake: () => jobs.wake(),
    publish: async () => undefined,
    notify: async (notice) => {
      told.push(notice);
    },
    takesCommand: () => true,
    create: launch,
    prompt: launch,
    close: async (_as, params) => {
      closed.push(params);
      return closing;
    },
  });
  const jobs = new JobRunner({
    db,
    clock,
    scheduler,
    handlers: taskJobHandlers(schedules, clock),
    onError: (_task, error) => {
      throw error;
    },
  });
  const settle = async () => {
    await jobs.idle();
    await schedules.idle();
  };
  /** The turn of a run's message, as the bridge records it. */
  const record = async (session: string, input: string, over: object = {}) => {
    const at = clock.now().toISOString();
    const turn = { id: `turn-${input}`, pos: 1000 + launched.length, initiator: { kind: "user" }, input, status: "completed", started_at: at, ended_at: at, ...over };
    await database.query("insert into abp_sessions (session, epoch) values ($1, 1) on conflict (session) do update set epoch = 1", [session]);
    await store.putTurn(session, 1, turn as never);
    return turn;
  };
  const handler: Partial<HandlerDeps> = { db, clock, newId };
  const deps = { ...handler, schedules } as TaskDeps;
  jobs.wake();
  await settle();

  return {
    db,
    schedules,
    launched,
    told,
    summary,
    closed,
    closing: (reply: Answer) => {
      closing = reply;
    },
    /** What the hub does every minute. */
    minute: async () => {
      now += MINUTE;
      schedules.look();
      await schedules.sweep();
      await settle();
    },
    answer: (reply: typeof answer) => {
      answer = reply;
    },
    create: async (rule: Rule, action: TaskAction = inWorkspace, more: Partial<Pick<OpParams<"task/create">, "max_running" | "when_full" | "close_session">> = {}) => {
      const made = await taskCreate(deps, by, { request_id: newId(), name: "Fixture", triggers: [{ kind: "schedule", rule, timezone: "UTC" }], action, ...more });
      if (!made.ok) throw new Error(made.error);
      await settle();
      return made.value.result.task;
    },
    update: async (task: string, changes: OpParams<"task/update">["changes"]) => {
      const done = await taskUpdate(deps, by, { task, version: (await getTask(database, task))?.version ?? 0, changes });
      await settle();
      return done;
    },
    pause: (task: string) => taskPause(deps, { task }),
    resume: async (task: string) => {
      const done = await taskResume(deps, { task });
      await settle();
      return done;
    },
    run: async (task: string) => {
      const run = await taskRun(deps, { request_id: newId(), task });
      if (!run.ok) throw new Error(run.error);
      await settle();
      return run.value.result.run;
    },
    cancel: (run: string) => taskCancelRun(deps, { run }),
    pauseAll: async (paused: boolean) => {
      await updateSetting(database, { key: "automations", value: { paused }, version: undefined }, clock.now());
      if (!paused) await schedules.drainAll();
      await settle();
    },
    view: async (task: string) => {
      const got = await taskGet(deps, { task });
      if (!got.ok) throw new Error(got.error);
      return got.value.result;
    },
    /** Oldest first. */
    runs: async (task: string): Promise<RunRow[]> => (await pageRuns(database, task, undefined, 100)).reverse(),
    /** Moves the clock on in small steps, as the hub's tick does. */
    advance: async (minutes: number, step = MINUTE / 2) => {
      const to = now + minutes * MINUTE;
      while (now < to) {
        now = Math.min(to, now + step);
        schedules.look();
        scheduler.runDue();
        await settle();
      }
    },
    /** Time passes before the hub gets to anything. */
    pass: (minutes: number) => {
      now += minutes * MINUTE;
    },
    /** The clock jumps: the machine slept. */
    sleep: async (minutes: number) => {
      now += minutes * MINUTE;
      scheduler.runDue();
      await settle();
    },
    /** The hub is gone and starts again later. */
    restart: async (minutes: number) => {
      schedules.close();
      await jobs.stop();
      const again = await start({ db: database, at: now + minutes * MINUTE });
      await again.schedules.sweep();
      return again;
    },
    record,
    turn: async (session: string, input: string, over: object = {}) => {
      const turn = await record(session, input, over);
      schedules.written(session, [{ session, epoch: 1, seq: 1, event: { type: "turn_updated", turn } } as never]);
      await settle();
      return turn.id;
    },
    say: async (session: string, turn: string, text: string) => {
      const item = {
        id: `say-${turn}`,
        turn,
        pos: 2000,
        rev: 1,
        actor: { kind: "agent" },
        created_at: clock.now().toISOString(),
        final: true,
        fallback: text,
        body: { type: "agent_message", text },
        source: { decoder: "fixture", decoder_version: "1", channel: "transcript" },
      };
      await store.putItem(session, 1, item as never);
      schedules.written(session, [{ session, epoch: 1, seq: 2, event: { type: "item_added", item } } as never]);
      await settle();
    },
    settle,
  };
}

const states = (runs: readonly RunRow[]) => runs.map((run) => (run.reason ? `${run.state}:${run.reason}` : run.state));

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
    // The session's own notification says so.
    expect(hub.told).toEqual([]);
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
    expect([hub.launched.length, hub.told]).toEqual([2, []]);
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

describe("a task that closes its sessions", () => {
  async function succeeded(over: { readonly status?: string } = {}) {
    const hub = await start();
    const task = await hub.create({ kind: "daily", time: "09:00" }, inWorkspace, { close_session: true });
    const { id } = await hub.run(task.id);
    const session = (await hub.runs(task.id))[0]!.session_id!;
    const turn = await hub.turn(session, id, over);
    return { hub, task, session, turn, id };
  }
  const wrote = async (hub: Awaited<ReturnType<typeof start>>, session: string, turn: string, id: string, pos: number, over: object) => {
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

  test("never closes a session it only writes to", async () => {
    const hub = await start();
    expect(await hub.create(every(10), toSession, { close_session: true }).catch((error: Error) => error.message)).toBe("invalid_params");
    const task = await hub.create(every(10), inWorkspace, { close_session: true });
    expect(await hub.update(task.id, { action: toSession })).toMatchObject({ value: { result: { task: { close_session: false } } } });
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
