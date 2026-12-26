// The next version's migrations, applied while the hub before the update keeps serving (docs/architecture/database.md
// §4). A lock that cannot be had at once is given up and asked for again later, so the running hub never waits long.
import type { SqlDatabase } from "../../platform/db.js";
import type { Clock } from "../../shared/clock.js";
import { SCHEMA_ONLINE_BUSY_MS, SCHEMA_ONLINE_LOCK_TIMEOUT_MS, SCHEMA_ONLINE_RETRY_MS } from "../../shared/constants.js";
import { migrations, type SchemaFile } from "./migrations/load.js";
import { runningBackup } from "./repos/backups.js";
import { type EnsureSchemaResult, ensureSchema, pendingMigrations } from "./schema.js";

export interface OnlineMigrationOptions {
  readonly files: readonly SchemaFile[];
  readonly clock: Clock;
  readonly range?: { readonly min: number; readonly max: number };
  /** The highest migration the running hub can work with. */
  readonly readable: number;
  /** Backs up the database as it is now; `undefined` while another backup is running. */
  readonly backup: (fingerprint: string, hasDomain: boolean) => Promise<string | undefined>;
  readonly pause: (ms: number) => Promise<void>;
}

/** `undefined` when the running hub could not work with the result: these migrations have to wait until it has stopped. */
export async function migrateOnline(db: SqlDatabase, options: OnlineMigrationOptions): Promise<EnsureSchemaResult | undefined> {
  const { files, clock, range, readable } = options;
  if ((migrations(files).at(-1)?.version ?? 0) > readable) return undefined;
  const build = { files, clock, ...(range && { range }), trial: true };
  const next = await pendingMigrations(db, build);
  if (!next.ok) return next;
  if (next.count === 0) return ensureSchema(db, build);
  if (!next.backup) return applyWhenFree(db, build, options);
  let saved: string;
  try {
    saved = await backUp(options, next);
  } catch (error) {
    return { ok: false, refusal: { error: "schema_backup_failed", message: `pre-migration backup failed: ${error instanceof Error ? error.message : String(error)}` } };
  }
  return applyWhenFree(db, { ...build, backup: () => Promise.resolve(saved) }, options);
}

async function backUp({ backup, pause }: OnlineMigrationOptions, { fingerprint, hasDomain }: { readonly fingerprint: string; readonly hasDomain: boolean }): Promise<string> {
  for (;;) {
    const saved = await backup(fingerprint, hasDomain);
    if (saved !== undefined) return saved;
    await pause(SCHEMA_ONLINE_RETRY_MS);
  }
}

async function applyWhenFree(db: SqlDatabase, build: Parameters<typeof ensureSchema>[1], { clock, pause }: OnlineMigrationOptions): Promise<EnsureSchemaResult> {
  let busySince: number | undefined;
  for (;;) {
    // `pg_dump` holds every table until it ends. Its end is certain, so this wait has no limit of its own.
    if (await runningBackup(db)) busySince = undefined;
    else {
      const result = await ensureSchema(db, { ...build, lockMs: SCHEMA_ONLINE_LOCK_TIMEOUT_MS });
      if (result.ok || result.refusal.error !== "db_busy") return result;
      const now = clock.now().getTime();
      busySince ??= now;
      if (now - busySince >= SCHEMA_ONLINE_BUSY_MS) return result;
    }
    await pause(SCHEMA_ONLINE_RETRY_MS);
  }
}
