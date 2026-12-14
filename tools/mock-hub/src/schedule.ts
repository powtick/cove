// Pure timezone- and DST-aware schedule preview engine for the mock hub.
// Never reads the system clock: `nowMs` is always injected by the caller.
import type { Rule } from "@cove/backend/ops";

import { isoAt, MockError } from "./protocol.js";

interface CronMatcher {
  readonly minutes: readonly number[];
  readonly hours: readonly number[];
  readonly dom: readonly number[] | null;
  readonly months: readonly number[] | null;
  readonly dow: readonly number[] | null;
}

interface ZonedParts {
  readonly y: number;
  readonly mo: number;
  readonly d: number;
  readonly h: number;
  readonly mi: number;
}

const range = (from: number, to: number): number[] => Array.from({ length: to - from + 1 }, (_, i) => from + i);

function makeFormatter(timeZone: string): Intl.DateTimeFormat {
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
    });
  } catch {
    throw new MockError("invalid_rule", `unknown time zone: ${timeZone}`, { reason: "invalid_timezone" });
  }
}

function zoned(ms: number, fmt: Intl.DateTimeFormat): ZonedParts {
  const parts = fmt.formatToParts(ms);
  const get = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value ?? "0");
  // Node/ICU can emit hour 24 at midnight in some locales even with h23; normalize to 0.
  const rawHour = get("hour");
  return { y: get("year"), mo: get("month"), d: get("day"), h: rawHour === 24 ? 0 : rawHour, mi: get("minute") };
}

/** Converts local wall-clock `(y, mo, d, h, mi)` in `fmt`'s IANA zone to UTC epoch milliseconds. */
function wallClockToUtc(y: number, mo: number, d: number, h: number, mi: number, fmt: Intl.DateTimeFormat): number {
  const wall = Date.UTC(y, mo - 1, d, h, mi);
  let t = wall;
  for (let i = 0; i < 3; i++) {
    const z = zoned(t, fmt);
    const diff = wall - Date.UTC(z.y, z.mo - 1, z.d, z.h, z.mi);
    t += diff;
    if (diff === 0) break;
  }
  return t;
}

function parseCronField(field: string, min: number, max: number): number[] | null {
  const out = new Set<number>();
  for (const part of field.split(",")) {
    const m = /^(\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(part);
    if (!m) return null;
    const lo = m[1] === "*" ? min : Number(m[2]);
    const hi = m[1] === "*" ? max : m[3] !== undefined ? Number(m[3]) : m[4] ? max : lo;
    const step = m[4] ? Number(m[4]) : 1;
    if (lo < min || hi > max || lo > hi || step < 1) return null;
    for (let v = lo; v <= hi; v += step) out.add(v);
  }
  return [...out].sort((a, b) => a - b);
}

function parseCron(expr: string): CronMatcher {
  const f = expr.trim().split(/\s+/);
  if (f.length !== 5) throw new MockError("invalid_rule", "cron expression must have 5 fields", { reason: "invalid_cron" });
  const minutes = parseCronField(f[0] ?? "", 0, 59);
  const hours = parseCronField(f[1] ?? "", 0, 23);
  const dom = parseCronField(f[2] ?? "", 1, 31);
  const months = parseCronField(f[3] ?? "", 1, 12);
  const dowRaw = parseCronField(f[4] ?? "", 0, 7);
  if (!minutes || !hours || !dom || !months || !dowRaw) {
    throw new MockError("invalid_rule", `invalid cron expression: ${expr}`, { reason: "invalid_cron" });
  }
  const dow = [...new Set(dowRaw.map((d) => d % 7))].sort((a, b) => a - b);
  return { minutes, hours, dom: f[2] === "*" ? null : dom, months: f[3] === "*" ? null : months, dow: f[4] === "*" ? null : dow };
}

function parseClock(time: string): { h: number; mi: number } {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time);
  if (!m) throw new MockError("invalid_rule", `invalid time: ${time}`, { reason: "invalid_time" });
  return { h: Number(m[1]), mi: Number(m[2]) };
}

