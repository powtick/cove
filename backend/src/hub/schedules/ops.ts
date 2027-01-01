// `_cove/task/*` (docs/architecture/api.md §3.7): checking and storing what the user sets. Running it is `service.ts`.
import { jsonEqual } from "@agent-bridge/protocol";
import { type CoveActor, eventOf, type OpName, type OpParams, type OpResult, type Rule, scheduleOf, type TaskAction } from "../../ops/index.js";
import { pageToken, readPageToken } from "../../ops/page-token.js";
import type { SqlRunner } from "../../platform/db.js";
import { PAGE_DEFAULT_LIMIT, TASK_PREVIEW_DEFAULT } from "../../shared/constants.js";
import { downloadName, keepForTask, usableRefs } from "../db/repos/files.js";
import { getNode } from "../db/repos/nodes.js";
import { identities } from "../db/repos/plugin-accounts.js";
import { pluginsById } from "../db/repos/plugins.js";
import { sessionFacts } from "../db/repos/sessions.js";
import { pageRuns } from "../db/repos/task-runs.js";
import { defineTask, deleteTask, getTask, insertTask, listTasks, lockTask, markFailuresSeen, setSchedule, type TaskDefinition, type TaskRow } from "../db/repos/tasks.js";
import { lockTopic } from "../db/repos/topics.js";
import { findWorktree, workspacePath } from "../db/repos/workspaces.js";
import { commitTx, type Handled, type HandlerDeps, jsonObject } from "../handlers/context.js";
import { type Outcome, ok, Refused, refusal, refuse } from "../outcome.js";
import { allowsEventInput, isCommand, opensConversation, startsAlike } from "./launch.js";
import { nextRuns, RuleError } from "./rule.js";
import { type Schedules, upcoming } from "./service.js";
import { runView, taskViews } from "./view.js";

export interface TaskDeps extends HandlerDeps {
  readonly schedules: Schedules;
}

type Reply<Op extends OpName> = Promise<Outcome<Handled<OpResult<Op>>>>;

export async function taskList(deps: TaskDeps, p: OpParams<"task/list">): Reply<"task/list"> {
  const limit = p.limit ?? PAGE_DEFAULT_LIMIT;
  const cursor = deps.cursor("tasks");
  const after = p.after === undefined ? undefined : readPageToken(p.after, 1)?.[0];
  if (p.after !== undefined && after === undefined) return refuse("invalid_params");
  const rows = await listTasks(deps.db, after, limit + 1);
  const shown = rows.slice(0, limit);
  const last = shown.at(-1);
  return ok({ result: { items: await taskViews(deps.db, shown), ...(rows.length > limit && last && { next: pageToken([last.id]) }), cursor } });
}

export async function taskGet(deps: TaskDeps, p: OpParams<"task/get">): Reply<"task/get"> {
  const row = await getTask(deps.db, p.task);
  const [task] = row ? await taskViews(deps.db, [row]) : [];
  if (!row || !task) return refuse("not_found");
  return ok({ result: { task, next_runs: row.paused_reason === null ? comingRuns(row, deps.clock.now()) : [] } });
}

export function taskCreate(deps: TaskDeps, by: CoveActor, p: OpParams<"task/create">): Reply<"task/create"> {
  return refusal(async () => {
    const now = deps.clock.now();
    const definition: TaskDefinition = {
      name: named(p.name),
      triggers: p.triggers,
      action: await withFileNames(deps.db, p.action),
      max_running: p.max_running ?? 1,
      when_full: p.when_full ?? "queue",
      close_session: p.close_session ?? false,
      same_session: p.same_session ?? false,
      report: p.report ?? true,
    };
    if (!(await allowsEventInput(deps.db, definition))) return refuse("invalid_params");
    await checkTrigger(deps.db, definition);
    const next = checkedNext(definition, now);
    await checkAction(deps, definition, now);
    const id = deps.newId();
    await store(deps, { definition, id, by, paused: p.paused ?? false, next }, now);
    return changed(deps, id);
  });
}

