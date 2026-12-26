// Which backups to keep (docs/architecture/storage.md “How long kept”): the newest good backup of each of the last
// `keep_daily` days that have one, and of each of the last `keep_weekly` weeks (Monday to Sunday); the two sets
// overlap. A failed backup is kept only while it is the newest finished one, so the drawer can show why.
// A backup taken before a migration has its own rule, `migrationBackupsToPrune`.
// Pure: the caller says which local day a time falls on.
import { MIGRATION_BACKUP_KEEP_DAYS, MIGRATION_BACKUP_KEEP_UPGRADES } from "../../shared/constants.js";
import type { StoredBackup } from "./layout.js";

export interface BackupEntry {
  readonly id: string;
  readonly state: "running" | "ok" | "failed";
  readonly started_at_ms: number;
}

export interface Keep {
  readonly keep_daily: number;
  readonly keep_weekly: number;
}

/** Days since 1970-01-01 in the hub device's local time. */
export type LocalDay = (ms: number) => number;

/** Monday-based week of a day number (1970-01-01 was a Thursday). */
export function weekOf(day: number): number {
  return Math.floor((day + 3) / 7);
}

/** Ids of backups to delete, files and rows. Running backups are never in it. */
export function backupsToPrune(entries: readonly BackupEntry[], keep: Keep, localDay: LocalDay): string[] {
  const newestFirst = [...entries].sort((a, b) => b.started_at_ms - a.started_at_ms);
  const finished = newestFirst.filter((e) => e.state !== "running");
  const kept = new Set<string>();
  const latest = finished[0];
  if (latest?.state === "failed") kept.add(latest.id);
  const good = finished.filter((e) => e.state === "ok");
  for (const id of newestPer(good, (e) => localDay(e.started_at_ms), keep.keep_daily)) kept.add(id);
  for (const id of newestPer(good, (e) => weekOf(localDay(e.started_at_ms)), keep.keep_weekly)) kept.add(id);
  return finished.filter((e) => !kept.has(e.id)).map((e) => e.id);
}

/** The first (newest) entry of each of the first `count` distinct periods. */
function newestPer(newestFirst: readonly BackupEntry[], period: (e: BackupEntry) => number, count: number): string[] {
  const seen = new Set<number>();
  const ids: string[] = [];
  for (const entry of newestFirst) {
    const p = period(entry);
    if (seen.has(p)) continue;
    if (seen.size === count) break;
    seen.add(p);
    ids.push(entry.id);
  }
  return ids;
}

export interface HubUpgrade {
  readonly started_at: string;
  readonly finished_at: string | null;
  readonly done: boolean;
}

const DAY_MS = 86_400_000;

/**
 * Of the backups without a row in `backups`, the locations of those to delete: `MIGRATION_BACKUP_KEEP_DAYS` old, or followed by
 * `MIGRATION_BACKUP_KEEP_UPGRADES` upgrades of the hub that worked. One whose manifest does not name its trigger is a
 * migration backup when it was made during an upgrade. Anything else is not ours to delete.
 */
export function migrationBackupsToPrune(backups: readonly StoredBackup[], upgrades: readonly HubUpgrade[], nowMs: number): string[] {
  const rounds = upgrades.map((u) => ({ done: u.done, from: Date.parse(u.started_at), to: u.finished_at === null ? nowMs : Date.parse(u.finished_at) }));
  return backups.flatMap((backup) => {
    const at = Date.parse(backup.started_at);
    const migration = backup.trigger === undefined ? rounds.some((r) => r.from <= at && at <= r.to) : backup.trigger === "pre_upgrade";
    const since = rounds.filter((r) => r.done && r.from > at).length;
    return migration && (nowMs - at >= MIGRATION_BACKUP_KEEP_DAYS * DAY_MS || since >= MIGRATION_BACKUP_KEEP_UPGRADES) ? [backup.location] : [];
  });
}
