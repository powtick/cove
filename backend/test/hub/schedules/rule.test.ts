import { describe, expect, test } from "bun:test";

import { nextRuns, RuleError } from "../../../src/hub/schedules/rule.js";
import type { Rule } from "../../../src/ops/index.js";

const next = (rule: Rule, zone: string, after: string, count = 3) => nextRuns(rule, zone, Date.parse(after), count).map((at) => at.toISOString().replace(":00.000Z", "Z"));

describe("the next times of a rule", () => {
  test("daily, weekdays and weekly are local clock times", () => {
    expect(next({ kind: "daily", time: "09:00" }, "Asia/Shanghai", "2026-12-26T01:00:00Z")).toEqual(["2026-12-27T01:00Z", "2026-12-28T01:00Z", "2026-12-29T01:00Z"]);
    // 2026-12-26 is a Saturday.
    expect(next({ kind: "weekdays", time: "09:00" }, "UTC", "2026-12-26T00:00:00Z", 2)).toEqual(["2026-12-28T09:00Z", "2026-12-29T09:00Z"]);
    expect(next({ kind: "weekly", days: [0, 6], time: "18:00" }, "UTC", "2026-12-26T00:00:00Z")).toEqual(["2026-12-26T18:00Z", "2026-12-27T18:00Z", "2027-01-02T18:00Z"]);
  });

  test("the time itself is over once it is reached", () => {
    expect(next({ kind: "daily", time: "09:00" }, "UTC", "2026-12-26T08:59:59.999Z", 1)).toEqual(["2026-12-26T09:00Z"]);
    expect(next({ kind: "daily", time: "09:00" }, "UTC", "2026-12-26T09:00:00Z", 1)).toEqual(["2026-12-27T09:00Z"]);
  });

  test("an interval starts again each hour, or each day from an hour up", () => {
    expect(next({ kind: "every", minutes: 25 }, "UTC", "2026-12-26T10:26:00Z")).toEqual(["2026-12-26T10:50Z", "2026-12-26T11:00Z", "2026-12-26T11:25Z"]);
    expect(next({ kind: "every", minutes: 90 }, "UTC", "2026-12-26T22:00:00Z")).toEqual(["2026-12-26T22:30Z", "2026-12-27T00:00Z", "2026-12-27T01:30Z"]);
    expect(() => next({ kind: "every", minutes: 1441 }, "UTC", "2026-12-26T00:00:00Z")).toThrow(RuleError);
  });

  test("a one-time rule has one time, and none after it", () => {
    expect(next({ kind: "once", at: "2026-12-27T09:00" }, "Asia/Shanghai", "2026-12-26T00:00:00Z")).toEqual(["2026-12-27T01:00Z"]);
    expect(next({ kind: "once", at: "2026-12-27T09:00" }, "Asia/Shanghai", "2026-12-27T01:00:00Z")).toEqual([]);
    expect(() => next({ kind: "once", at: "2026-02-30T09:00" }, "UTC", "2026-01-01T00:00:00Z")).toThrow(RuleError);
  });
});

describe("cron", () => {
  test("lists, ranges and steps", () => {
    expect(next({ kind: "cron", expr: "0 9,18 * * 1-5" }, "UTC", "2026-12-25T10:00:00Z")).toEqual(["2026-12-25T18:00Z", "2026-12-28T09:00Z", "2026-12-28T18:00Z"]);
    expect(next({ kind: "cron", expr: "*/20 0-23/12 * * *" }, "UTC", "2026-12-26T00:30:00Z")).toEqual(["2026-12-26T00:40Z", "2026-12-26T12:00Z", "2026-12-26T12:20Z"]);
    expect(next({ kind: "cron", expr: "0 0 * * 7" }, "UTC", "2026-12-26T00:00:00Z", 1)).toEqual(["2026-12-27T00:00Z"]);
  });

  test("either a day of the month or a weekday is enough when both are given", () => {
    expect(next({ kind: "cron", expr: "0 0 1 * 1" }, "UTC", "2026-12-28T00:00:00Z")).toEqual(["2027-01-01T00:00Z", "2027-01-04T00:00Z", "2027-01-11T00:00Z"]);
  });

  test("finds a leap day, and says when there is no such day", () => {
    expect(next({ kind: "cron", expr: "0 0 29 2 *" }, "UTC", "2026-12-26T00:00:00Z", 1)).toEqual(["2028-02-29T00:00Z"]);
    expect(next({ kind: "cron", expr: "0 0 30 2 *" }, "UTC", "2026-12-26T00:00:00Z", 1)).toEqual([]);
  });

  test.each(["", "* * * *", "60 * * * *", "* 24 * * *", "* * 0 * *", "5-1 * * * *", "*/0 * * * *", "a * * * *"])("refuses %p", (expr) => {
    expect(() => next({ kind: "cron", expr }, "UTC", "2026-12-26T00:00:00Z")).toThrow(RuleError);
  });
});

describe("daylight saving", () => {
  const york = "America/New_York";

  test("a clock time keeps its hour across the change", () => {
    expect(next({ kind: "daily", time: "09:00" }, york, "2026-03-07T00:00:00Z")).toEqual(["2026-03-07T14:00Z", "2026-03-08T13:00Z", "2026-03-09T13:00Z"]);
  });

  test("a time the clock skips runs an hour later that day", () => {
    expect(next({ kind: "daily", time: "02:30" }, york, "2026-03-07T12:00:00Z", 2)).toEqual(["2026-03-08T07:30Z", "2026-03-09T06:30Z"]);
  });

  test("a time that happens twice runs once, the first time", () => {
    expect(next({ kind: "daily", time: "01:30" }, york, "2026-11-01T00:00:00Z", 2)).toEqual(["2026-11-01T05:30Z", "2026-11-02T06:30Z"]);
  });

  test("an interval goes on through both changes", () => {
    expect(next({ kind: "every", minutes: 30 }, york, "2026-11-01T05:00:00Z", 4)).toEqual(["2026-11-01T05:30Z", "2026-11-01T06:00Z", "2026-11-01T06:30Z", "2026-11-01T07:00Z"]);
    expect(next({ kind: "every", minutes: 30 }, york, "2026-03-08T06:30:00Z", 2)).toEqual(["2026-03-08T07:00Z", "2026-03-08T07:30Z"]);
  });

  test("an unknown zone is refused", () => {
    expect(() => next({ kind: "daily", time: "09:00" }, "Mars/Olympus", "2026-01-01T00:00:00Z")).toThrow(RuleError);
  });
});