export function taskUpdate(deps: TaskDeps, by: CoveActor, p: OpParams<"task/update">): Reply<"task/update"> {
  return refusal(async () => {
    const now = deps.clock.now();
    const before = await getTask(deps.db, p.task);
    if (!before) return refuse("not_found");
    const definition = await redefined(deps.db, before, p.changes);
    // Clients send the triggers with every edit. The same ones leave the schedule alone, a time that has just come included.
    const retimed = !jsonEqual(jsonObject(definition).triggers, jsonObject(before).triggers);
    if (!(await editAllowed(deps.db, before, definition, retimed, p.changes.action))) return refuse("invalid_params");
    if (dropsSelection(p, before, definition)) return refuse("invalid_params");
    if (retimed) await checkTrigger(deps.db, definition);
    const next = retimed ? checkedNext(definition, now) : undefined;
    // A new name or time needs nothing of the action: it may have lost its session or folder meanwhile.
    if (actionChanged(p.changes)) await checkAction(deps, definition, now);
    const stale = await commitTx(deps)(async (tx) => {
      const resolved = await resolveTarget(tx, definition);
      const task = await lockTask(tx, p.task);
      if (task?.version !== p.version) return true;
      await defineTask(tx, task.id, { ...resolved, by, leaves: !definition.same_session || !startsAlike(task.action, definition.action) }, now);
      if (p.changes.action) await keepForTask(tx, { task: task.id, refs: refsOf(definition.action), newId: deps.newId }, now);
      // A one-time task that is over is armed again by a new time; what the user paused stays paused.
      const armed = armedByEdit(task);
      if (retimed && armed) await setNext(deps, tx, task.id, next, now);
      return false;
    });
    if (stale) {
      const [current] = await taskViews(deps.db, [(await getTask(deps.db, p.task)) ?? before]);
      return refuse("conflict", current && { current: jsonObject(current) });
    }
    if (p.changes.max_running !== undefined) await deps.schedules.drain(p.task);
    deps.schedules.wake();
    return changed(deps, p.task);
  });
}

async function editAllowed(db: SqlRunner, before: TaskRow, definition: TaskDefinition, retimed: boolean, action: TaskAction | undefined) {
  if (retimed && isCommand(before.action) && eventOf(definition.triggers)) return false;
  return (!retimed && !action) || allowsEventInput(db, definition);
}
function armedByEdit(task: TaskRow) {
  return task.paused_reason === null || task.paused_reason === "once_done";
}
function actionChanged(changes: OpParams<"task/update">["changes"]) {
  return !!changes.action || SHAPES.some((field) => changes[field] !== undefined);
}
function dropsSelection(p: OpParams<"task/update">, before: TaskDefinition, after: TaskDefinition) {
  return (!p.account_selection && losesAccount(before, after)) || (!p.explicit_change && losesTarget(before, after));
}
function losesAccount(before: TaskDefinition, after: TaskDefinition) {
  const old = eventOf(before.triggers),
    next = eventOf(after.triggers);
  if (!old || !next || next.account || next.unavailable) return false;
  if (old.account || old.unavailable) return true;
  return old.sources?.some((s) => s.account) && !next.sources?.every((s) => s.account);
}
function losesTarget(before: TaskDefinition, after: TaskDefinition) {
  if (eventOf(before.triggers) && !eventOf(after.triggers)) return true;
  return before.action.kind === "send" && before.action.topic && (after.action.kind !== "send" || !after.action.topic);
}

/** What has to fit the action. */
const SHAPES = ["max_running", "close_session", "same_session"] as const;

async function redefined(db: SqlRunner, before: TaskRow, changes: OpParams<"task/update">["changes"]): Promise<TaskDefinition> {
  const { name, triggers, max_running, when_full, close_session, same_session, report } = changes;
  const action = changes.action ? await withFileNames(db, changes.action) : before.action;
  // What the new action has no use for goes with the old one.
  const same = same_session ?? (before.same_session && opensConversation(action));
  return {
    name: name === undefined ? before.name : named(name),
    triggers: triggers ?? before.triggers,
    action,
    max_running: max_running ?? (same || action.kind === "send" ? 1 : before.max_running),
    when_full: when_full ?? before.when_full,
    close_session: close_session ?? (before.close_session && opensConversation(action)),
    same_session: same,
    report: report ?? before.report,
  };
}

export async function taskDelete(deps: TaskDeps, p: OpParams<"task/delete">): Reply<"task/delete"> {
  const gone = await commitTx(deps)(async (tx) => {
    if (!(await lockTask(tx, p.task))) return false;
    await keepForTask(tx, { task: p.task, refs: [], newId: deps.newId }, deps.clock.now());
    await deleteTask(tx, p.task);
    await deps.schedules.schedule(tx, p.task, undefined, deps.clock.now());
    return true;
  });
  return gone ? ok({ result: {}, effects: { tasks: [p.task] } }) : refuse("not_found");
}

export async function taskDuplicate(deps: TaskDeps, by: CoveActor, p: OpParams<"task/duplicate">): Reply<"task/duplicate"> {
  const from = await getTask(deps.db, p.task);
  if (!from) return refuse("not_found");
  if (!(await allowsEventInput(deps.db, from))) return refuse("invalid_params");
  const id = deps.newId();
  const { name, triggers, action, max_running, when_full, close_session, same_session, report } = from;
  await store(deps, { definition: { name, triggers, action, max_running, when_full, close_session, same_session, report }, id, by, paused: true, next: undefined }, deps.clock.now());
  return changed(deps, id);
}