function parseOnceLocal(at: string): { y: number; mo: number; d: number; h: number; mi: number } {
  const m = /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):([0-5]\d)$/.exec(at);
  if (!m) throw new MockError("invalid_rule", `invalid once timestamp: ${at}`, { reason: "invalid_time" });
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const h = Number(m[4]);
  const mi = Number(m[5]);
  const probe = new Date(Date.UTC(y, mo - 1, d));
  if (probe.getUTCFullYear() !== y || probe.getUTCMonth() + 1 !== mo || probe.getUTCDate() !== d) {
    throw new MockError("invalid_rule", `invalid calendar date: ${at}`, { reason: "invalid_date" });
  }
  return { y, mo, d, h, mi };
}

function matcherOf(rule: Rule): CronMatcher | null {
  switch (rule.kind) {
    case "daily":
    case "weekdays":
    case "weekly": {
      const { h, mi } = parseClock(rule.time);
      const dow = rule.kind === "daily" ? null : rule.kind === "weekdays" ? [1, 2, 3, 4, 5] : [...new Set(rule.days)].sort((a, b) => a - b);
      return { minutes: [mi], hours: [h], dom: null, months: null, dow };
    }
    case "every": {
      if (!Number.isInteger(rule.minutes) || rule.minutes < 1) {
        throw new MockError("invalid_rule", "every.minutes must be a positive integer", { reason: "invalid_interval" });
      }
      if (rule.minutes < 60) {
        return { minutes: range(0, 59).filter((v) => v % rule.minutes === 0), hours: range(0, 23), dom: null, months: null, dow: null };
      }
      if (rule.minutes % 60 === 0 && rule.minutes <= 24 * 60) {
        const stepH = rule.minutes / 60;
        return { minutes: [0], hours: range(0, 23).filter((v) => v % stepH === 0), dom: null, months: null, dow: null };
      }
      return null;
    }
    case "cron":
      return parseCron(rule.expr);
    case "once":
      return null;
  }
}

/** Computes the next `count` firing timestamps (UTC ISO strings) for `rule` in IANA `timeZone` strictly after `nowMs`. */
export function computeNextRuns(nowMs: number, rule: Rule, timeZone: string, count: number): string[] {
  const fmt = makeFormatter(timeZone);
  const wanted = Math.max(0, Math.min(count, 10));

  if (rule.kind === "once") {
    const p = parseOnceLocal(rule.at);
    if (wanted === 0) return [];
    const instant = wallClockToUtc(p.y, p.mo, p.d, p.h, p.mi, fmt);
    return instant > nowMs ? [isoAt(instant)] : [];
  }

  // Non-hour-aligned intervals >= 60 minutes (e.g. every 90 minutes) aligned from 00:00 local time each day.
  if (rule.kind === "every" && matcherOf(rule) === null) {
    const today = zoned(nowMs, fmt);
    const out: string[] = [];
    for (let day = 0; day < 366 && out.length < wanted; day++) {
      const date = new Date(Date.UTC(today.y, today.mo - 1, today.d + day));
      const y = date.getUTCFullYear();
      const mo = date.getUTCMonth() + 1;
      const d = date.getUTCDate();
      for (let totalMin = 0; totalMin < 24 * 60 && out.length < wanted; totalMin += rule.minutes) {
        const t = wallClockToUtc(y, mo, d, Math.floor(totalMin / 60), totalMin % 60, fmt);
        const iso = isoAt(t);
        if (t > nowMs && !out.includes(iso)) out.push(iso);
      }
    }
    return out;
  }

  const m = matcherOf(rule);
  if (!m || wanted === 0) return [];

  const today = zoned(nowMs, fmt);
  const out: string[] = [];
  // Look slightly past 4 years to catch Feb 29 cron rules.
  for (let day = 0; day < 1500 && out.length < wanted; day++) {
    const date = new Date(Date.UTC(today.y, today.mo - 1, today.d + day));
    const y = date.getUTCFullYear();
    const mo = date.getUTCMonth() + 1;
    const d = date.getUTCDate();
    const wd = date.getUTCDay();
    if (m.months && !m.months.includes(mo)) continue;
    const domOk = !m.dom || m.dom.includes(d);
    const dowOk = !m.dow || m.dow.includes(wd);
    if (m.dom && m.dow ? !(domOk || dowOk) : !(domOk && dowOk)) continue;
    for (const h of m.hours) {
      for (const mi of m.minutes) {
        const t = wallClockToUtc(y, mo, d, h, mi, fmt);
        const iso = isoAt(t);
        if (t > nowMs && !out.includes(iso)) out.push(iso);
        if (out.length >= wanted) return out;
      }
    }
  }
  return out;
}
