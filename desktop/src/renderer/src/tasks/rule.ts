import { localTime, parseCron, type Rule } from "../shared";

export const KINDS = ["daily", "weekdays", "weekly", "every", "once", "cron"] as const;

const DAY_MS = 86_400_000;

const time = (rule: Rule) => ("time" in rule ? rule.time : "09:00");

/** The day after today in a zone, `YYYY-MM-DD`. */
function tomorrow(tz: string, now: string): string {
  const [today = ""] = localTime(now, tz).split("T");
  return new Date(Date.parse(`${today}T00:00:00Z`) + DAY_MS).toISOString().slice(0, 10);
}

/** A rule of another kind that keeps what it can (the clock time) from the one before; a single time starts tomorrow. */
export function switchKind(rule: Rule, kind: Rule["kind"], tz: string, now: string): Rule {
  switch (kind) {
    case "daily":
    case "weekdays":
      return { kind, time: time(rule) };
    case "weekly":
      return { kind, days: [1], time: time(rule) };
    case "every":
      return { kind, minutes: 60 };
    case "once":
      return { kind, at: `${tomorrow(tz, now)}T${time(rule)}` };
    case "cron":
      return { kind, expr: "0 9 * * 1-5" };
  }
}

/** Whether the rule can be asked about at all; whether its time ever comes is the hub's to say. */
export function isRule(rule: Rule): boolean {
  switch (rule.kind) {
    case "cron":
      return parseCron(rule.expr) !== null;
    case "weekly":
      return rule.days.length > 0;
    case "once":
      // The date field is empty while its date is not a whole one.
      return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(rule.at);
    default:
      return true;
  }
}