export async function taskPause(deps: TaskDeps, p: OpParams<"task/pause">): Reply<"task/pause"> {
  const now = deps.clock.now();
  const found = await commitTx(deps)(async (tx) => {
    const task = await lockTask(tx, p.task);
    if (!task) return false;
    await setSchedule(tx, task.id, { next_at: undefined, paused_reason: "user" }, now);
    await deps.schedules.schedule(tx, task.id, undefined, now);
    return true;
  });
  return found ? changed(deps, p.task) : refuse("not_found");
}

export async function taskResume(deps: TaskDeps, p: OpParams<"task/resume">): Reply<"task/resume"> {
  const now = deps.clock.now();
  const outcome = await commitTx(deps)(async (tx) => {
    const task = await lockTask(tx, p.task);
    if (!task) return refuse("not_found");
    const next = upcoming(task, now);
    if (next === undefined && !eventOf(task.triggers)) return refuse("once_done");
    if (task.paused_reason !== null) await setNext(deps, tx, task.id, next, now);
    return ok(undefined);
  });
  if (!outcome.ok) return outcome;
  deps.schedules.wake();
  await deps.schedules.drain(p.task);
  return changed(deps, p.task);
}

export async function taskRun(deps: TaskDeps, p: OpParams<"task/run">): Reply<"task/run"> {
  const run = await deps.schedules.runNow(p.task, p.event);
  return run.ok ? ok({ result: { run: runView(run.value) }, effects: { tasks: [p.task], task_runs: [run.value.id] } }) : run;
}

export async function taskCancelRun(deps: TaskDeps, p: OpParams<"task/cancel_run">): Reply<"task/cancel_run"> {
  const run = await deps.schedules.cancel(p.run);
  return run.ok ? ok({ result: { run: runView(run.value) }, effects: { tasks: [run.value.task_id], task_runs: [run.value.id] } }) : run;
}

export async function taskRuns(deps: TaskDeps, p: OpParams<"task/runs">): Reply<"task/runs"> {
  const limit = p.limit ?? PAGE_DEFAULT_LIMIT;
  const cursor = deps.cursor("task_runs", p.task);
  if (!(await getTask(deps.db, p.task))) return refuse("not_found");
  const [at, id] = p.after === undefined ? [] : (readPageToken(p.after, 2) ?? []);
  if (p.after !== undefined && (at === undefined || id === undefined || Number.isNaN(Date.parse(at)))) return refuse("invalid_params");
  const rows = await pageRuns(deps.db, p.task, at === undefined || id === undefined ? undefined : { at, id }, limit + 1);
  const shown = rows.slice(0, limit);
  const last = shown.at(-1);
  return ok({ result: { items: shown.map(runView), ...(rows.length > limit && last && { next: pageToken([last.created_at, last.id]) }), cursor } });
}

export function taskPreview(deps: TaskDeps, p: OpParams<"task/preview">): Reply<"task/preview"> {
  return refusal(async () => ok({ result: { next: times(p.rule, p.timezone, deps.clock.now(), p.count ?? TASK_PREVIEW_DEFAULT) } }));
}

export async function taskMarkSeen(deps: TaskDeps, p: OpParams<"task/mark_seen">): Reply<"task/mark_seen"> {
  if (!(await markFailuresSeen(deps.db, p.task, deps.clock.now()))) return refuse("not_found");
  const seen = await changed(deps, p.task);
  return seen.ok ? ok({ result: seen.value.result, effects: { ...seen.value.effects, task_seen: p.task } }) : seen;
}

// ------------------------------------------------------------------ checks

function named(name: string): string {
  const trimmed = name.trim();
  if (trimmed === "") throw new Refused("invalid_params");
  return trimmed;
}

/** The rule's times; one that means nothing is `invalid_rule`. */
function times(rule: Rule, timezone: string, after: Date, count: number): string[] {
  try {
    return nextRuns(rule, timezone, after.getTime(), count).map((at) => at.toISOString());
  } catch (error) {
    if (error instanceof RuleError) throw new Refused("invalid_rule", { reason: error.reason });
    throw error;
  }
}

/** The first run of a task being saved. A schedule without one, such as a time that is over, is refused. */
async function checkTrigger(db: SqlRunner, task: TaskDefinition) {
  const trigger = eventOf(task.triggers);
  if (!trigger) return;
  const [row] = await pluginsById(db, [trigger.plugin]);
  if (!row) throw new Refused("invalid_params");
  const slots = await identities(db, row);
  if (trigger.account && !slots.some((s) => s.account?.id === trigger.account)) throw new Refused("invalid_params");
  if (trigger.sources?.some((s) => s.account && (!slots.some((slot) => slot.account?.id === s.account) || (trigger.account && s.account !== trigger.account)))) throw new Refused("invalid_params");
  if (trigger.sources && slots.length > 1 && !trigger.account && trigger.sources.some((s) => !s.account)) throw new Refused("invalid_params");
  if ((!row.enabled && !slots.some((s) => s.enabled)) || !trigger.types.every((type) => row.manifest.events.some((e) => e.type === type))) throw new Refused("invalid_params");
}

