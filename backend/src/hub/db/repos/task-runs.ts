// `task_runs` (docs/architecture/tables.md §3.4): one row per run, from the queue to its result. Whoever adds, starts
// or ends a run holds the lock of its task, so the number running is never over `max_running`.
import * as z from "zod";
import type { SqlRow, SqlRunner } from "../../../platform/db.js";
import { TASK_RECENT_RUNS } from "../../../shared/constants.js";
import { first, IDS, idList, int, intOrNull, iso, isoOrNull, json, text, textOrNull } from "./row.js";

export type RunState = "queued" | "running" | "ok" | "failed" | "stopped" | "skipped";
export type RunTrigger = "schedule" | "manual" | "event";
export const EventRunSchema = z.object({ ids: z.array(z.string()), account: z.string().optional(), plugin: z.string(), key: z.string().optional(), source: z.string().optional(), title: z.string() });
export type EventRun = z.infer<typeof EventRunSchema>;

export interface RunRow {
  readonly event?: EventRun;
  readonly id: string;
  readonly task_id: string;
  readonly planned_at: string;
  readonly trigger: RunTrigger;
  readonly state: RunState;
  readonly reason: string | null;
  readonly session_id: string | null;
  /** The turn whose end is this run's, once known. */
  readonly turn_id: string | null;
  readonly summary: string | null;
  readonly exit_code: number | null;
  readonly started_at: string | null;
  readonly finished_at: string | null;
  readonly created_at: string;
}

/** How a run ended. */
export interface RunResult {
  readonly state: "ok" | "failed" | "stopped" | "skipped";
  readonly reason?: string | undefined;
  readonly summary?: string | undefined;
  readonly exit_code?: number | undefined;
  /** Its session is still to be closed. */
  readonly closes?: boolean | undefined;
}

const COLUMNS = "id, task_id, planned_at, trigger, event_data,state, reason, session_id, turn_id, summary, exit_code, started_at, finished_at, created_at";
const STATES: readonly RunState[] = ["queued", "running", "ok", "failed", "stopped", "skipped"];

function runRow(row: SqlRow): RunRow {
  const state = STATES.find((name) => name === row.state);
  if (state === undefined) throw new Error("unknown run state");
  return {
    id: text(row, "id"),
    ...(row.event_data != null && { event: EventRunSchema.parse(json(row, "event_data")) }),
    task_id: text(row, "task_id"),
    planned_at: iso(row, "planned_at"),
    trigger: row.trigger === "event" ? "event" : row.trigger === "manual" ? "manual" : "schedule",
    state,
    reason: textOrNull(row, "reason"),
    session_id: textOrNull(row, "session_id"),
    turn_id: textOrNull(row, "turn_id"),
    summary: textOrNull(row, "summary"),
    exit_code: intOrNull(row, "exit_code"),
    started_at: isoOrNull(row, "started_at"),
    finished_at: isoOrNull(row, "finished_at"),
    created_at: iso(row, "created_at"),
  };
}

async function one(db: SqlRunner, sql: string, params: readonly (string | number | boolean | null)[]): Promise<RunRow | undefined> {
  const row = first((await db.query(sql, [...params])).rows);
  return row && runRow(row);
}

export function getRun(db: SqlRunner, id: string): Promise<RunRow | undefined> {
  return one(db, `select ${COLUMNS} from task_runs where id = $1`, [id]);
}

export async function runsById(db: SqlRunner, ids: readonly string[]): Promise<RunRow[]> {
  return (await db.query(`select ${COLUMNS} from task_runs where id in ${IDS} order by created_at, id`, [idList(ids)])).rows.map(runRow);
}

/** `undefined` when this due time already has its run. */
export function insertRun(
  tx: SqlRunner,
  run: {
    readonly id: string;
    readonly task: string;
    readonly planned_at: string;
    readonly trigger: RunTrigger;
    readonly event?: EventRun | undefined;
    readonly state: "queued" | "running" | "skipped";
    readonly reason?: string | undefined;
    readonly session?: string | undefined;
  },
  now: Date,
): Promise<RunRow | undefined> {
  const at = now.toISOString();
  return one(
    tx,
    `insert into task_runs (id, task_id, planned_at, trigger, state, reason, session_id, started_at, finished_at, created_at, updated_at,event_data)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10,$11::text::jsonb)
     on conflict (task_id, planned_at) where trigger = 'schedule' do nothing returning ${COLUMNS}`,
    [
      run.id,
      run.task,
      run.planned_at,
      run.trigger,
      run.state,
      run.reason ?? null,
      run.session ?? null,
      run.state === "running" ? at : null,
      run.state === "skipped" ? at : null,
      at,
      run.event ? JSON.stringify(run.event) : null,
    ],
  );
}

