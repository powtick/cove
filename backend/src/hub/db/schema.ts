// One reserved session spans the catalog checks, pre-migration backup and all migrations. `online.ts` runs the same
// steps while the hub before the update keeps serving.
import { sha256Hex } from "../../platform/crypto.js";
import { isLockFailure, type SqlConnection, type SqlDatabase, type SqlRunner } from "../../platform/db.js";
import type { Clock } from "../../shared/clock.js";
import { SCHEMA_ADVISORY_LOCK_KEY, SCHEMA_LOCK_TIMEOUT_MS } from "../../shared/constants.js";
import { changesData } from "./migrations/changes.js";
import { applyConcurrentIndex } from "./migrations/concurrent.js";
import { BASELINE, migrations, SCHEMA_RANGE, type SchemaFile } from "./migrations/load.js";
import { hasDomainSettings } from "./repos/settings.js";

export interface SchemaRefusal {
  readonly error: "schema_failed" | "schema_backup_failed" | "db_busy" | "migration_tampered" | "schema_too_new";
  readonly message: string;
}

interface Applied {
  readonly version: number;
  readonly checksum: string;
}

export interface SchemaReport {
  readonly version: number;
  readonly applied: readonly number[];
  readonly transition?: "adopted" | "rebuilt";
  readonly backup?: string;
}

export type EnsureSchemaResult = { readonly ok: true; readonly report: SchemaReport } | { readonly ok: false; readonly refusal: SchemaRefusal };

interface EnsureSchemaOptions {
  readonly files: readonly SchemaFile[];
  readonly clock: Clock;
  readonly range?: { readonly min: number; readonly max: number };
  readonly trial?: boolean;
  /** How long to wait for a table lock. */
  readonly lockMs?: number;
  /** Called only when a pending migration changes stored data. */
  readonly backup?: (fingerprint: string, hasDomain: boolean) => Promise<string>;
}

const LEDGER_DDL = `create table schema_migrations (
  version integer primary key check (version > 0),
  checksum text not null,
  applied_at timestamptz not null
)`;

async function record(db: SqlRunner, file: Applied, clock: Clock) {
  await db.query("insert into schema_migrations (version, checksum, applied_at) values ($1, $2, $3)", [file.version, file.checksum, clock.now().toISOString()]);
}

async function ledger(db: SqlRunner) {
  return (await db.query<{ version: number; checksum: string }>("select version, checksum from schema_migrations order by version")).rows;
}

// Backups describe what was actually in the database, including any later, compatible migration.
function fingerprint(rows: readonly Applied[]) {
  return sha256Hex(rows.map((row) => `${row.version}:${row.checksum}\n`).join(""));
}

export async function recordedFingerprint(db: SqlRunner): Promise<string> {
  return fingerprint(await ledger(db));
}

export async function ensureSchema(db: SqlDatabase, options: EnsureSchemaOptions): Promise<EnsureSchemaResult> {
  try {
    return await db.connection(async (connection) => {
      // Zero clears the pool's normal statement deadline. Only lock waits are bounded.
      await connection.setTimeouts({ statementMs: 0, lockMs: options.lockMs ?? SCHEMA_LOCK_TIMEOUT_MS });
      const lock = await connection.query<{ held: boolean }>("select pg_try_advisory_lock($1) as held", [SCHEMA_ADVISORY_LOCK_KEY]);
      if (!lock.rows[0]?.held) return refusal("db_busy", "another hub is migrating this database");
      try {
        return await apply(connection, options);
      } finally {
        await connection.query("select pg_advisory_unlock($1)", [SCHEMA_ADVISORY_LOCK_KEY]);
      }
    });
  } catch (error) {
    if (isLockFailure(error)) return refusal("db_busy", "the schema lock could not be acquired");
    return refusal("schema_failed", `migration failed: ${messageOf(error)}`);
  }
}

async function inspect(db: SqlRunner) {
  const result = await db.query<{ migrated: boolean; legacy: boolean; occupied: boolean }>(
    `select to_regclass('public.schema_migrations') is not null as migrated,
            to_regclass('public.schema_state') is not null as legacy,
            exists (select 1 from pg_tables where schemaname = 'public') as occupied`,
  );
  const state = result.rows[0];
  if (!state) throw new Error("cannot read the schema catalog");
  if (state.migrated) return { kind: "ledger" as const, rows: await ledger(db) };
  if (state.legacy) {
    const old = await db.query<{ fingerprint: string }>("select fingerprint from schema_state");
    const recorded = old.rows[0]?.fingerprint;
    if (!recorded || old.rows.length !== 1) throw new Error("invalid schema_state");
    return { kind: "legacy" as const, recorded };
  }
  if (state.occupied) throw new Error("unrecognized database, missing migration ledger");
  return { kind: "empty" as const };
}

