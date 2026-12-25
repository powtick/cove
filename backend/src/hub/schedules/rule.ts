// When a schedule runs next (docs/architecture/schedules.md §2): the time rules in an IANA time zone, daylight saving
// included. The only place that computes them; clients and the mock hub ask. Pure: the time to look from is passed in.
import type { Rule } from "../../ops/index.js";

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
const DAY_MINUTES = 24 * 60;
/** Far enough to meet the next February 29. */
const LOOKAHEAD_DAYS = 1500;

export type RuleProblem = "invalid_timezone" | "invalid_cron" | "invalid_date" | "invalid_interval" | "never";

/** A rule the schema lets through but that has no meaning; `reason` goes into `invalid_rule`. */
export class RuleError extends Error {
  constructor(readonly reason: RuleProblem) {
    super(`invalid rule: ${reason}`);
  }
}

/** A repeating rule: at which minutes of a day, on which days. */
interface Pattern {
  /** Minutes since local midnight, ascending. */
  readonly minutes: readonly number[];
  /** `month` is 1 to 12, `weekday` 0 (Sunday) to 6. */
  readonly on: (month: number, day: number, weekday: number) => boolean;
  /** An hour that happens twice runs twice and one that is skipped does not run: right for an interval, not for a clock time. */
  readonly interval: boolean;
}

/** The first `count` times after `afterMs`, ascending; fewer when the rule ends. */
export function nextRuns(rule: Rule, timezone: string, afterMs: number, count: number): Date[] {
  const zone = zoneOf(timezone);
  if (rule.kind === "once") {
    const at = instants(localMinute(rule.at), zone)[0];
    return at !== undefined && at > afterMs && count > 0 ? [new Date(at)] : [];
  }
  const pattern = patternOf(rule);
  const out: number[] = [];
  const today = startOfDay(afterMs + zone.offset(afterMs));
  for (let day = 0; day < LOOKAHEAD_DAYS && out.length < count; day++) {
    const midnight = today + day * DAY_MS;
    const date = new Date(midnight);
    if (!pattern.on(date.getUTCMonth() + 1, date.getUTCDate(), date.getUTCDay())) continue;
    out.push(...timesOn(midnight, pattern, zone).filter((at) => at > afterMs));
  }
  return out.slice(0, count).map((at) => new Date(at));
}

/** The next time after `after`; `undefined` when a one-time rule is over. */
export function nextRun(rule: Rule, timezone: string, after: Date): Date | undefined {
  return nextRuns(rule, timezone, after.getTime(), 1)[0];
}

interface Zone {
  /** Local time minus UTC at that instant. */
  readonly offset: (ms: number) => number;
}

function zoneOf(timeZone: string): Zone {
  let format: Intl.DateTimeFormat;
  try {
    format = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" });
  } catch {
    throw new RuleError("invalid_timezone");
  }
  return {
    offset: (ms) => {
      const whole = Math.floor(ms / 1000) * 1000;
      const parts = new Map(format.formatToParts(whole).map((part) => [part.type, Number(part.value)]));
      const of = (type: Intl.DateTimeFormatPartTypes) => parts.get(type) ?? 0;
      return Date.UTC(of("year"), of("month") - 1, of("day"), of("hour") % 24, of("minute"), of("second")) - whole;
    },
  };
}

const startOfDay = (local: number): number => Math.floor(local / DAY_MS) * DAY_MS;

/**
 * The instants a local time stands for: one, two when the clock goes back over it, none when it is skipped. `local` is
 * the wall clock read as if it were UTC.
 */
function matching(local: number, zone: Zone): number[] {
  const offsets = new Set([zone.offset(local - DAY_MS), zone.offset(local + DAY_MS)]);
  return [...offsets]
    .map((offset) => local - offset)
    .filter((at) => at + zone.offset(at) === local)
    .sort((a, b) => a - b);
}

/** The same, a skipped time moved on by the hour the clock skipped. */
function instants(local: number, zone: Zone): number[] {
  const found = matching(local, zone);
  return found.length > 0 ? found : [local - zone.offset(local - DAY_MS)];
}