export interface OpenRuns {
  readonly running: number;
  /** Oldest first. */
  readonly queued: readonly { readonly id: string; readonly trigger: RunTrigger }[];
}

export async function openRuns(tx: SqlRunner, task: string): Promise<OpenRuns> {
  const { rows } = await tx.query("select id, trigger, state from task_runs where task_id = $1 and state in ('queued', 'running') order by created_at, id", [task]);
  return {
    running: rows.filter((row) => row.state === "running").length,
    queued: rows.filter((row) => row.state === "queued").map((row) => ({ id: text(row, "id"), trigger: row.trigger === "event" ? "event" : row.trigger === "manual" ? "manual" : "schedule" })),
  };
}

export function startRun(tx: SqlRunner, id: string, session: string | undefined, now: Date): Promise<RunRow | undefined> {
  return one(
    tx,
    `update task_runs set state = 'running', started_at = $2, session_id = case when event_data is null then $3 end, updated_at = $2 where id = $1 and state = 'queued' returning ${COLUMNS}`,
    [id, now.toISOString(), session ?? null],
  );
}

/** Ends a run that is still in state `from`; `undefined` when something else ended it first. */
export function endRun(tx: SqlRunner, id: string, from: "queued" | "running", result: RunResult, now: Date): Promise<RunRow | undefined> {
  return one(
    tx,
    `update task_runs set state = $3,event_input=null, reason = $4, summary = $5, exit_code = $6, finished_at = $7, updated_at = $7, closes = $8 where id = $1 and state = $2 returning ${COLUMNS}`,
    [id, from, result.state, result.reason ?? null, result.summary ?? null, result.exit_code ?? null, now.toISOString(), result.closes === true],
  );
}

/** Runs that ended by then and whose session is still to be closed. */
export async function closingRuns(db: SqlRunner, by: Date): Promise<RunRow[]> {
  return (await db.query(`select ${COLUMNS} from task_runs where closes and finished_at <= $1 order by finished_at, id`, [by.toISOString()])).rows.map(runRow);
}

export async function closed(db: SqlRunner, id: string): Promise<void> {
  await db.query("update task_runs set closes = false where id = $1", [id]);
}

/** The session this run opens is the one its task goes on in. Its caller has locked the task. */
export async function opensFor(tx: SqlRunner, id: string): Promise<void> {
  await tx.query("update task_runs set opens = true where id = $1", [id]);
}

/** Whether a due time was already recorded as left out since the latest of the runs going on started. */
export async function leftOutSince(tx: SqlRunner, task: string, reason: string): Promise<boolean> {
  const { rows } = await tx.query(
    `select 1 from task_runs where task_id = $1 and state = 'skipped' and reason = $2
       and created_at > (select max(started_at) from task_runs where task_id = $1 and state = 'running') limit 1`,
    [task, reason],
  );
  return rows.length > 0;
}

export function attachSession(db: SqlRunner, id: string, session: string, now: Date): Promise<RunRow | undefined> {
  return one(db, `update task_runs set session_id = $2, event_input=null,updated_at = $3 where id = $1 and state = 'running' returning ${COLUMNS}`, [id, session, now.toISOString()]);
}

/** The run's session, if the launch made one although its answer never came. */
export async function sessionMadeFor(db: SqlRunner, run: string): Promise<string | undefined> {
  const row = first((await db.query("select id from sessions where request_id = $1", [run])).rows);
  return row && text(row, "id");
}

/** The session its task goes on in, once the run's message has arrived there although the answer never came. */
export async function sessionWrittenTo(db: SqlRunner, run: Pick<RunRow, "id" | "task_id">): Promise<string | undefined> {
  const { rows } = await db.query(
    "select session_id from tasks t where id = $1 and same_session and exists (select 1 from abp_events e where e.session = t.session_id and strpos(e.envelope, $2) > 0)",
    [run.task_id, run.id],
  );
  const row = first(rows);
  return row && text(row, "session_id");
}