type SchemaState = Awaited<ReturnType<typeof inspect>>;

// Decide whether the entire upgrade is safe before the first backup or schema write.
function plan(state: SchemaState, options: EnsureSchemaOptions) {
  const files = migrations(options.files);
  const range = options.range ?? SCHEMA_RANGE;
  const transition: SchemaReport["transition"] = state.kind === "legacy" ? (state.recorded === BASELINE.fingerprint ? "adopted" : "rebuilt") : undefined;
  // The fallback executable still relies on schema_state, even when its fingerprint matches.
  if (transition && options.trial) return refusal("schema_failed", "the baseline transition requires a normal hub start");
  const baseline = files.filter((file) => file.version <= BASELINE.version);
  const rows = state.kind === "ledger" ? state.rows : transition === "adopted" ? baseline : [];
  const current = rows.at(-1)?.version ?? 0;
  const version = Math.max(current, files.at(-1)?.version ?? 0);
  if (version < range.min || version > range.max) return refusal("schema_too_new", `schema outside supported range ${range.min}..${range.max}, upgrade the hub`);
  const checksums = new Map(rows.map((row) => [row.version, row.checksum]));
  for (const file of files) {
    if (file.version <= current && checksums.get(file.version) !== file.checksum) return refusal("migration_tampered", `migration ${file.version} is missing or has a different checksum`);
  }
  const pending = files.filter((file) => file.version > current);
  const recorded = state.kind === "legacy" ? state.recorded : fingerprint(rows);
  return { ok: true as const, transition, baseline, pending, version, recorded };
}

/** Whether these migrations need a backup before them. Taking over a database from before the baseline always does. */
function needsBackup({ transition, pending }: Pick<Extract<ReturnType<typeof plan>, { ok: true }>, "transition" | "pending">): boolean {
  return pending.length > 0 && (transition !== undefined || pending.some((file) => changesData(file.sql)));
}

/** What `ensureSchema` would do, without a lock and without doing it. */
export async function pendingMigrations(db: SqlDatabase, options: Pick<EnsureSchemaOptions, "files" | "clock" | "range" | "trial">) {
  return db.connection(async (connection) => {
    const next = plan(await inspect(connection), options);
    return next.ok ? { ok: true as const, count: next.pending.length, backup: needsBackup(next), fingerprint: next.recorded, hasDomain: await hasDomainSettings(connection) } : next;
  });
}

async function apply(connection: SqlConnection, options: EnsureSchemaOptions): Promise<EnsureSchemaResult> {
  const state = await inspect(connection);
  const next = plan(state, options);
  if (!next.ok) return next;
  const { transition, baseline, pending, version, recorded } = next;
  let backup: string | undefined;
  if (state.kind !== "empty" && needsBackup(next)) {
    if (!options.backup) return refusal("schema_backup_failed", "no migration backup configured");
    try {
      backup = await options.backup(recorded, await hasDomainSettings(connection));
    } catch (error) {
      return refusal("schema_backup_failed", `pre-migration backup failed: ${messageOf(error)}`);
    }
  }

  if (state.kind !== "ledger") {
    await connection.transaction(async (tx) => {
      if (transition === "rebuilt") await tx.script("drop schema public cascade; create schema public");
      await tx.script(LEDGER_DDL);
      if (transition === "adopted") {
        for (const file of baseline) await record(tx, file, options.clock);
        await tx.script("drop table schema_state");
      }
    });
  }

  for (const file of pending) await migrate(connection, file, options.clock);
  return { ok: true, report: { version, applied: pending.map((file) => file.version), ...(transition && { transition }), ...(backup && { backup }) } };
}

async function migrate(connection: SqlConnection, file: Applied & { sql: string }, clock: Clock) {
  if (/^\s*--\s*no-transaction\s*$/m.test(file.sql)) {
    await applyConcurrentIndex(connection, file.sql);
    await record(connection, file, clock);
    return;
  }
  await connection.transaction(async (tx) => {
    await tx.script(file.sql);
    await record(tx, file, clock);
  });
}

function refusal(error: SchemaRefusal["error"], message: string) {
  return { ok: false as const, refusal: { error, message } };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
