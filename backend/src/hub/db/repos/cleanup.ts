// The deletes behind the cleanup jobs (docs/architecture/tables.md `requests`, `one_time_tokens`, `audit_log`): each
// removes at most `limit` rows in one statement, so a run never holds locks for long; the job runs again while a
// batch comes back full.
import type { SqlDatabase, SqlRunner } from "../../../platform/db.js";

/** Request ids remembered past `expires_at`. */
export async function deleteExpiredRequestsBatch(db: SqlRunner, now: Date, limit: number): Promise<number> {
  const deleted = await db.query(
    `delete from requests where (scope, request_id) in
       (select scope, request_id from requests where expires_at <= $1 limit $2)`,
    [now.toISOString(), limit],
  );
  return deleted.count;
}

/** One-time tokens past `expires_at`, used or not: a token that is gone answers as expired. */
export async function deleteExpiredTokens(db: SqlRunner, now: Date, limit: number): Promise<number> {
  const deleted = await db.query("delete from one_time_tokens where id in (select id from one_time_tokens where expires_at <= $1 limit $2)", [now.toISOString(), limit]);
  return deleted.count;
}

/** Audit entries older than `before`. */
export async function deleteOldAudit(db: SqlRunner, before: Date, limit: number): Promise<number> {
  const deleted = await db.query("delete from audit_log where id in (select id from audit_log where at < $1 limit $2)", [before.toISOString(), limit]);
  return deleted.count;
}

/**
 * Empties ABP's terminal log. Nodes store none (`terminal_log: false`), so what is there comes from older versions of them, which go on sending it until they are updated.
 * Not a migration: nothing reads these rows, so an update need not back the database up for them. `truncate` gives the
 * space back at once, which deleting rows does not.
 */
export async function clearTerminalLog(db: SqlDatabase, lockMs: number): Promise<void> {
  const { rows } = await db.query<{ readonly stored: boolean }>("select exists (select from abp_term) as stored");
  if (!rows[0]?.stored) return;
  await db.transaction(async (tx) => {
    await tx.query("select set_config('lock_timeout', $1, true)", [`${lockMs}ms`]);
    await tx.query("truncate abp_term");
  });
}
