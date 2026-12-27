// Running backups (docs/architecture/storage.md “Automatic backup and failure recovery”): one at a time, in the background; the result
// goes into `backups` and onto the `domain` topic; old backups are pruned after each run. What goes into a backup is
// given by `BackupSources` (the database dump, the non-secret parts of the data directory, the secrets for the key
// bundle), so this file knows the order and the bookkeeping, not the hub's file layout.
import type { SqlDatabase } from "../../platform/db.js";
import type { Clock } from "../../shared/clock.js";
import { runDetached } from "../../shared/detached.js";
import { allBackups, type BackupOutcome, type BackupRow, deleteBackup, dropRunning, failInterrupted, finishBackup, latestGood, startBackup } from "../db/repos/backups.js";
import { readSettings } from "../db/repos/settings.js";
import { hubUpgrades } from "../db/repos/updates.js";
import type { BackupStarter } from "../handlers/context.js";
import { type RecoveryKey, sealKeyBundle } from "./key-bundle.js";
import { BACKUP_LAYOUT, backupName } from "./layout.js";
import type { BackupTarget } from "./local-target.js";
import { backupsToPrune, type Keep, migrationBackupsToPrune } from "./retention.js";
import { type LocalOffset, localDayOf, nextDailyBackup } from "./schedule.js";

/** Why a backup failed, as `backups.error_name` and the drawer's “Last backup” show it (storage.md lists them). */
export type BackupErrorName = "dir_unwritable" | "disk_full" | "pg_dump_missing" | "pg_dump_failed" | "interrupted" | "backup_failed";

export class BackupError extends Error {
  readonly errorName: BackupErrorName;

  constructor(errorName: BackupErrorName, message?: string) {
    super(message ?? errorName);
    this.errorName = errorName;
  }
}

/** A file-system or tool failure as a backup error name. */
export function backupErrorName(error: unknown): BackupErrorName {
  if (error instanceof BackupError) return error.errorName;
  const code = typeof error === "object" && error !== null ? Reflect.get(error, "code") : undefined;
  if (code === "EACCES" || code === "EPERM" || code === "EROFS") return "dir_unwritable";
  if (code === "ENOSPC" || code === "EDQUOT") return "disk_full";
  return "backup_failed";
}

/** A directory tree copied into the backup under `data/<into>`. */
export interface BackupTree {
  readonly from: string;
  readonly into: string;
  /** Its files are written again under the same name: every backup copies all of them. */
  readonly changing?: boolean;
}

export interface BackupSources {
  /** Writes the database dump (`pg_dump` custom format) to this local file. */
  dumpDatabase(file: string): Promise<void>;
  /** Small non-secret files to write as they are (the config without the database password, the hub id, the certificate). */
  plainFiles(): Promise<Readonly<Record<string, Uint8Array>>>;
  /** Trees of files; those not marked as changing are safe to hard-link from the live store or a previous backup. */
  trees(): readonly BackupTree[];
  /** What goes into the key bundle. */
  secrets(): Promise<Readonly<Record<string, Uint8Array>>>;
  recoveryKey(): Promise<RecoveryKey>;
}

export interface BackupServiceDeps {
  readonly db: SqlDatabase;
  readonly clock: Clock;
  readonly newId: () => string;
  readonly randomBytes: (count: number) => Uint8Array;
  readonly sources: BackupSources;
  /** The destination for a backup directory (the domain setting `backup.path`). */
  readonly targetFor: (path: string) => BackupTarget;
  readonly localOffset: LocalOffset;
  /** What the manifest records, for restore to check against (the hub's id and version, the schema fingerprint). */
  readonly identity: (recorded?: string) => Promise<{ readonly hub_id: string; readonly hub_version: string; readonly schema_fingerprint: string }>;
  /** The migration backup is independent of the domain settings and retention policy. */
  readonly migrationBackupPath: string;
  /** A backup started or ended: push the `domain` topic. */
  readonly onChanged: () => void;
  /** A backup failed (written to the log) or a background step threw. */
  readonly onError?: (task: string, error: unknown) => void;
}

interface BackupRun {
  readonly id: string;
  readonly trigger: BackupRow["trigger"];
  readonly location: string;
  readonly startedAt: Date;
  readonly target: BackupTarget;
}

interface Run extends BackupRun {
  readonly keep: Keep;
}

const IV_BYTES = 12;

export class BackupService implements BackupStarter {
  readonly #deps: BackupServiceDeps;
  #running: Promise<void> = Promise.resolve();

  constructor(deps: BackupServiceDeps) {
    this.#deps = deps;
  }