export async function noteTurn(db: SqlRunner, id: string, turn: string): Promise<void> {
  await db.query("update task_runs set turn_id = $2 where id = $1", [id, turn]);
}

/** The agent's last message can be recorded after its turn ended. */
export function setSummary(db: SqlRunner, id: string, summary: string, now: Date): Promise<RunRow | undefined> {
  return one(db, `update task_runs set summary = $2, updated_at = $3 where id = $1 and state = 'ok' and summary is distinct from $2 returning ${COLUMNS}`, [id, summary, now.toISOString()]);
}

export async function runningRuns(db: SqlRunner): Promise<RunRow[]> {
  return (await db.query(`select ${COLUMNS} from task_runs where state = 'running' order by created_at, id`)).rows.map(runRow);
}

export async function tasksWithQueue(db: SqlRunner): Promise<string[]> {
  return (await db.query("select distinct task_id from task_runs where state = 'queued' order by task_id")).rows.map((row) => text(row, "task_id"));
}

/** Newest first, from the `(created_at, id)` the previous page ended at. */
export async function pageRuns(db: SqlRunner, task: string, after: { readonly at: string; readonly id: string } | undefined, limit: number): Promise<RunRow[]> {
  const { rows } = await db.query(
    `select ${COLUMNS} from task_runs where task_id = $1 and ($2::timestamptz is null or (created_at, id) < ($2::timestamptz, $3)) order by created_at desc, id desc limit $4`,
    [task, after?.at ?? null, after?.id ?? null, limit],
  );
  return rows.map(runRow);
}

/** What a task shows of its runs. */
export interface TaskRuns {
  /** Newest first, without the queued ones. */
  readonly recent: RunRow[];
  /** The latest one that started. */
  last: RunRow | undefined;
  queued: number;
  /** When a run failed most recently, unless one that ended after it succeeded. */
  failed_at: string | null;
}

export async function runsOf(db: SqlRunner, tasks: readonly string[]): Promise<Map<string, TaskRuns>> {
  const out = new Map<string, TaskRuns>(tasks.map((id) => [id, { recent: [], last: undefined, queued: 0, failed_at: null }]));
  const picked = (where: string, limit: number) =>
    db.query(
      `select ${COLUMNS.split(", ")
        .map((c) => `r.${c}`)
        .join(", ")} from tasks t cross join lateral
         (select ${COLUMNS} from task_runs where task_id = t.id and ${where} order by created_at desc, id desc limit ${limit}) r
       where t.id in ${IDS} order by r.created_at desc, r.id desc`,
      [idList(tasks)],
    );
  for (const row of (await picked("state <> 'queued'", TASK_RECENT_RUNS)).rows) out.get(text(row, "task_id"))?.recent.push(runRow(row));
  for (const row of (await picked("state not in ('queued', 'skipped')", 1)).rows) {
    const of = out.get(text(row, "task_id"));
    if (of) of.last = runRow(row);
  }
  const { rows } = await db.query(
    `select task_id, count(*) filter (where state = 'queued') as queued, max(finished_at) filter (where state = 'failed') as failed_at, max(finished_at) filter (where state = 'ok') as ok_at from task_runs where task_id in ${IDS} group by task_id`,
    [idList(tasks)],
  );
  for (const row of rows) {
    const of = out.get(text(row, "task_id"));
    if (!of) continue;
    of.queued = int(row, "queued");
    const [failed, ok] = [isoOrNull(row, "failed_at"), isoOrNull(row, "ok_at")];
    of.failed_at = failed !== null && ok !== null && ok >= failed ? null : failed;
  }
  return out;
}

/** Deletes finished runs older than the newest `keep` of their task. */
export async function deleteOldRuns(db: SqlRunner, keep: number, limit: number): Promise<number> {
  const deleted = await db.query(
    `delete from task_runs where id in (
       select id from (select id, state, row_number() over (partition by task_id order by created_at desc, id desc) as nth from task_runs) r
       where nth > $1 and state not in ('queued', 'running') limit $2)`,
    [keep, limit],
  );
  return deleted.count;
}