function timesOn(midnight: number, pattern: Pattern, zone: Zone): number[] {
  const offset = zone.offset(midnight - DAY_MS);
  // The clock does not change around this day: one offset holds for all of it.
  if (offset === zone.offset(midnight + 2 * DAY_MS)) return pattern.minutes.map((minute) => midnight + minute * MINUTE_MS - offset);
  const times = pattern.minutes.flatMap((minute) => {
    const local = midnight + minute * MINUTE_MS;
    return pattern.interval ? matching(local, zone) : instants(local, zone).slice(0, 1);
  });
  return [...new Set(times)].sort((a, b) => a - b);
}

function patternOf(rule: Exclude<Rule, { kind: "once" }>): Pattern {
  switch (rule.kind) {
    case "daily":
      return { minutes: [clock(rule.time)], on: () => true, interval: false };
    case "weekdays":
      return { minutes: [clock(rule.time)], on: (_month, _day, weekday) => weekday >= 1 && weekday <= 5, interval: false };
    case "weekly": {
      const days = new Set(rule.days);
      return { minutes: [clock(rule.time)], on: (_month, _day, weekday) => days.has(weekday), interval: false };
    }
    case "every":
      return { minutes: everyMinutes(rule.minutes), on: () => true, interval: true };
    case "cron":
      return cron(rule.expr);
  }
}

/** Under an hour the interval starts again each hour, else each midnight. */
function everyMinutes(step: number): number[] {
  if (step > DAY_MINUTES) throw new RuleError("invalid_interval");
  return range(0, DAY_MINUTES - 1).filter((minute) => (step < 60 ? minute % 60 : minute) % step === 0);
}

function clock(time: string): number {
  const [hour = 0, minute = 0] = time.split(":").map(Number);
  return hour * 60 + minute;
}

/** `YYYY-MM-DDTHH:MM` read as if it were UTC. */
function localMinute(at: string): number {
  const local = Date.parse(`${at}:00Z`);
  // A date that does not exist (February 30) rolls over or does not parse.
  if (Number.isNaN(local) || !new Date(local).toISOString().startsWith(at)) throw new RuleError("invalid_date");
  return local;
}

function cron(expr: string): Pattern {
  const fields = expr.trim().split(/\s+/);
  if (fields.length !== 5) throw new RuleError("invalid_cron");
  const [minute = "", hour = "", day = "", month = "", weekday = ""] = fields;
  const hours = cronField(hour, 0, 23);
  const days = cronField(day, 1, 31);
  const months = cronField(month, 1, 12);
  const weekdays = new Set([...cronField(weekday, 0, 7)].map((value) => value % 7));
  const anyDay = day.startsWith("*");
  const anyWeekday = weekday.startsWith("*");
  const minutes = [...cronField(minute, 0, 59)];
  return {
    minutes: [...hours].flatMap((h) => minutes.map((m) => h * 60 + m)),
    // As cron has it: with both a day and a weekday given, either is enough.
    on: (m, d, w) => months.has(m) && (anyDay || anyWeekday ? days.has(d) && weekdays.has(w) : days.has(d) || weekdays.has(w)),
    interval: hour.startsWith("*"),
  };
}

/** One field: `*`, `a`, `a-b`, each with `/step`, joined by commas. The values, ascending. */
function cronField(field: string, min: number, max: number): Set<number> {
  const values = field.split(",").flatMap((part) => cronPart(part, min, max));
  return new Set(values.sort((a, b) => a - b));
}

function cronPart(part: string, min: number, max: number): number[] {
  const match = /^(?:\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(part);
  if (!match) throw new RuleError("invalid_cron");
  const [, from = String(min), to = match[1] === undefined || match[3] !== undefined ? String(max) : from, by = "1"] = match;
  const [low, high, step] = [Number(from), Number(to), Number(by)];
  if (low < min || high > max || low > high || step < 1) throw new RuleError("invalid_cron");
  return range(low, high).filter((value) => (value - low) % step === 0);
}

const range = (from: number, to: number): number[] => Array.from({ length: to - from + 1 }, (_, i) => from + i);
