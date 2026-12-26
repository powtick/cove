// `backups` (docs/architecture/tables.md): one row per backup; at most one `running` (a partial unique index).
import { SQL_STATE, type SqlRow, type SqlRunner, sqlStateOf } from "../../../platform/db.js";
import type { BackupRecord } from "../../domain/view.js";
import { first, intOrNull, iso, isoOrNull, text, textOrNull } from "./row.js";

export interface BackupRow extends BackupRecord {
  readonly id: string;
  readonly trigger: "auto" | "manual" | "pre_upgrade";
  readonly path: string;
}

const COLUMNS = "id, trigger, state, path, size_bytes, error_name, started_at, finished_at";

function stateOf(value: string): BackupRow["state"] {
  return value === "running" || value === "failed" ? value : "ok";
}

function triggerOf(value: string): BackupRow["trigger"] {
  return value === "manual" || value === "pre_upgrade" ? value : "auto";
}

function backup(row: SqlRow): BackupRow {
  return {
    id: text(row, "id"),
    trigger: triggerOf(text(row, "trigger")),
    state: stateOf(text(row, "state")),
    path: text(row, "path"),
    size_bytes: intOrNull(row, "size_bytes"),
    error_name: textOrNull(row, "error_name"),
    started_at: iso(row, "started_at"),
    finished_at: isoOrNull(row, "finished_at"),
  };
}

export interface NewBackup {
  readonly id: string;
  readonly trigger: BackupRow["trigger"];
  readonly path: string;
}

/** Starts a backup row; `false` when one is already running. */
export async function startBackup(db: SqlRunner, b: NewBackup, now: Date): Promise<boolean> {
  const at = now.toISOString();
  try {
    await db.query("insert into backups (id, trigger, state, path, started_at, created_at, updated_at) values ($1, $2, 'running', $3, $4, $4, $4)", [b.id, b.trigger, b.path, at]);
    return true;
  } catch (error) {
    if (sqlStateOf(error) === SQL_STATE.uniqueViolation) return false;
    throw error;
  }
}

export type BackupOutcome = { readonly ok: true; readonly size_bytes: number } | { readonly ok: false; readonly error_name: string };

export async function finishBackup(db: SqlRunner, id: string, outcome: BackupOutcome, now: Date): Promise<void> {
  const at = now.toISOString();
  await db.query("update backups set state = $2, size_bytes = $3, error_name = $4, finished_at = $5, updated_at = $5 where id = $1 and state = 'running'", [
    id,
    outcome.ok ? "ok" : "failed",
    outcome.ok ? outcome.size_bytes : null,
    outcome.ok ? null : outcome.error_name,
    at,
  ]);
}

/** A backup left `running` by a hub that stopped mid-way is failed at start-up. */
export async function failInterrupted(db: SqlRunner, errorName: string, now: Date): Promise<number> {
  const at = now.toISOString();
  return (await db.query("update backups set state = 'failed', error_name = $1, finished_at = $2, updated_at = $2 where state = 'running'", [errorName, at])).count;
}

export async function runningBackup(db: SqlRunner): Promise<BackupRow | undefined> {
  const row = first((await db.query(`select ${COLUMNS} from backups where state = 'running'`)).rows);
  return row === undefined ? undefined : backup(row);
}

export async function latestFinished(db: SqlRunner): Promise<BackupRow | undefined> {
  const row = first((await db.query(`select ${COLUMNS} from backups where state <> 'running' order by started_at desc, id desc limit 1`)).rows);
  return row === undefined ? undefined : backup(row);
}

/** The newest backup that finished well: the next one hard-links the attachments it already holds. */
export async function latestGood(db: SqlRunner): Promise<BackupRow | undefined> {
  const row = first((await db.query(`select ${COLUMNS} from backups where state = 'ok' order by started_at desc, id desc limit 1`)).rows);
  return row === undefined ? undefined : backup(row);
}

/** Every backup, newest first, for retention (a few dozen rows at most). */
export async function allBackups(db: SqlRunner): Promise<BackupRow[]> {
  return (await db.query(`select ${COLUMNS} from backups order by started_at desc, id desc`)).rows.map(backup);
}

/** Ends a migration backup, which leaves no row: it is not among the backups that retention looks after. */
export async function dropRunning(db: SqlRunner, id: string): Promise<void> {
  await db.query("delete from backups where id = $1 and state = 'running'", [id]);
}

export async function deleteBackup(db: SqlRunner, id: string): Promise<void> {
  await db.query("delete from backups where id = $1 and state <> 'running'", [id]);
}
