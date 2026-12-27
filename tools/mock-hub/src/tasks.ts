// Scheduled tasks of the mock hub. Times come from the hub's own rule module; a run started here ends at once, so the
// interface can be tried without agents. Queued runs wait until the run ahead of them is gone.
import type { JsonValue } from "@agent-bridge/protocol";
import { type CoveTask, OPS, type OpName, type OpParams, type Rule, scheduleOf, TASK_PREVIEW_DEFAULT, TASK_RECENT_RUNS, type TaskAction, type TaskRun } from "@cove/backend/ops";
import { nextRuns, RuleError } from "../../../backend/src/hub/schedules/rule.js";

import type { CoveCallContext } from "./cove.js";
import { MockError, paginate } from "./protocol.js";
import { actorOf, type HubListeners, type MockState, nextId, nowIso } from "./state.js";

interface TaskCall {
  readonly state: MockState;
  readonly listeners: HubListeners;
  readonly ctx: CoveCallContext;
}

type TaskOp = Extract<OpName, `task/${string}`>;
type Handlers = { readonly [Op in TaskOp]: (on: TaskCall, params: OpParams<Op>) => unknown };

/** Every `_cove/task/*` operation; anything else is `undefined`. */
export function dispatchTaskOp(on: TaskCall, op: OpName, params: Record<string, unknown>): { readonly result: unknown } | undefined {
  return isTaskOp(op) ? { result: call(on, op, params) } : undefined;
}

function call<Op extends TaskOp>(on: TaskCall, op: Op, params: Record<string, unknown>): unknown {
  return handlers[op](on, OPS[op].params.parse(params) as OpParams<Op>);
}

function isTaskOp(op: OpName): op is TaskOp {
  return Object.hasOwn(handlers, op);
}

const handlers: Handlers = {
  "task/list": ({ state }, p) => ({ ...paginate([...state.tasks.values()], p.after, p.limit), cursor: state.topicLog.cursor("tasks") }),
  "task/get": ({ state }, p) => {
    const task = taskOf(state, p.task);
    return { task, next_runs: task.paused ? [] : upcoming(state, task, TASK_PREVIEW_DEFAULT) };
  },
  "task/create": (on, p) => {
    checkTarget(on.state, p.action);
    const next = firstTime(on.state, p);
    return add(on, {
      name: p.name,
      triggers: p.triggers,
      action: p.action,
      max_running: p.max_running ?? 1,
      when_full: p.when_full ?? "queue",
      close_session: p.close_session ?? false,
      same_session: p.same_session ?? false,
      paused: p.paused === true,
      ...(p.paused ? {} : { next_at: next }),
    });
  },
  "task/update": (on, p) => {
    const task = taskOf(on.state, p.task);
    if (task.version !== p.version) throw new MockError("conflict", "task version mismatch", { current: task as unknown as JsonValue });
    if (p.changes.action) checkTarget(on.state, p.changes.action);
    if (p.changes.triggers) firstTime(on.state, { triggers: p.changes.triggers });
    Object.assign(task, p.changes);
    if (task.paused_reason === "once_done" && p.changes.triggers) task.paused = false;
    schedule(on.state, task);
    return edited(on, task);
  },
  "task/delete": ({ state, listeners }, p) => {
    taskOf(state, p.task);
    state.tasks.delete(p.task);
    state.taskRuns.delete(p.task);
    listeners.onTopicChange("tasks", undefined, state.topicLog.append({ removes: [p.task] }, "tasks"));
    return {};
  },
  "task/duplicate": (on, p) => {
    const { name, triggers, action, max_running, when_full, close_session, same_session } = taskOf(on.state, p.task);
    return add(on, { name, triggers, action, max_running, when_full, close_session, same_session, paused: true });
  },
  "task/pause": (on, p) => {
    const task = taskOf(on.state, p.task);
    task.paused = true;
    task.paused_reason = "user";
    schedule(on.state, task);
    return edited(on, task);
  },
  "task/resume": (on, p) => {
    const task = taskOf(on.state, p.task);
    if (task.paused_reason === "once_done" || upcoming(on.state, task, 1).length === 0) throw new MockError("once_done", "one-time task already ran");
    task.paused = false;
    schedule(on.state, task);
    return edited(on, task);
  },
  "task/run": (on, p) => {
    const { state } = on;
    const task = taskOf(state, p.task);
    const runs = runsOf(state, task.id);
    const now = nowIso(state);
    const waits = runs.some((run) => run.state === "queued") || runs.filter((run) => run.state === "running").length >= task.max_running;
    const run: TaskRun = {
      id: nextId(state, "0190a8r1"),
      task: task.id,
      planned_at: now,
      trigger: "manual",
      ...(waits ? { state: "queued" } : { state: "ok", summary: "Done.", started_at: now, finished_at: now }),
    };
    return { run: put(on, task, run) };
  },
  "task/cancel_run": (on, p) => {
    const found = [...on.state.taskRuns.values()].flat().find((run) => run.id === p.run);
    if (!found) throw new MockError("not_found", "run not found");
    if (found.state !== "queued") throw new MockError("run_started", "the run already started");
    return { run: put(on, taskOf(on.state, found.task), { ...found, state: "skipped", reason: "cancelled", finished_at: nowIso(on.state) }) };
  },
  "task/runs": ({ state }, p) => {
    taskOf(state, p.task);
    return { ...paginate(runsOf(state, p.task), p.after, p.limit), cursor: state.topicLog.cursor("task_runs", p.task) };
  },
  "task/preview": ({ state }, p) => ({ next: times(state, p.rule, p.timezone, p.count ?? TASK_PREVIEW_DEFAULT) }),
  "task/mark_seen": (on, p) => {
    const task = taskOf(on.state, p.task);
    task.unseen_failure = false;
    publish(on, task);
    return { task };
  },
};

