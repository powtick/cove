// What each M1 job does (docs/architecture/storage.md, tables.md `jobs`), and the rows that have to exist for them.
// All are recurring: one row per kind that moves to its next run after each one. A cleanup whose batch came back
// full runs again right away; one that found nothing more runs again after `CLEANUP_INTERVAL_MS`.
import type { SqlDatabase } from "../../platform/db.js";
import type { Clock } from "../../shared/clock.js";
import { AUDIT_KEEP_DAYS, CLEANUP_BATCH, CLEANUP_INTERVAL_MS, TERMINAL_LOG_LOCK_TIMEOUT_MS } from "../../shared/constants.js";
import { nextDailyBackup } from "../backup/schedule.js";
import { runningBackup } from "../db/repos/backups.js";
import { clearTerminalLog, deleteExpiredRequestsBatch, deleteExpiredTokens, deleteOldAudit } from "../db/repos/cleanup.js";
import { insertJob } from "../db/repos/jobs.js";
import { readSettings } from "../db/repos/settings.js";
import type { Cleaned } from "../files/uploads.js";
import { CLEANUP_KINDS, JOB_KINDS, SINGLE_KEY } from "./kinds.js";
import type { JobHandlers, JobOutcome } from "./runner.js";

const DAY_MS = 86_400_000;

export interface JobHandlerDeps {
  readonly db: SqlDatabase;
  readonly clock: Clock;
  readonly backups: {
    /** Backs up when the domain says so; returns when to run next. */
    daily(): Promise<Date>;
    pruneMigrations(): Promise<void>;
  };
  readonly uploads: { cleanup(): Promise<Cleaned> };
}

export function jobHandlers(deps: JobHandlerDeps): JobHandlers {
  const { db, clock } = deps;
  const again = (at: Date): JobOutcome => ({ kind: "again", at });
  /** Right away while the last batch was full, else after the interval. */
  const after = (removed: number): JobOutcome => {
    const now = clock.now().getTime();
    return again(new Date(removed >= CLEANUP_BATCH ? now : now + CLEANUP_INTERVAL_MS));
  };
  return {
    backup_daily: async () => again(await deps.backups.daily()),
    // A backup lists the attachments it copies: none of them may go while it runs (storage.md “Recovery”).
    cleanup_uploads: async () => {
      if ((await runningBackup(db)) !== undefined) return after(0);
      const cleaned = await deps.uploads.cleanup();
      return after(Math.max(cleaned.uploads, cleaned.files));
    },
    cleanup_requests: async () => after(await deleteExpiredRequestsBatch(db, clock.now(), CLEANUP_BATCH)),
    cleanup_tokens: async () => after(await deleteExpiredTokens(db, clock.now(), CLEANUP_BATCH)),
    cleanup_audit: async () => after(await deleteOldAudit(db, new Date(clock.now().getTime() - AUDIT_KEEP_DAYS * DAY_MS), CLEANUP_BATCH)),
    // A database dump holds every table until it ends.
    cleanup_terminal_log: async () => {
      if ((await runningBackup(db)) === undefined) await clearTerminalLog(db, TERMINAL_LOG_LOCK_TIMEOUT_MS);
      return after(0);
    },
    cleanup_migration_backups: async () => {
      await deps.backups.pruneMigrations();
      return after(0);
    },
  };
}

export interface RecurringDeps {
  readonly backupEnabled?: boolean;
  readonly pushEnabled?: boolean;
  readonly inboxEnabled?: boolean;
  readonly tasksEnabled?: boolean;
  readonly pluginsEnabled?: boolean;
  readonly db: SqlDatabase;
  readonly clock: Clock;
  readonly newId: () => string;
  /** Minutes east of UTC at that moment. */
  readonly localOffset: (ms: number) => number;
}

/** At start: the cleanups' rows, and `backup_daily`'s once the domain is set up. Rows already there are kept. */
export async function ensureRecurringJobs(deps: RecurringDeps): Promise<void> {
  const now = deps.clock.now();
  const kinds = [
    ...CLEANUP_KINDS,
    ...(deps.pushEnabled ? [JOB_KINDS.cleanup_notifications] : []),
    ...(deps.inboxEnabled ? [JOB_KINDS.cleanup_inbox] : []),
    ...(deps.tasksEnabled ? [JOB_KINDS.cleanup_task_runs] : []),
    ...(deps.pluginsEnabled ? [JOB_KINDS.cleanup_plugin_events, JOB_KINDS.check_plugin_libraries] : []),
  ];
  for (const kind of kinds) await insertJob(deps.db, { id: deps.newId(), kind, dedupe_key: SINGLE_KEY, params: {}, run_at: now }, now);
  if (deps.backupEnabled !== false && (await readSettings(deps.db)) !== undefined) await ensureDailyBackup(deps);
}

/** `backup_daily`'s row, first due at the next local backup hour; called again when the domain is set up. True when written. */
export async function ensureDailyBackup(deps: RecurringDeps): Promise<boolean> {
  const now = deps.clock.now();
  const at = new Date(nextDailyBackup(now.getTime(), deps.localOffset));
  const result = await insertJob(deps.db, { id: deps.newId(), kind: JOB_KINDS.backup_daily, dedupe_key: SINGLE_KEY, params: {}, run_at: at }, now);
  return result.inserted;
}
