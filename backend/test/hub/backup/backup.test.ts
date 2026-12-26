import { describe, expect, test } from "bun:test";

import { type BackupEntry, backupsToPrune, migrationBackupsToPrune, weekOf } from "../../../src/hub/backup/retention.js";
import { localDayOf, nextDailyBackup } from "../../../src/hub/backup/schedule.js";
import type { HubUpgrade } from "../../../src/hub/updates/round.js";

const DAY = 86_400_000;
const HOUR = 3_600_000;
const utcDay = (ms: number) => Math.floor(ms / DAY);
/** 2026-12-07 (a Monday) 00:00 UTC. */
const MONDAY = Date.UTC(2026, 11, 7);
const ok = (id: string, ms: number): BackupEntry => ({ id, state: "ok", started_at_ms: ms });

describe("backupsToPrune", () => {
  test("keeps the newest of each recent day and of each recent week", () => {
    // One backup a day for 40 days, ending on Monday 2026-12-07.
    const entries = Array.from({ length: 40 }, (_, i) => ok(`b${i}`, MONDAY - i * DAY + 3 * HOUR));
    const pruned = new Set(backupsToPrune(entries, { keep_daily: 7, keep_weekly: 4 }, utcDay));
    const kept = entries.filter((e) => !pruned.has(e.id)).map((e) => e.id);
    // Days b0–b6; weeks: this Monday (b0), the Sundays b1, b8, b15.
    expect(kept).toEqual(["b0", "b1", "b2", "b3", "b4", "b5", "b6", "b8", "b15"]);
  });

  test("two backups on one day: only the newer counts", () => {
    const entries = [ok("late", MONDAY + 20 * HOUR), ok("early", MONDAY + 3 * HOUR)];
    expect(backupsToPrune(entries, { keep_daily: 1, keep_weekly: 0 }, utcDay)).toEqual(["early"]);
  });

  test("keeps the newest failure to show, drops older ones, never a running one", () => {
    const entries: BackupEntry[] = [
      { id: "run", state: "running", started_at_ms: MONDAY + 5 * HOUR },
      { id: "fail2", state: "failed", started_at_ms: MONDAY + 4 * HOUR },
      ok("good", MONDAY + 3 * HOUR),
      { id: "fail1", state: "failed", started_at_ms: MONDAY + 2 * HOUR },
    ];
    expect(backupsToPrune(entries, { keep_daily: 7, keep_weekly: 4 }, utcDay)).toEqual(["fail1"]);
  });

  test("weeks start on Monday", () => {
    expect(weekOf(utcDay(MONDAY))).toBe(weekOf(utcDay(MONDAY + 6 * DAY)));
    expect(weekOf(utcDay(MONDAY))).toBe(weekOf(utcDay(MONDAY - DAY)) + 1);
  });
});

describe("migrationBackupsToPrune", () => {
  const iso = (ms: number) => new Date(ms).toISOString();
  const upgrade = (from: number, done = true): HubUpgrade => ({ started_at: iso(from), finished_at: iso(from + HOUR), done });
  /** Taken a minute into the upgrade that starts on `MONDAY`. */
  const taken = MONDAY + 60_000;
  const backup = (trigger?: string, at = taken) => ({ location: "b", started_at: iso(at), ...(trigger && { trigger }) });
  const pruned = (b: ReturnType<typeof backup>, upgrades: readonly HubUpgrade[], now: number) => migrationBackupsToPrune([b], upgrades, now).length === 1;

  test("goes after seven days, or with the third upgrade that worked after it", () => {
    const own = upgrade(MONDAY);
    expect(pruned(backup("pre_upgrade"), [own], taken + 7 * DAY - 1)).toBe(false);
    expect(pruned(backup("pre_upgrade"), [own], taken + 7 * DAY)).toBe(true);
    const two = [own, upgrade(MONDAY + DAY), upgrade(MONDAY + 2 * DAY)];
    expect(pruned(backup("pre_upgrade"), two, MONDAY + 3 * DAY)).toBe(false);
    expect(pruned(backup("pre_upgrade"), [...two, upgrade(MONDAY + 2.5 * DAY, false)], MONDAY + 3 * DAY)).toBe(false);
    expect(pruned(backup("pre_upgrade"), [...two, upgrade(MONDAY + 2.5 * DAY)], MONDAY + 3 * DAY)).toBe(true);
  });

  test("a manifest without a trigger counts only when it was written during an upgrade", () => {
    const later = MONDAY + 30 * DAY;
    expect(pruned(backup(), [upgrade(MONDAY)], later)).toBe(true);
    expect(pruned(backup(), [{ ...upgrade(MONDAY), finished_at: null }], later)).toBe(true);
    expect(pruned(backup(undefined, MONDAY + 2 * HOUR), [upgrade(MONDAY)], later)).toBe(false);
    expect(pruned(backup(undefined, MONDAY - 1), [upgrade(MONDAY)], later)).toBe(false);
    expect(pruned(backup("auto"), [upgrade(MONDAY)], later)).toBe(false);
    expect(pruned(backup("manual"), [upgrade(MONDAY)], later)).toBe(false);
  });
});

describe("nextDailyBackup", () => {
  test("today at three when before it, else tomorrow", () => {
    expect(nextDailyBackup(MONDAY + HOUR, () => 0)).toBe(MONDAY + 3 * HOUR);
    expect(nextDailyBackup(MONDAY + 3 * HOUR, () => 0)).toBe(MONDAY + DAY + 3 * HOUR);
  });

  test("in local time", () => {
    // UTC+8: 03:00 local is 19:00 UTC the day before.
    expect(nextDailyBackup(MONDAY, () => 480)).toBe(MONDAY + DAY - 5 * HOUR);
    expect(localDayOf(MONDAY - HOUR, () => 480)).toBe(utcDay(MONDAY));
  });

  test("across a daylight-saving change it still runs at three local", () => {
    // Offset +60 before MONDAY + 1h, +120 after: the run at 03:00 local is 01:00 UTC.
    const offset = (ms: number) => (ms < MONDAY + HOUR ? 60 : 120);
    expect(nextDailyBackup(MONDAY - 2 * HOUR, offset)).toBe(MONDAY + HOUR);
  });
});
