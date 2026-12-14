import { describe, expect, test } from "bun:test";
import type { Snapshot } from "../../design/fixtures/attention.js";
import emptyJson from "../../design/fixtures/empty.json";
import sampleJson from "../../design/fixtures/sample.json";
import {
  describeRule,
  duplicateTask,
  lastResult,
  nextRuns,
  parseCron,
  runMachine,
  runNow,
  runTask,
  runTime,
  saveTask,
  setPaused,
  type Task,
  taskFolderKey,
  taskFolders,
  unseenFailures,
} from "../../design/fixtures/schedule.js";
import tasksJson from "../../design/fixtures/tasks.json";
import en from "../../design/strings/en.json";
import { makeT } from "../../design/strings/format.js";
import zh from "../../design/strings/zh.json";

const NOW = "2026-12-05T10:30:00Z"; // a Saturday, 18:30 in Shanghai
const SH = "Asia/Shanghai";
const tasks = tasksJson.demo as Task[];
const tz = makeT(zh);
const te = makeT(en);
const you = { kind: "you", device: "MacBook Pro" } as const;

describe("schedule", () => {
  test("a scheduled checkout follows project and worktree ids across a rename", () => {
    const snap = emptyJson as Snapshot;
    const trees = snap.worktrees.map((w) => ({ ...w, id: "tree/one" }));
    const copy = trees.find((w) => w.project === "harbor-copy")!;
    const selected = { ...copy, branch: "feature/one", id: "tree:two", path: "~/other", main: false };
    const both = { ...snap, worktrees: [...trees, selected] };
    const rows = taskFolders(both, "mini");
    expect(rows.map((row) => row.label)).toEqual(["harbor", "harbor", "harbor · feature/one"]);
    expect(new Set(rows.map((row) => row.key)).size).toBe(3);
    const saved = rows[2]!.target;
    expect(saved).toMatchObject({ project: "harbor-copy", worktree_id: selected.id });
    const renamed = { ...both, worktrees: [...trees, { ...selected, branch: "feature/changed", path: "~/moved" }] };
    expect(taskFolders(renamed, "mini").find((row) => row.key === taskFolderKey(saved))?.label).toBe("harbor · feature/changed");
    const task = tasks[0]!;
    if (task.action.kind !== "new") throw new Error("missing new-session task");
    const action = { ...task.action, ...saved };
    const run = (snap: Snapshot, target = action) => runTask(snap, [task], { ...task, action: target, runs: [] }, tz);
    const started = run(renamed);
    const session = started.snap.sessions.at(-1);
    expect(session).toMatchObject({ project: "harbor-copy", branch: "feature/changed", task: task.id });
    expect(started.snap.worktrees).toEqual(renamed.worktrees);
    expect(started.tasks[0]?.runs[0]).toMatchObject({ result: "running", session: session?.id });
    const removed = run({ ...snap, worktrees: trees });
    expect(removed.snap.sessions).toEqual([]);
    expect(removed.tasks[0]?.runs[0]).toMatchObject({ result: "failed", reason: tz("tasks.folderMissing") });
    const fresh = run(renamed, { ...action, worktree: "new" });
    expect(fresh.snap.sessions.at(-1)?.project).toBe("harbor-copy");
    expect(fresh.snap.worktrees.at(-1)?.path).toStartWith("~/.cove/worktrees/harbor-copy/");
  });

  test("run now leaves busy or offline destinations alone, and can still send to a session", () => {
    const snap = sampleJson as Snapshot;
    const byId = (id: string) => tasks.find((x) => x.id === id)!;
    const busy = byId("t2");
    const skipped = runTask(snap, tasks, busy, tz);
    expect(skipped.snap).toBe(snap);
    expect(skipped.tasks.find((t) => t.id === busy.id)?.runs[0]?.result).toBe("skipped");
    const failed = runTask(snap, tasks, byId("t4"), tz);
    expect(failed.snap).toBe(snap);
    expect(failed.tasks.find((t) => t.id === "t4")?.runs[0]).toMatchObject({ result: "failed", reason: tz("conn.deviceOffline") });
    const ready = { ...busy, runs: [] };
    const sent = runTask(snap, [ready], ready, tz);
    expect(sent.tasks[0]?.runs[0]).toMatchObject({ result: "running", session: "s03" });
    expect(sent.snap.sessions.find((s) => s.id === "s03")?.phase).toBe("running");
  });

  test("weekdays skip the weekend", () => {
    expect(nextRuns({ kind: "weekdays", time: "09:00" }, SH, NOW)).toEqual(["2026-12-07T01:00:00.000Z", "2026-12-08T01:00:00.000Z", "2026-12-09T01:00:00.000Z"]);
  });

  test("daily later today, then the next days", () => {
    expect(nextRuns({ kind: "daily", time: "20:00" }, SH, NOW)).toEqual(["2026-12-05T12:00:00.000Z", "2026-12-06T12:00:00.000Z", "2026-12-07T12:00:00.000Z"]);
  });

  test("weekly on chosen days", () => {
    expect(nextRuns({ kind: "weekly", days: [1, 3], time: "08:30" }, SH, NOW, 2)).toEqual(["2026-12-07T00:30:00.000Z", "2026-12-09T00:30:00.000Z"]);
  });

  test("every N minutes and hours, on the clock", () => {
    expect(nextRuns({ kind: "every", n: 15, unit: "minute" }, SH, NOW)).toEqual(["2026-12-05T10:45:00.000Z", "2026-12-05T11:00:00.000Z", "2026-12-05T11:15:00.000Z"]);
    expect(nextRuns({ kind: "every", n: 6, unit: "hour" }, SH, NOW, 2)).toEqual(["2026-12-05T16:00:00.000Z", "2026-12-05T22:00:00.000Z"]);
  });

  test("once: only while it is still ahead", () => {
    expect(nextRuns({ kind: "once", at: "2026-12-08T02:00:00Z" }, SH, NOW)).toEqual(["2026-12-08T02:00:00.000Z"]);
    expect(nextRuns({ kind: "once", at: "2026-12-01T02:00:00Z" }, SH, NOW)).toEqual([]);
  });

  test("cron: ranges, steps, and either day field", () => {
    expect(parseCron("*/20 9-10 * * 1-5")?.minutes).toEqual([0, 20, 40]);
    expect(parseCron("61 * * * *")).toBeNull();
    expect(parseCron("* * *")).toBeNull();
    // the 1st of the month or a Monday
    expect(nextRuns({ kind: "cron", expr: "0 9 1 * 1" }, SH, NOW, 2)).toEqual(["2026-12-07T01:00:00.000Z", "2026-12-14T01:00:00.000Z"]);
  });

  test("daylight saving: the clock time stays, the instant moves", () => {
    const [a, b] = nextRuns({ kind: "daily", time: "09:00" }, "America/New_York", "2027-03-13T12:00:00Z", 2);
    expect(a).toBe("2027-03-13T14:00:00.000Z");
    expect(b).toBe("2027-03-14T13:00:00.000Z");
  });

  test("one sentence per rule, in both languages", () => {
    expect(describeRule({ kind: "weekdays", time: "09:00" }, SH, tz, "zh")).toBe("每个工作日 09:00（Asia/Shanghai）");
    expect(describeRule({ kind: "weekly", days: [0, 1, 5], time: "17:00" }, SH, tz, "zh")).toBe("每周一、五、日 17:00（Asia/Shanghai）");
    expect(describeRule({ kind: "weekly", days: [6], time: "17:00" }, SH, te, "en")).toBe("Every Sat at 17:00 (Asia/Shanghai)");
    expect(describeRule({ kind: "every", n: 30, unit: "minute" }, SH, tz, "zh")).toBe("每 30 分钟");
    expect(describeRule({ kind: "cron", expr: "nope" }, SH, tz, "zh")).toBe("时间格式无效");
    expect(runTime("2026-12-07T01:00:00Z", SH, "zh")).toBe("12月7日 周一 09:00");
    expect(runTime("2026-12-07T01:00:00Z", SH, "en")).toBe("Mon, Dec 7, 09:00");
  });

  test("run now: skipped while the last run is still going", () => {
    const busy = runNow(tasks, "t2", NOW);
    expect(busy.run?.result).toBe("skipped");
    const free = runNow(tasks, "t1", NOW, "n99");
    expect(free.run).toEqual({ at: NOW, result: "running", session: "n99" });
    expect(lastResult(free.tasks.find((x) => x.id === "t1")!)).toBe("running");
  });

  test("a run goes to the task's device, or to the one its session is on", () => {
    const snap = sampleJson as Snapshot;
    const byId = (id: string) => tasks.find((x) => x.id === id)!;
    expect(runMachine(snap, byId("t1"))).toBe("mini"); // a new session on its own device
    expect(runMachine(snap, byId("t2"))).toBe("mini"); // a message to s03, which is on the Mac mini
    expect(runMachine(snap, { ...byId("t2"), action: { kind: "send", session: "gone", prompt: "" } })).toBeUndefined();
  });

  test("duplicate: right after the original, paused, no runs", () => {
    const next = duplicateTask(tasks, "t1", "t9", "copy", you, NOW);
    const i = next.findIndex((x) => x.id === "t1");
    expect(next[i + 1]).toMatchObject({ id: "t9", name: "copy", paused: true, runs: [] });
    expect(next[i + 1]!.changed).toBeUndefined();
  });

  test("pause and save record who changed it", () => {
    const paused = setPaused(tasks, "t1", true, you, NOW).find((x) => x.id === "t1")!;
    expect(paused.paused).toBe(true);
    expect(paused.changed).toEqual({ by: you, at: NOW });
    const added = saveTask(tasks, { ...tasks[0]!, id: "t10", name: "new" }, you, NOW);
    expect(added.at(-1)).toMatchObject({ id: "t10", runs: [], created: { by: you, at: NOW } });
  });
});

describe("unseen failures", () => {
  test("a task whose last run failed counts until its page has shown that run", () => {
    const ids = (seen: Record<string, string>) => unseenFailures(tasks, seen).map((x) => x.id);
    expect(ids({})).toEqual(["t6", "t4"]);
    const t6 = tasks.find((x) => x.id === "t6")!;
    expect(ids({ t6: t6.runs[0]!.at })).toEqual(["t4"]);
    // A later failure is news again.
    const again = runNow(tasks, "t6", NOW).tasks.map((x) => (x.id === "t6" ? { ...x, runs: [{ ...x.runs[0]!, result: "failed" as const }, ...x.runs.slice(1)] } : x));
    expect(unseenFailures(again, { t6: t6.runs[0]!.at }).map((x) => x.id)).toEqual(["t6", "t4"]);
  });

  test("an older failure under a later success does not count", () => {
    expect(unseenFailures(tasks, {}).some((x) => x.id === "t1")).toBe(false);
  });
});
