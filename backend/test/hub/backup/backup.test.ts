import { describe, expect, test } from "bun:test";

import { type BackupEntry, backupsToPrune, weekOf } from "../../../src/hub/backup/retention.js";
import { localDayOf, nextDailyBackup } from "../../../src/hub/backup/schedule.js";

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
