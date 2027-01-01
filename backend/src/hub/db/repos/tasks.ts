// `tasks` (docs/architecture/tables.md §3.4): the scheduled tasks as stored. Their runs are in `task-runs.ts`.
import * as z from "zod";
import { CoveActorSchema, eventOf, TASK_WHEN_FULL, type TaskAction, TaskActionSchema, type TaskTrigger, TaskTriggerSchema, type TaskWhenFull } from "../../../ops/index.js";
import type { CoveActor } from "../../../ops/types/actor.js";
import type { SqlRow, SqlRunner } from "../../../platform/db.js";
import { readRoute, storeRoute } from "./plugin-accounts.js";
import { findPlugin } from "./plugins.js";
import { first, IDS, idList, int, iso, isoOrNull, json, text, textOrNull } from "./row.js";

/** Why a task does not run by itself; `null` while it does. */
export type PausedReason = "user" | "once_done" | "restored" | "event_limit";

/** What the user sets. */
export interface TaskDefinition {
  readonly name: string;
  readonly triggers: readonly TaskTrigger[];
  readonly action: TaskAction;
  readonly max_running: number;
  readonly when_full: TaskWhenFull;
  readonly close_session: boolean;
  readonly same_session: boolean;
  readonly report: boolean;
}

export interface TaskRow extends TaskDefinition {
  readonly id: string;
  readonly paused_reason: PausedReason | null;
  readonly next_at: string | null;
  readonly failure_seen_at: string | null;
  /** The session a task with `same_session` goes on in, once a run opened it. */
  readonly session_id: string | null;
  readonly created_by: CoveActor;
  readonly updated_by: CoveActor;
  readonly version: number;
  readonly created_at: string;
  readonly updated_at: string;
}

const COLUMNS =
  "id, name, triggers, action, max_running, when_full, close_session, same_session, report, paused_reason, next_at, failure_seen_at, session_id, created_by, updated_by, version, created_at, updated_at";
const Triggers = z.array(TaskTriggerSchema);
const PausedReasonSchema = z.enum(["user", "once_done", "restored", "event_limit"]);
const WhenFullSchema = z.enum(TASK_WHEN_FULL);

function taskRow(row: SqlRow): TaskRow {
  const paused = textOrNull(row, "paused_reason");
  return {
    id: text(row, "id"),
    name: text(row, "name"),
    triggers: Triggers.parse(json(row, "triggers")).map((t) => {
      const event = eventOf([t]);
      return event ? readRoute(event) : t;
    }),
    action: TaskActionSchema.parse(json(row, "action")),
    max_running: int(row, "max_running"),
    when_full: WhenFullSchema.parse(text(row, "when_full")),
    close_session: row.close_session === true,
    same_session: row.same_session === true,
    report: row.report === true,
    paused_reason: paused === null ? null : PausedReasonSchema.parse(paused),
    next_at: isoOrNull(row, "next_at"),
    failure_seen_at: isoOrNull(row, "failure_seen_at"),
    session_id: textOrNull(row, "session_id"),
    created_by: CoveActorSchema.parse(json(row, "created_by")),
    updated_by: CoveActorSchema.parse(json(row, "updated_by")),
    version: int(row, "version"),
    created_at: iso(row, "created_at"),
    updated_at: iso(row, "updated_at"),
  };
}

export async function getTask(db: SqlRunner, id: string): Promise<TaskRow | undefined> {
  const row = first((await db.query(`select ${COLUMNS} from tasks where id = $1`, [id])).rows);
  return row && taskRow(row);
}

/** Whoever decides what a task does next holds its row: due times, starting a run by hand, the end of a run, edits. */
export async function lockTask(tx: SqlRunner, id: string): Promise<TaskRow | undefined> {
  const row = first((await tx.query(`select ${COLUMNS} from tasks where id = $1 for update`, [id])).rows);
  return row && taskRow(row);
}

export async function tasksById(db: SqlRunner, ids: readonly string[]): Promise<TaskRow[]> {
  return (await db.query(`select ${COLUMNS} from tasks where id in ${IDS} order by id`, [idList(ids)])).rows.map(taskRow);
}

export async function listTasks(db: SqlRunner, after: string | undefined, limit: number): Promise<TaskRow[]> {
  return (await db.query(`select ${COLUMNS} from tasks where ($1::text is null or id > $1) order by id limit $2`, [after ?? null, limit])).rows.map(taskRow);
}

