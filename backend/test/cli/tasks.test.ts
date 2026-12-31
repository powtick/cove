import { describe, expect, test } from "bun:test";

import { formatCliSuccess } from "../../src/cli/output.js";
import { parseCliArgs } from "../../src/cli/parse.js";

const parse = (...args: string[]) =>
  parseCliArgs(["task", ...args], { resolveCwd: (path = ".") => (path === "." ? "/project" : path), generateRequestId: () => "request", timezone: () => "Asia/Shanghai" });
const params = (...args: string[]) => {
  const action = parse(...args);
  if (action.kind !== "call") throw new Error(JSON.stringify(action));
  return action.params as Record<string, unknown>;
};
const meta = { json: false };

describe("cove task create", () => {
  test("schedules a session in the current directory, in this device's zone", () => {
    expect(
      parse(
        "create",
        "Check the build",
        "--name",
        "Morning check",
        "--weekdays",
        "09:00",
        "--agent",
        "claude",
        "--model",
        "opus",
        "--max-running",
        "2",
        "--when-full",
        "skip",
        "--close-session",
        "on",
        "--same-session",
        "off",
        "--report",
        "off",
      ),
    ).toEqual({
      kind: "call",
      op: "task/create",
      meta,
      params: {
        request_id: "request",
        name: "Morning check",
        triggers: [{ kind: "schedule", rule: { kind: "weekdays", time: "09:00" }, timezone: "Asia/Shanghai" }],
        action: { kind: "create", agent: "claude-code", place: { cwd: "/project", implicit_cwd: true }, config: { model: "opus" }, prompt: "Check the build", attachments: [] },
        max_running: 2,
        when_full: "skip",
        close_session: true,
        same_session: false,
        report: false,
      },
    });
  });

  test.each([
    [["--daily", "18:30"], { kind: "daily", time: "18:30" }],
    [["--weekly", "mon,Fri@08:00"], { kind: "weekly", days: [1, 5], time: "08:00" }],
    [["--every", "90m"], { kind: "every", minutes: 90 }],
    [["--every", "2h"], { kind: "every", minutes: 120 }],
    [["--once", "2026-12-27T09:00"], { kind: "once", at: "2026-12-27T09:00" }],
    [["--cron", "0 9,18 * * 1-5"], { kind: "cron", expr: "0 9,18 * * 1-5" }],
  ])("reads the time %p", (flags, rule) => {
    expect(params("create", "Go", "--name", "n", ...flags, "--tz", "UTC").triggers).toEqual([{ kind: "schedule", rule, timezone: "UTC" }]);
  });

  test("runs a command in a terminal, or writes to a session", () => {
    expect(params("create", "npm test", "--name", "n", "--daily", "09:00", "--terminal", "--cwd", "/repo").action).toMatchObject({
      agent: "shell",
      form: "terminal",
      place: { cwd: "/repo" },
      prompt: "npm test",
    });
    expect(params("create", "Go on", "--name", "n", "--daily", "09:00", "--session", "login").action).toEqual({ kind: "send", session: "login", prompt: "Go on", attachments: [] });
    expect(params("create", "Go", "--name", "n", "--daily", "09:00", "--new-worktree").action).toMatchObject({ place: { cwd: "/project", new_worktree: {} } });
  });

  test.each([
    ["no name", ["create", "Go", "--daily", "09:00"]],
    ["no time", ["create", "Go", "--name", "n"]],
    ["no text", ["create", "--name", "n", "--daily", "09:00"]],
    ["two times", ["create", "Go", "--name", "n", "--daily", "09:00", "--every", "5m"]],
    ["neither on nor off", ["create", "Go", "--name", "n", "--daily", "09:00", "--close-session", "yes"]],
    ["another way to wait", ["create", "Go", "--name", "n", "--daily", "09:00", "--when-full", "drop"]],
    ["a time that is none", ["create", "Go", "--name", "n", "--daily", "25:00"]],
    ["an unknown weekday", ["create", "Go", "--name", "n", "--weekly", "foo@09:00"]],
    ["a terminal with an agent", ["create", "Go", "--name", "n", "--daily", "09:00", "--terminal", "--agent", "claude"]],
    ["too many at once", ["create", "Go", "--name", "n", "--daily", "09:00", "--max-running", "11"]],
  ])("refuses %s", (_what, args) => {
    expect(parse(...args)).toMatchObject({ kind: "error", exitCode: 2 });
  });
});

test("cove task edit changes only what is given", () => {
  expect(params("edit", "t1", "--version", "3", "--name", "New name")).toEqual({ task: "t1", request_id: "request", explicit_change: true, version: 3, changes: { name: "New name" } });
  expect(params("edit", "t1", "--version", "3", "--every", "10m").changes).toEqual({ triggers: [{ kind: "schedule", rule: { kind: "every", minutes: 10 }, timezone: "Asia/Shanghai" }] });
  expect(parse("edit", "t1", "--name", "New name")).toMatchObject({ kind: "error" });
  expect(parse("edit", "t1", "--version", "3", "--agent", "claude")).toMatchObject({ kind: "error" });
});

test("the short commands", () => {
  expect(parse("ls", "--limit", "5")).toMatchObject({ op: "task/list", params: { limit: 5 } });
  expect(parse("runs", "t1", "--limit", "5")).toMatchObject({ op: "task/runs", params: { task: "t1", limit: 5 } });
  expect(parse("run", "t1")).toMatchObject({ op: "task/run", params: { task: "t1", request_id: "request" } });
  expect(parse("cancel", "r1")).toMatchObject({ op: "task/cancel_run", params: { run: "r1" } });
  expect(parse("rm", "t1")).toMatchObject({ op: "task/delete", params: { task: "t1" } });
  expect(parse("pause", "t1")).toMatchObject({ op: "task/pause", params: { task: "t1" } });
  expect(parse("pause", "--all")).toEqual({ kind: "pause_all", paused: true, meta });
  expect(parse("resume", "--all")).toEqual({ kind: "pause_all", paused: false, meta });
  for (const args of [["pause"], ["pause", "t1", "--all"], ["runs"], ["get"], ["unknown"]]) expect(parse(...args)).toMatchObject({ kind: "error" });
});

test("a terminal shows when a task runs next and how it went", () => {
  const list = { items: [{ id: "t1", name: "Check", paused: false, next_at: "2026-12-27T01:00:00.000Z", last_run: { state: "failed" }, queued: 2 }] };
  expect(formatCliSuccess("task/list", list, { json: false, isTTY: true })).toBe(
    ["TASK  NAME   STATE  NEXT                      LAST    QUEUED", "t1    Check  on     2026-12-27T01:00:00.000Z  failed  2", ""].join("\n"),
  );
});