/** Lock the topic before the task, as during a transfer of leadership. */
async function resolveTarget(tx: SqlRunner, task: TaskDefinition): Promise<TaskDefinition> {
  const { action } = task;
  if (action.kind !== "send" || !action.topic) return task;
  const topic = await lockTopic(tx, action.topic);
  if (!topic) throw new Refused("not_found");
  const resolved = { ...task, action: { ...action, session: topic.main_session } };
  if (!(await allowsEventInput(tx, resolved))) throw new Refused("invalid_params");
  return resolved;
}

function checkedNext(task: TaskDefinition, now: Date): Date | undefined {
  if (eventOf(task.triggers)) return undefined;
  const next = comingRuns(task, now)[0];
  if (next === undefined) throw new Refused("invalid_rule", { reason: "never" });
  return new Date(next);
}

function comingRuns(task: Pick<TaskRow, "triggers">, now: Date): string[] {
  const schedule = scheduleOf(task.triggers);
  return schedule === undefined ? [] : times(schedule.rule, schedule.timezone, now, TASK_PREVIEW_DEFAULT);
}

async function checkAction(deps: TaskDeps, task: TaskDefinition, now: Date): Promise<void> {
  const { db } = deps;
  const { action } = task;
  if (!fits(task)) throw new Refused("invalid_params");
  const refused = action.kind === "send" ? (action.topic || (await sessionFacts(db, action.session)) ? undefined : "not_found") : await missingPlace(db, action);
  if (refused) throw new Refused(refused);
  const refs = refsOf(action);
  const usable = await usableRefs(db, { refs }, now);
  if (refs.some((ref) => !usable.has(ref))) throw new Refused("attachment_unavailable");
}

/** Whether the options are ones this action can have: one session takes one message at a time, a terminal ends with its command, and only a session it opened is closed. */
function fits({ action, max_running, close_session, same_session }: TaskDefinition): boolean {
  if ((same_session || close_session) && !opensConversation(action)) return false;
  if (max_running !== 1 && (same_session || action.kind === "send")) return false;
  if (action.kind === "send") return true;
  return !action.new_worktree || action.worktree === undefined;
}

async function missingPlace(db: SqlRunner, action: Extract<TaskAction, { kind: "create" }>): Promise<"device_not_usable" | "not_found" | undefined> {
  const node = await getNode(db, action.device);
  if (!node || node.removed_at !== null) return "device_not_usable";
  const place = action.worktree === undefined ? await workspacePath(db, action.device, action.workspace) : await findWorktree(db, action.device, action.worktree);
  return place === undefined ? "not_found" : undefined;
}

/** Clients show an attachment by its file's own name, whatever they sent. */
async function withFileNames(db: SqlRunner, action: TaskAction): Promise<TaskAction> {
  const attachments = await Promise.all(
    action.attachments.map(async ({ ref, as }) => {
      const name = await downloadName(db, ref);
      return { ref, as, ...(name !== undefined && { name }) };
    }),
  );
  return { ...action, attachments };
}

function refsOf(action: TaskAction): string[] {
  return [...new Set(action.attachments.map(({ ref }) => ref))];
}

// ------------------------------------------------------------------ writes

interface NewTask {
  readonly definition: TaskDefinition;
  readonly id: string;
  readonly by: CoveActor;
  readonly paused: boolean;
  readonly next: Date | undefined;
}

async function store(deps: TaskDeps, { definition, id, by, paused, next }: NewTask, now: Date): Promise<void> {
  const nextAt = paused ? undefined : next;
  await commitTx(deps)(async (tx) => {
    await insertTask(tx, { ...(await resolveTarget(tx, definition)), id, paused, next_at: nextAt, by }, now);
    await keepForTask(tx, { task: id, refs: refsOf(definition.action), newId: deps.newId }, now);
    await deps.schedules.schedule(tx, id, nextAt, now);
  });
  deps.schedules.wake();
}

async function setNext(deps: TaskDeps, tx: SqlRunner, task: string, next: Date | undefined, now: Date): Promise<void> {
  await setSchedule(tx, task, { next_at: next, paused_reason: null }, now);
  await deps.schedules.schedule(tx, task, next, now);
}

/** The answer of a write, and the push that follows it. */
async function changed(deps: TaskDeps, id: string): Promise<Outcome<Handled<{ readonly task: OpResult<"task/create">["task"] }>>> {
  const row = await getTask(deps.db, id);
  const [task] = row ? await taskViews(deps.db, [row]) : [];
  return task ? ok({ result: { task }, effects: { tasks: [id] } }) : refuse("not_found");
}
