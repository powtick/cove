// When the daily backup runs (docs/architecture/storage.md “When”): once a day at `BACKUP_DAILY_LOCAL_HOUR`,
// the hub device's local time. Pure: the caller gives the local offset, which may change with daylight saving.
import { BACKUP_DAILY_LOCAL_HOUR } from "../../shared/constants.js";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** Minutes to add to UTC to get local time at `ms` (the negative of `Date#getTimezoneOffset`). */
export type LocalOffset = (ms: number) => number;

/** The next daily run strictly after `nowMs`. */
export function nextDailyBackup(nowMs: number, offset: LocalOffset): number {
  const local = nowMs + offset(nowMs) * 60_000;
  let at = Math.floor(local / DAY_MS) * DAY_MS + BACKUP_DAILY_LOCAL_HOUR * HOUR_MS;
  if (at <= local) at += DAY_MS;
  const utc = at - offset(nowMs) * 60_000;
  // Across a daylight-saving change the offset at the run differs from now's.
  const corrected = at - offset(utc) * 60_000;
  return corrected > nowMs ? corrected : utc;
}

/** Days since 1970-01-01 in local time, for retention. */
export function localDayOf(ms: number, offset: LocalOffset): number {
  return Math.floor((ms + offset(ms) * 60_000) / DAY_MS);
}
