// The next version's migrations, applied while the hub before the update keeps serving (docs/architecture/database.md
// §4). A lock that cannot be had at once is given up and asked for again later, so the running hub never waits long.
import type { SqlDatabase } from "../../platform/db.js";
import type { Clock } from "../../shared/clock.js";
import { SCHEMA_ONLINE_BUSY_MS, SCHEMA_ONLINE_LOCK_TIMEOUT_MS, SCHEMA_ONLINE_RETRY_MS } from "../../shared/constants.js";
import { migrations, type SchemaFile } from "./migrations/load.js";
import { runningBackup } from "./repos/backups.js";
import { type EnsureSchemaResult, ensureSchema } from "./schema.js";

export interface OnlineMigrationOptions {
  readonly files: readonly SchemaFile[];
  readonly clock: Clock;
  readonly range?: { readonly min: number; readonly max: number };
  /** The highest migration the running hub can work with. */
  readonly readable: number;
  readonly backup: (fingerprint: string, hasDomain: boolean) => Promise<string>;
  readonly pause: (ms: number) => Promise<void>;
}

/** `undefined` when the running hub could not work with the result: these migrations have to wait until it has stopped. */
export async function migrateOnline(db: SqlDatabase, options: OnlineMigrationOptions): Promise<EnsureSchemaResult | undefined> {
  const { files, clock, range, readable, pause } = options;
  if ((migrations(files).at(-1)?.version ?? 0) > readable) return undefined;
  // One backup covers every attempt.
  let taken: Promise<string> | undefined;
  const backup = (fingerprint: string, hasDomain: boolean) => (taken ??= options.backup(fingerprint, hasDomain));
  let busySince: number | undefined;
  for (;;) {
    // `pg_dump` holds every table until it ends. Its end is certain, so this wait has no limit of its own.
    if (await runningBackup(db)) busySince = undefined;
    else {
      const result = await ensureSchema(db, { files, clock, ...(range && { range }), trial: true, lockMs: SCHEMA_ONLINE_LOCK_TIMEOUT_MS, backup });
      if (result.ok || result.refusal.error !== "db_busy") return result;
      const now = clock.now().getTime();
      busySince ??= now;
      if (now - busySince >= SCHEMA_ONLINE_BUSY_MS) return result;
    }
    await pause(SCHEMA_ONLINE_RETRY_MS);
  }
}