async function storedTriggers(tx: SqlRunner, triggers: TaskDefinition["triggers"]) {
  const event = eventOf(triggers);
  if (!event) return JSON.stringify(triggers);
  const root = await findPlugin(tx, event.plugin);
  return JSON.stringify([storeRoute(event, root?.account?.id)]);
}

export async function insertTask(
  tx: SqlRunner,
  task: TaskDefinition & { readonly id: string; readonly paused: boolean; readonly next_at: Date | undefined; readonly by: CoveActor },
  now: Date,
): Promise<TaskRow> {
  const { rows } = await tx.query(
    `insert into tasks (id, name, triggers, action, max_running, when_full, close_session, same_session, report, paused_reason, next_at, created_by, updated_by, version, created_at, updated_at)
     values ($1, $2, $3::text::jsonb, $4::text::jsonb, $5, $6, $7, $8, $9, $10, $11, $12::text::jsonb, $12::text::jsonb, 1, $13, $13) returning ${COLUMNS}`,
    [
      task.id,
      task.name,
      await storedTriggers(tx, task.triggers),
      JSON.stringify(task.action),
      task.max_running,
      task.when_full,
      task.close_session,
      task.same_session,
      task.report,
      task.paused ? "user" : null,
      task.next_at?.toISOString() ?? null,
      JSON.stringify(task.by),
      now.toISOString(),
    ],
  );
  return onlyRow(rows);
}

/** Writes the definition of a task its caller has locked; clients edit against `version`. `leaves`: the next run opens a new session. */
export async function defineTask(tx: SqlRunner, id: string, task: TaskDefinition & { readonly by: CoveActor; readonly leaves: boolean }, now: Date): Promise<void> {
  await tx.query(
    `update tasks set name = $2, triggers = $3::text::jsonb, action = $4::text::jsonb, max_running = $5, when_full = $6, close_session = $7, same_session = $8, report = $9, session_id = case when $10::boolean then null else session_id end, updated_by = $11::text::jsonb, version = version + 1, updated_at = $12 where id = $1`,
    [
      id,
      task.name,
      await storedTriggers(tx, task.triggers),
      JSON.stringify(task.action),
      task.max_running,
      task.when_full,
      task.close_session,
      task.same_session,
      task.report,
      task.leaves,
      JSON.stringify(task.by),
      now.toISOString(),
    ],
  );
  // A session that is just being opened is the one from before the change.
  if (task.leaves) await tx.query("update task_runs set opens = false where task_id = $1 and opens", [id]);
}

/** The task goes on in this session from now on, if the run was to open it. Its caller has locked the task. */
export async function goOnIn(tx: SqlRunner, id: string, run: string, session: string): Promise<void> {
  await tx.query("update tasks set session_id = $3 where id = $1 and exists (select 1 from task_runs where id = $2 and opens)", [id, run, session]);
}

/** When the task runs next, or why it does not. The schedule moving on is no edit: `version` stays. */
export async function setSchedule(tx: SqlRunner, id: string, to: { readonly next_at: Date | undefined; readonly paused_reason: PausedReason | null }, now: Date): Promise<void> {
  await tx.query("update tasks set next_at = $2, paused_reason = $3, updated_at = $4 where id = $1", [id, to.next_at?.toISOString() ?? null, to.paused_reason, now.toISOString()]);
}

export async function markFailuresSeen(db: SqlRunner, id: string, now: Date): Promise<boolean> {
  return (await db.query("update tasks set failure_seen_at = $2 where id = $1", [id, now.toISOString()])).count === 1;
}

export async function deleteTask(tx: SqlRunner, id: string): Promise<boolean> {
  return (await tx.query("delete from tasks where id = $1", [id])).count === 1;
}

function onlyRow(rows: readonly SqlRow[]): TaskRow {
  const row = first(rows);
  if (row === undefined) throw new Error("no task row returned");
  return taskRow(row);
}

export async function eventTasks(db: SqlRunner, plugin: string) {
  return (await db.query(`select ${COLUMNS} from tasks where triggers->0->>'kind'='event' and triggers->0->>'plugin'=$1 order by id`, [plugin])).rows.map(taskRow);
}

export async function lockEventTasks(tx: SqlRunner, plugin: string) {
  return (await tx.query(`select ${COLUMNS} from tasks where triggers->0->>'kind'='event' and triggers->0->>'plugin'=$1 and paused_reason is null order by id for update`, [plugin])).rows.map(taskRow);
}

export async function tasksForTopic(db: SqlRunner, topic: string) {
  const { rows } = await db.query("select id from tasks where action->>'topic'=$1", [topic]);
  return rows.map((r) => text(r, "id"));
}
