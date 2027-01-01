// Scheduled tasks on a real database for their tests: due times go through the job runner, launches are answered by
// the test, and how runs end is read from the hosted store.
import { afterEach } from "bun:test";
import type { JsonObject } from "@agent-bridge/protocol";

import { PostgresAbpStore } from "../../../src/hub/db/abp-store/store.js";
import { archiveSession, insertSession, reopenSession } from "../../../src/hub/db/repos/session-writes.js";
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
import type { SqlDatabase } from "../../../src/platform/db.js";
import { noopLogger } from "../../../src/shared/log.js";
import { agent, ids } from "../../contract/fixtures.js";
import { seedHub } from "../../contract/hub-fixture.js";
import { createSchemaTemplate, useDatabaseTemplate } from "../../db/database.js";
import { FakeScheduler } from "../support/fakes.js";

export const START = Date.parse("2030-01-07T08:00:00.000Z");
const MINUTE = 60_000;
const by = { kind: "device", device: ids.personalDevice, client: ids.ownerClient } as const;
export const inWorkspace: Extract<TaskAction, { kind: "create" }> = {
  kind: "create",
  device: ids.personalDevice,
  agent,
  workspace: ids.workspace,
  new_worktree: false,
  config: {},
  prompt: "Check the build",
  attachments: [],
};
export const command: TaskAction = { ...inWorkspace, agent: "shell", prompt: "npm test" };
export const toSession: TaskAction = { kind: "send", session: ids.secondSession, prompt: "Go on", attachments: [] };
export const every = (minutes: number): Rule => ({ kind: "every", minutes });

type LaunchParams = JsonObject | OpParams<"session/create"> | OpParams<"session/resume">;
type Launched = { readonly as: unknown; readonly params: LaunchParams };

/** Call at the top of a test file: opens a hub with a database of its own, closed after its test. */
export function useTaskHubs(): () => Promise<TaskHub> {
  const openSeeded = useDatabaseTemplate(() => createSchemaTemplate((db) => seedHub(db, { kind: "standard" })));
  const open: AsyncDisposable[] = [];
  afterEach(async () => {
    for (const item of open.splice(0)) await item[Symbol.asyncDispose]();
  });
  return async () => {
    const fixture = await openSeeded();
    open.push(fixture);
    // The seeded tasks have tests of their own.
    await fixture.db.query("delete from tasks");
    await fixture.db.query("delete from jobs");
    return startHub(fixture.db, START);
  };
}

export type TaskHub = Awaited<ReturnType<typeof startHub>>;

async function startHub(db: SqlDatabase, at: number) {
  let now = at;
  const store = new PostgresAbpStore(db);
  const clock = { now: () => new Date(now) };
  const scheduler = new FakeScheduler(() => now);
  let next = now - START;
  const newId = () => `0190a8f0-0000-7000-b000-${(next++).toString(16).padStart(12, "0")}`;
  const launched: Launched[] = [];
  const told: RunNotice[] = [];
  const closed: JsonObject[] = [];
  let closing: Answer = { ok: true, session: "" };
  let answer: (params: LaunchParams) => Promise<Answer> = async (params) => makeSession(String("request_id" in params ? params.request_id : params.input_id), params);

  /** What `session/create` leaves behind: a session row stamped with the request, and its summary. */
  async function makeSession(request: string, params: LaunchParams): Promise<Answer> {
    if ("session" in params) return { ok: true, session: String(params.session) };
    const id = newId();
    await insertSession(db, { id, device: ids.personalDevice, created_by: { kind: "task", task: "t", run: request }, request_id: request, workspace_id: ids.workspace }, clock.now());
    await summary(id, { agent: { id: String(params.agent), name: "Agent", support: "supported" } });
    return { ok: true, session: id };
  }
  async function summary(id: string, over: object = {}) {
    const [seeded] = (await db.query<{ summary: string }>("select summary from abp_summaries where session = $1", [ids.secondSession])).rows;
    const { state, ...idle } = JSON.parse(seeded!.summary);
    const { background: _background, ...quiet } = state;
    await store.putSummary({ ...idle, id, state: quiet, ...over });
    schedules.summaryChanged(id);
  }
  const reopen = (session: string) => reopenSession(db, session, { workspace: ids.workspace, worktree: null, service: null, name: null }, clock.now());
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
    resume: async (as, params) => {
      const resumed = await launch(as, params);
      if (resumed.ok) await reopen(params.session);
      return resumed;
    },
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
    await db.query("insert into abp_sessions (session, epoch) values ($1, 1) on conflict (session) do update set epoch = 1", [session]);
    await store.putTurn(session, 1, turn as never);
    return turn;
  };
  const handler: Partial<HandlerDeps> = { db, clock, newId };
  const deps = { ...handler, schedules } as TaskDeps;
  const edit = async (task: string, changes: OpParams<"task/update">["changes"]) => taskUpdate(deps, by, { task, version: (await getTask(db, task))?.version ?? 0, changes });
  jobs.wake();
  await settle();

  return {
    db,
    schedules,
    launched,
    clock,
    newId,
    deps,
    by,
    told,
    summary,
    reopen: (session: string) => reopen(session),
    /** The session ended and is in the archive. */
    archive: async (session: string) => {
      await archiveSession(db, session, clock.now(), undefined);
      await summary(session, { state: { presence: "exited", activity: "idle", since: clock.now().toISOString(), fresh: true } });
    },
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
    /** The answer a launch gets unless the test gives another. */
    make: (params: LaunchParams) => makeSession(String("request_id" in params ? params.request_id : params.input_id), params),
    answer: (reply: typeof answer) => {
      answer = reply;
    },
    create: async (rule: Rule, action: TaskAction = inWorkspace, more: Partial<Pick<OpParams<"task/create">, "max_running" | "when_full" | "close_session" | "same_session">> = {}) => {
      const made = await taskCreate(deps, by, { request_id: newId(), name: "Fixture", triggers: [{ kind: "schedule", rule, timezone: "UTC" }], action, ...more });
      if (!made.ok) throw new Error(made.error);
      await settle();
      return made.value.result.task;
    },
    edit,
    update: async (...args: Parameters<typeof edit>) => {
      const done = await edit(...args);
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
      await updateSetting(db, { key: "automations", value: { paused }, version: undefined }, clock.now());
      if (!paused) await schedules.drainAll();
      await settle();
    },
    view: async (task: string) => {
      const got = await taskGet(deps, { task });
      if (!got.ok) throw new Error(got.error);
      return got.value.result;
    },
    /** Oldest first. */
    runs: async (task: string): Promise<RunRow[]> => (await pageRuns(db, task, undefined, 100)).reverse(),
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
      const again = await startHub(db, now + minutes * MINUTE);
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

export const states = (runs: readonly RunRow[]) => runs.map((run) => (run.reason ? `${run.state}:${run.reason}` : run.state));