function taskOf(state: MockState, id: string): CoveTask {
  const task = state.tasks.get(id);
  if (!task) throw new MockError("not_found", "task not found");
  return task;
}

/** Newest first. */
function runsOf(state: MockState, task: string): TaskRun[] {
  return state.taskRuns.get(task) ?? [];
}

function times(state: MockState, rule: Rule, timezone: string, count: number): string[] {
  try {
    return nextRuns(rule, timezone, state.now(), count).map((at) => at.toISOString());
  } catch (error) {
    if (error instanceof RuleError) throw new MockError("invalid_rule", error.message, { reason: error.reason });
    throw error;
  }
}

function upcoming(state: MockState, task: Pick<CoveTask, "triggers">, count: number): string[] {
  const trigger = scheduleOf(task.triggers);
  return trigger ? times(state, trigger.rule, trigger.timezone, count) : [];
}

function firstTime(state: MockState, task: Pick<CoveTask, "triggers">): string {
  const next = upcoming(state, task, 1)[0];
  if (next === undefined) throw new MockError("invalid_rule", "the rule has no time to come", { reason: "never" });
  return next;
}

function checkTarget(state: MockState, action: TaskAction): void {
  if (action.kind === "create" && !state.devices.has(action.device)) throw new MockError("device_not_usable", "cannot use target device");
  if (action.kind === "send" && !state.sessions.has(action.session)) throw new MockError("not_found", "target session not found");
}

function schedule(state: MockState, task: CoveTask): void {
  const next = task.paused ? undefined : upcoming(state, task, 1)[0];
  if (next === undefined) delete task.next_at;
  else task.next_at = next;
  if (!task.paused) delete task.paused_reason;
}

function add(on: TaskCall, task: Pick<CoveTask, "name" | "triggers" | "action" | "max_running" | "when_full" | "close_session" | "same_session" | "paused" | "next_at">): { readonly task: CoveTask } {
  const { state, ctx } = on;
  const at = nowIso(state);
  const by = actorOf(ctx);
  const made: CoveTask = {
    ...task,
    ...(task.paused && { paused_reason: "user" }),
    id: nextId(state, "0190a8t1"),
    created_at: at,
    updated_at: at,
    created_by: by,
    updated_by: by,
    recent_runs: [],
    queued: 0,
    unseen_failure: false,
    version: 1,
  };
  state.tasks.set(made.id, made);
  state.taskRuns.set(made.id, []);
  publish(on, made);
  return { task: made };
}

function edited(on: TaskCall, task: CoveTask): { readonly task: CoveTask } {
  task.updated_at = nowIso(on.state);
  task.updated_by = actorOf(on.ctx);
  task.version += 1;
  publish(on, task);
  return { task };
}

/** Stores a run, new or changed, with what its task shows of it. */
function put(on: TaskCall, task: CoveTask, run: TaskRun): TaskRun {
  const { state, listeners } = on;
  const others = runsOf(state, task.id);
  const known = others.some((other) => other.id === run.id);
  state.taskRuns.set(task.id, known ? others.map((other) => (other.id === run.id ? run : other)) : [run, ...others]);
  Object.assign(task, runFields(runsOf(state, task.id)));
  listeners.onTopicChange("task_runs", task.id, state.topicLog.append({ upserts: [run] }, "task_runs", task.id));
  publish(on, task);
  return run;
}

/** What a task carries of its runs (newest first). */
export function runFields(runs: readonly TaskRun[]): Pick<CoveTask, "recent_runs" | "queued" | "last_run"> {
  const last = runs.find((run) => run.state !== "queued" && run.state !== "skipped");
  const queued = runs.filter((run) => run.state === "queued").length;
  return { recent_runs: runs.filter((run) => run.state !== "queued").slice(0, TASK_RECENT_RUNS), queued, ...(last && { last_run: last }) };
}

function publish({ state, listeners }: TaskCall, task: CoveTask): void {
  listeners.onTopicChange("tasks", undefined, state.topicLog.append({ upserts: [task] }, "tasks"));
}
