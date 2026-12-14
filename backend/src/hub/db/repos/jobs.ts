// `jobs` repository (docs/architecture/tables.md §3.1): recurring maintenance and update tracking. A runner only
// selects its registered kinds, leaving the rest to their owners.
import { isJsonObject, type JsonObject } from "@agent-bridge/protocol";

import type { SqlRow, SqlRunner } from "../../../platform/db.js";
import type { JobKind } from "../../jobs/kinds.js";
import { first, int, iso, isoOrNull, json, text, textOrNull } from "./row.js";

export interface JobRow {
  readonly id: string;
  readonly kind: string;
  readonly dedupe_key: string;
  readonly params: JsonObject;
  readonly run_at: string;
  readonly deadline_at: string | null;
  readonly attempts: number;
  readonly last_error: string | null;
  readonly state: "pending" | "failed";
  readonly created_at: string;
  readonly updated_at: string;
}

export interface NewJob {
  readonly id: string;
  readonly kind: JobKind;
  readonly dedupe_key: string;
  readonly params: JsonObject;
  readonly run_at: Date;
  readonly deadline_at?: Date | null | undefined;
}

const COLUMNS = "id, kind, dedupe_key, params, run_at, deadline_at, attempts, last_error, state, created_at, updated_at";
const KINDS = "(select jsonb_array_elements_text($1::text::jsonb))";

function jobRow(row: SqlRow): JobRow {
  const rawParams = json(row, "params");
  return {
    id: text(row, "id"),
    kind: text(row, "kind"),
    dedupe_key: text(row, "dedupe_key"),
    params: isJsonObject(rawParams) ? rawParams : {},
    run_at: iso(row, "run_at"),
    deadline_at: isoOrNull(row, "deadline_at"),
    attempts: int(row, "attempts"),
    last_error: textOrNull(row, "last_error"),
    state: text(row, "state") === "failed" ? "failed" : "pending",
    created_at: iso(row, "created_at"),
    updated_at: iso(row, "updated_at"),
  };
}

/** Looks up one job by `(kind, dedupe_key)`. */
export async function getJobByKey(db: SqlRunner, kind: JobKind, dedupeKey: string): Promise<JobRow | undefined> {
  const row = first((await db.query(`select ${COLUMNS} from jobs where kind = $1 and dedupe_key = $2`, [kind, dedupeKey])).rows);
  return row === undefined ? undefined : jobRow(row);
}

/** Inserts a pending job; returns `{ inserted: false }` when `(kind, dedupe_key)` already exists. */
export async function insertJob(tx: SqlRunner, job: NewJob, now: Date): Promise<{ readonly inserted: true; readonly row: JobRow } | { readonly inserted: false }> {
  const at = now.toISOString();
  const row = first(
    (
      await tx.query(
        `insert into jobs (id, kind, dedupe_key, params, run_at, deadline_at, state, created_at, updated_at)
         values ($1, $2, $3, $4::text::jsonb, $5, $6, 'pending', $7, $7)
         on conflict (kind, dedupe_key) do nothing
         returning ${COLUMNS}`,
        [job.id, job.kind, job.dedupe_key, JSON.stringify(job.params), job.run_at.toISOString(), job.deadline_at?.toISOString() ?? null, at],
      )
    ).rows,
  );
  return row === undefined ? { inserted: false } : { inserted: true, row: jobRow(row) };
}

/** Deletes a job by primary key; returns whether a row was removed. */
export async function deleteJob(tx: SqlRunner, id: string): Promise<boolean> {
  const result = await tx.query("delete from jobs where id = $1", [id]);
  return result.count === 1;
}

/** Deletes a job by `(kind, dedupe_key)`; returns the deleted row if one existed. */
export async function deleteJobByKey(tx: SqlRunner, kind: JobKind, dedupeKey: string): Promise<JobRow | undefined> {
  const row = first((await tx.query(`delete from jobs where kind = $1 and dedupe_key = $2 returning ${COLUMNS}`, [kind, dedupeKey])).rows);
  return row === undefined ? undefined : jobRow(row);
}

/** Pending rows of these kinds due by `now`, earliest first. */
export async function dueJobs(db: SqlRunner, kinds: readonly JobKind[], now: Date, limit: number): Promise<JobRow[]> {
  const { rows } = await db.query(`select ${COLUMNS} from jobs where state = 'pending' and run_at <= $2 and kind in ${KINDS} order by run_at, id limit $3`, [
    JSON.stringify(kinds),
    now.toISOString(),
    limit,
  ]);
  return rows.map(jobRow);
}

/** When the earliest pending row of these kinds is due. */
export async function nextJobAt(db: SqlRunner, kinds: readonly JobKind[]): Promise<Date | undefined> {
  const row = first((await db.query(`select min(run_at) as at from jobs where state = 'pending' and kind in ${KINDS}`, [JSON.stringify(kinds)])).rows);
  const at = row === undefined ? null : isoOrNull(row, "at");
  return at === null ? undefined : new Date(at);
}

/** A successful recurring run gets a clean slate. */
export async function rescheduleJob(db: SqlRunner, id: string, at: Date, now: Date, previouslyDue?: string): Promise<void> {
  await db.query("update jobs set run_at = $2, attempts = 0, last_error = null, updated_at = $3 where id = $1 and ($4::timestamptz is null or run_at=$4)", [
    id,
    at.toISOString(),
    now.toISOString(),
    previouslyDue ?? null,
  ]);
}

export async function retryJob(db: SqlRunner, id: string, r: { readonly at: Date; readonly attempts: number; readonly error: string }, now: Date): Promise<void> {
  await db.query("update jobs set run_at = $2, attempts = $3, last_error = $4, updated_at = $5 where id = $1", [id, r.at.toISOString(), r.attempts, r.error, now.toISOString()]);
}

/** Keeps a job that gave up, with its error, for diagnostics. */
export async function failJob(db: SqlRunner, id: string, r: { readonly attempts: number; readonly error: string }, now: Date): Promise<void> {
  await db.query("update jobs set state = 'failed', attempts = $2, last_error = $3, updated_at = $4 where id = $1", [id, r.attempts, r.error, now.toISOString()]);
}

export async function deleteFailedJobs(db: SqlRunner, kinds: readonly JobKind[], before: Date): Promise<number> {
  return (await db.query(`delete from jobs where state = 'failed' and kind in ${KINDS} and updated_at < $2`, [JSON.stringify(kinds), before.toISOString()])).count;
}