  /** Migration backups have no database row. Scan only the hub's own backup directory. */
  async recover(): Promise<void> {
    const target = this.#deps.targetFor(this.#deps.migrationBackupPath);
    await target.removeIncomplete().catch((error) => this.#deps.onError?.("backup_cleanup", error));
    if ((await failInterrupted(this.#deps.db, "interrupted", this.#deps.clock.now())) > 0) this.#deps.onChanged();
  }

  async start(trigger: "auto" | "manual"): Promise<"started" | "in_progress"> {
    const settings = await readSettings(this.#deps.db);
    if (settings === undefined) throw new Error("the domain is not set up");
    const startedAt = this.#deps.clock.now();
    const id = this.#deps.newId();
    const target = this.#deps.targetFor(settings.backup.value.path);
    const location = target.locate(backupName(startedAt, id));
    if (!(await startBackup(this.#deps.db, { id, trigger, path: location }, startedAt))) return "in_progress";
    this.#deps.onChanged();
    this.#running = this.#run({ id, trigger, location, startedAt, target, keep: settings.backup.value });
    runDetached("backup", this.#running, this.#deps.onError);
    return "started";
  }

  /** The caller supplies the pre-migration fingerprint while holding the only connection. */
  backupBeforeMigration(recorded: string, hasDomain: boolean): Promise<string> {
    return this.#backupMigration(this.#migrationRun(), recorded, hasDomain);
  }

  /**
   * The same while the hub before an update keeps serving: until it ends, a row in `backups` keeps that hub from starting
   * its own backup and from cleaning up attachments. `undefined` when one is already running.
   */
  async backupBesideHub(recorded: string, hasDomain: boolean): Promise<string | undefined> {
    const run = this.#migrationRun();
    // The row names this backup's own directory: one left behind by a crash is pruned like any failed backup.
    if (!(await startBackup(this.#deps.db, { id: run.id, trigger: run.trigger, path: run.location }, run.startedAt))) return undefined;
    try {
      return await this.#backupMigration(run, recorded, hasDomain);
    } finally {
      await dropRunning(this.#deps.db, run.id);
    }
  }

  #migrationRun(): BackupRun {
    const startedAt = this.#deps.clock.now();
    const id = this.#deps.newId();
    const target = this.#deps.targetFor(this.#deps.migrationBackupPath);
    return { id, trigger: "pre_upgrade", startedAt, target, location: target.locate(backupName(startedAt, id)) };
  }

  async #backupMigration(run: BackupRun, recorded: string, hasDomain: boolean): Promise<string> {
    const { target, location } = run;
    await target.create(location);
    try {
      await this.#write(run, undefined, { recorded, hasDomain });
    } catch (error) {
      await target.remove(location).catch(() => undefined);
      throw error;
    }
    return location;
  }

  /** The `backup_daily` job: backs up when the domain setting says so; returns when the job runs next. */
  async daily(): Promise<Date> {
    const settings = await readSettings(this.#deps.db);
    if (settings?.backup.value.auto === true) await this.start("auto");
    const now = this.#deps.clock.now().getTime();
    return new Date(nextDailyBackup(now, this.#deps.localOffset));
  }

  /** The `cleanup_migration_backups` job. These backups have no row, so what is on disk and the past upgrades decide. */
  async pruneMigrations(): Promise<void> {
    const target = this.#deps.targetFor(this.#deps.migrationBackupPath);
    const listed = new Set((await allBackups(this.#deps.db)).map((row) => row.path));
    const unlisted = (await target.complete()).filter((backup) => !listed.has(backup.location));
    for (const location of migrationBackupsToPrune(unlisted, await hubUpgrades(this.#deps.db), this.#deps.clock.now().getTime())) await target.remove(location);
  }

  /** Resolves when the backup started last has ended (tests, shutdown). */
  settled(): Promise<void> {
    return this.#running.catch(() => undefined);
  }

  async #run(run: Run): Promise<void> {
    const previous = await latestGood(this.#deps.db);
    let outcome: BackupOutcome;
    try {
      await run.target.create(run.location);
      await this.#write(run, previous?.path);
      outcome = { ok: true, size_bytes: await run.target.size(run.location) };
    } catch (error) {
      outcome = { ok: false, error_name: backupErrorName(error) };
      this.#deps.onError?.("backup", error);
      await run.target.remove(run.location).catch(() => undefined);
    }
    await finishBackup(this.#deps.db, run.id, outcome, this.#deps.clock.now());
    this.#deps.onChanged();
    await this.#prune(run.target, run.keep);
  }

  async #write(run: BackupRun, previous: string | undefined, migration?: { recorded: string; hasDomain: boolean }): Promise<void> {
    const { sources } = this.#deps;
    const { target, location } = run;
    await sources.dumpDatabase(target.pathOf(location, BACKUP_LAYOUT.dump));
    for (const [rel, bytes] of Object.entries(await sources.plainFiles())) await target.writeFile(location, `${BACKUP_LAYOUT.data}/${rel}`, bytes);
    const trees: Record<string, string[]> = {};
    const links = migration ? "live" : previous ? { previous } : undefined;
    for (const tree of sources.trees()) trees[tree.into] = await target.copyTree(location, tree.from, `${BACKUP_LAYOUT.data}/${tree.into}`, tree.changing ? "changing" : links);
    // Before setup there is no recovery key. Preserve the dump and attachments without exporting any secrets.
    const beforeSetup = migration?.hasDomain === false;
    if (!beforeSetup) {
      const bundle = sealKeyBundle(await sources.secrets(), await sources.recoveryKey(), this.#deps.randomBytes(IV_BYTES));
      await target.writeFile(location, BACKUP_LAYOUT.bundle, bundle);
    }
    // The manifest goes last: a backup without one never finished.
    const manifest = {
      format: 1,
      ...(await this.#deps.identity(migration?.recorded)),
      ...(beforeSetup && { before_setup: true }),
      started_at: run.startedAt.toISOString(),
      trigger: run.trigger,
      trees,
    };
    await target.writeFile(location, BACKUP_LAYOUT.manifest, new TextEncoder().encode(`${JSON.stringify(manifest)}\n`));
  }

  async #prune(target: BackupTarget, keep: Keep): Promise<void> {
    const rows = await allBackups(this.#deps.db);
    const entries = rows.map((r) => ({ id: r.id, state: r.state, started_at_ms: Date.parse(r.started_at) }));
    const doomed = new Set(backupsToPrune(entries, keep, (ms) => localDayOf(ms, this.#deps.localOffset)));
    for (const row of rows) {
      if (!doomed.has(row.id)) continue;
      await target.remove(row.path);
      await deleteBackup(this.#deps.db, row.id);
    }
  }
}
