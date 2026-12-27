// What the automations page says and saves, apart from drawing it.
import { describe, expect, test } from "bun:test";
import en from "../../design/strings/en.json";
import { makeT } from "../../design/strings/format.js";
import { refreshedRuns } from "../src/renderer/src/data/task-ops";
import { runOf } from "../src/renderer/src/data/tasks";
import type { NewAction, Run } from "../src/renderer/src/shared";
import { keptModel, startOf, type TaskLaunch } from "../src/renderer/src/tasks/launch";
import { lastRun, nameFrom, outcomeText } from "../src/renderer/src/tasks/outcome";
import { isRule, switchKind } from "../src/renderer/src/tasks/rule";

const t = makeT(en);
const run = (id: string, state: Run["state"], more: Partial<Run> = {}): Run => ({ id, at: "2030-01-07T09:00:00Z", state, by: "schedule", ...more });

describe("a run in words", () => {
  test("what it said, else what became of it, else why it failed", () => {
    expect(outcomeText(t, run("r", "ok", { note: "All green." }))).toBe("All green.");
    expect(outcomeText(t, run("r", "ok"))).toBe("Succeeded");
    expect(outcomeText(t, run("r", "running"))).toBe("Running");
    expect(outcomeText(t, run("r", "running"), true)).toBe("Needs action");
    expect(outcomeText(t, run("r", "skipped", { reason: "hub_offline" }))).toBe("Skipped · hub offline");
    expect(outcomeText(t, run("r", "failed", { reason: "command_failed", exit: 3, note: "2 failed" }))).toBe("Exit code 3 · 2 failed");
    expect(outcomeText(t, run("r", "failed", { reason: "host_unreachable" }))).toBe(t("tasks.reason.host_unreachable"));
    // The name of an error there are no words for reads as a launch that failed.
    expect(outcomeText(t, run("r", "failed", { reason: "something_new" }))).toBe(t("tasks.reason.launch_failed"));
  });

  test("a row tells about the latest that started, and of a skipped one only while there is no other", () => {
    const task = (...runs: Run[]) => ({ runs });
    expect(lastRun(task(run("a", "queued"), run("b", "skipped"), run("c", "ok")))?.id).toBe("c");
    expect(lastRun(task(run("a", "queued"), run("b", "skipped")))?.id).toBe("b");
    expect(lastRun(task(run("a", "queued")))).toBeUndefined();
  });

  test("how long it took is whole seconds", () => {
    const took = (finishedAt: string) =>
      runOf("hub", { id: "r", task: "t", trigger: "schedule", state: "ok", planned_at: "2030-01-07T09:00:00Z", started_at: "2030-01-07T09:00:00.000Z", finished_at: finishedAt }).took;
    expect(took("2030-01-07T09:01:59.600Z")).toBe(120);
    expect(took("2030-01-07T09:00:00.400Z")).toBe(0);
  });
});

describe("the dialog", () => {
  test("an automation without a name takes the first words of its message", () => {
    expect(nameFrom("  Check the build, then tell me\nwhat broke")).toBe("Check the build");
    expect(nameFrom("检查依赖更新，能升的升")).toBe("检查依赖更新");
    expect([...nameFrom("x".repeat(80))].length).toBe(24);
    expect(nameFrom("  ")).toBe("");
  });

  test("a single time starts tomorrow in the task's zone, whether or not today's has passed", () => {
    const daily = (time: string) => ({ kind: "daily" as const, time });
    expect(switchKind(daily("09:00"), "once", "UTC", "2030-01-31T08:00:00Z")).toEqual({ kind: "once", at: "2030-02-01T09:00" });
    expect(switchKind(daily("09:00"), "once", "UTC", "2030-01-31T10:00:00Z")).toEqual({ kind: "once", at: "2030-02-01T09:00" });
    // Already the next day there.
    expect(switchKind(daily("09:00"), "once", "Asia/Tokyo", "2030-01-31T16:00:00Z")).toEqual({ kind: "once", at: "2030-02-02T09:00" });
    expect(switchKind({ kind: "every", minutes: 30 }, "daily", "UTC", "2030-01-31T16:00:00Z")).toEqual({ kind: "daily", time: "09:00" });
  });

  test("a rule that is not whole cannot be asked about", () => {
    expect(isRule({ kind: "once", at: "2030-02-01T09:00" })).toBe(true);
    expect(isRule({ kind: "once", at: "T09:00" })).toBe(false);
    expect(isRule({ kind: "weekly", days: [], time: "09:00" })).toBe(false);
    expect(isRule({ kind: "cron", expr: "0 9 * *" })).toBe(false);
    expect(isRule({ kind: "cron", expr: "0 9 * * 1" })).toBe(true);
  });
});

test("an automation keeps its model until another device, agent or model is picked", () => {
  const saved: NewAction = {
    kind: "new",
    agent: "claude",
    machine: "mini",
    project: "p",
    own: false,
    service: "gone",
    config: { model: "retired", effort: "high", mode: "plan" },
    prompt: "x",
    attachments: [],
  };
  const menu = { service: null, model: "newest", effort: "low" };
  const launch: TaskLaunch = { ready: true, left: [], groups: [], choice: menu, label: (_, name) => name, image: true, config: { mode: "plan", model: "newest", effort: "low" } };
  expect(keptModel(launch, saved, saved)).toMatchObject({ choice: { service: "gone", model: "retired", effort: "high" }, config: saved.config });
  for (const action of [
    { ...saved, machine: "mbp" },
    { ...saved, agent: "codex" as const },
    { ...saved, config: { ...saved.config, model: "newest" } },
  ])
    expect(keptModel(launch, action, saved)).toBe(launch);
  // A new one, or one that wrote to a session, has nothing to keep.
  expect(keptModel(launch, saved, undefined)).toBe(launch);
});

test("how its sessions start is saved word for word until something of it is changed", () => {
  const saved: NewAction = { kind: "new", agent: "claude", machine: "mini", project: "p", own: false, config: {}, prompt: "x", attachments: [] };
  const menu = { service: "deepseek", model: "newest", effort: "low" };
  const launch: TaskLaunch = { ready: true, left: [], groups: [], choice: menu, label: (_, name) => name, image: true, config: { mode: "plan", model: "newest", effort: "low" } };
  expect(startOf({ ...saved, prompt: "y", own: true }, launch, saved)).toEqual({ config: {} });
  for (const action of [
    { ...saved, machine: "mbp" },
    { ...saved, agent: "codex" as const },
    { ...saved, config: { mode: "plan" } },
  ])
    expect(startOf(action, launch, saved)).toEqual({ service: "deepseek", config: launch.config });
  expect(startOf(saved, launch, undefined)).toEqual({ service: "deepseek", config: launch.config });
  // Until the menus are here, what is saved stays as it is.
  expect(startOf({ ...saved, machine: "mbp" }, { ...launch, ready: false }, saved)).toEqual({ config: {} });
});

test("a newer first page keeps the older runs read before, unless they no longer meet", () => {
  const before = { runs: [run("c", "ok"), run("b", "ok"), run("a", "ok")], next: "after-a" };
  expect(refreshedRuns(before, { runs: [run("d", "running"), run("c", "ok")], next: "after-c" })).toEqual({
    runs: [run("d", "running"), run("c", "ok"), run("b", "ok"), run("a", "ok")],
    next: "after-a",
  });
  const apart = { runs: [run("f", "ok"), run("e", "ok")], next: "after-e" };
  expect(refreshedRuns(before, apart)).toEqual(apart);
  expect(refreshedRuns(undefined, apart)).toEqual(apart);
});
