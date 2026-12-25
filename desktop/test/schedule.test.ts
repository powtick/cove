import { describe, expect, test } from "bun:test";
import { RuleSchema } from "@cove/backend/ops";
import type { Snapshot } from "../../design/fixtures/attention.js";
import emptyJson from "../../design/fixtures/empty.json";
import sampleJson from "../../design/fixtures/sample.json";
import {
  cancelRun,
  describeCron,
  describeRule,
  duplicateTask,
  folderAt,
  localTime,
  type NewAction,
  nearTime,
  nextRuns,
  parseCron,
  placeText,
  runTask,
  runTime,
  saveTask,
  shortRule,
  type Task,
  targetOf,
} from "../../design/fixtures/schedule.js";
import tasksJson from "../../design/fixtures/tasks.json";
import en from "../../design/strings/en.json";
import { makeT } from "../../design/strings/format.js";
import zh from "../../design/strings/zh.json";
import useCases from "../../design/usecases/schedule-text.json";

const NOW = "2026-12-05T10:30:00Z"; // a Saturday, 18:30 in Shanghai
const SH = "Asia/Shanghai";
const tasks = tasksJson.demo as Task[];
const sample = sampleJson as Snapshot;
const tz = makeT(zh);
const te = makeT(en);

const byId = (id: string) => {
  const task = tasks.find((x) => x.id === id);
  if (!task) throw new Error(`no sample task ${id}`);
  return task;
};
const newAction = (id: string): NewAction => {
  const { action } = byId(id);
  if (action.kind !== "new") throw new Error(`${id} opens no session`);
  return action;
};

describe("where a task works", () => {
  test("a checkout is kept by its project and worktree ids, so a changed branch or path does not lose it", () => {
    const snap = emptyJson as Snapshot;
    const trees = snap.worktrees.map((w) => ({ ...w, id: "tree/one" }));
    const copy = trees.find((w) => w.project === "harbor-copy");
    if (!copy) throw new Error("no second harbor");
    const selected = { ...copy, branch: "feature/one", id: "tree:two", path: "~/other", main: false };
    const both = { ...snap, worktrees: [...trees, selected] };
    const saved = folderAt(both, { machine: "mini", repo: "harbor", project: "harbor-copy", branch: "feature/one" });
    expect(saved).toEqual({ machine: "mini", project: "harbor-copy", worktree_id: "tree:two" });
    const renamed = { ...both, worktrees: [...trees, { ...selected, branch: "feature/changed", path: "~/moved" }] };
    expect(targetOf(renamed, saved)).toMatchObject({ repo: "harbor", project: "harbor-copy", branch: "feature/changed" });

    const task: Task = { ...byId("t1"), runs: [], action: { ...newAction("t1"), ...saved } };
    const started = runTask(renamed, [task], task.id, "r1");
    const session = started.snap.sessions.at(-1);
    expect(session).toMatchObject({ project: "harbor-copy", branch: "feature/changed", task: task.id });
    expect(started.snap.worktrees).toEqual(renamed.worktrees);
    expect(started.tasks[0]?.runs[0]).toMatchObject({ state: "running", session: session?.id });

    // The other harbor's checkout of the same name does not stand in for it.
    const gone = runTask({ ...snap, worktrees: trees }, [task], task.id, "r1");
    expect(gone.snap.sessions).toEqual([]);
    expect(gone.tasks[0]?.runs[0]).toMatchObject({ state: "failed", reason: "workspace_gone" });
  });

  test("a worktree of its own starts from the project, whichever checkout was picked", () => {
    const task: Task = { ...byId("t1"), runs: [], action: { ...newAction("t1"), own: true } };
    const { snap } = runTask(sample, [task], task.id, "r1");
    expect(snap.worktrees.at(-1)?.path).toStartWith("~/.cove/worktrees/harbor/");
  });

  test("a line names the device and the project, and the branch of a checkout that is not the main one", () => {
    expect(placeText(sample, newAction("t1"))).toBe("Mac mini / harbor · chore/deps");
    expect(placeText(sample, { ...newAction("t1"), own: true })).toBe("Mac mini / harbor");
    expect(placeText(sample, { ...newAction("t1"), project: "gone" })).toBeUndefined();
  });
});

describe("running now", () => {
  const run = (task: Task) => runTask(sample, [task], task.id, "r").tasks[0];

  test("over the limit it queues; under it, it starts beside the others", () => {
    const one = run(byId("t2"));
    expect(one?.runs[0]).toMatchObject({ id: "r", state: "queued", by: "manual" });
    expect(one?.queued).toBe(byId("t2").queued + 1);
    const more = run({ ...byId("t2"), parallel: 2 });
    expect(more?.runs[0]).toMatchObject({ state: "running", session: "s03" });
  });

  test("a queued run that is cancelled never ran", () => {
    const [task] = cancelRun([byId("t2")], "t2-r3");
    expect(task?.queued).toBe(1);
    expect(task?.runs[0]).toMatchObject({ id: "t2-r3", state: "skipped", reason: "cancelled" });
    // The one under way is not in the queue.
    expect(cancelRun([byId("t2")], "t2-r1")).toEqual([byId("t2")]);
  });

  test("a device out of reach or a closed session fails it at once and changes nothing else", () => {
    const away: Task = { ...byId("t4"), action: { ...newAction("t4"), machine: "build-02" } };
    const offline = runTask(sample, [away], "t4", "r");
    expect(offline.snap).toBe(sample);
    expect(offline.tasks[0]?.runs[0]).toMatchObject({ state: "failed", reason: "host_unreachable" });
    const closed = run({ ...byId("t2"), runs: [], action: { kind: "send", session: "gone", prompt: "", attachments: [] } });
    expect(closed?.runs[0]).toMatchObject({ state: "failed", reason: "session_closed" });
  });
});

describe("when a rule runs", () => {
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
    expect(nextRuns({ kind: "every", minutes: 15 }, SH, NOW)).toEqual(["2026-12-05T10:45:00.000Z", "2026-12-05T11:00:00.000Z", "2026-12-05T11:15:00.000Z"]);
    expect(nextRuns({ kind: "every", minutes: 360 }, SH, NOW, 2)).toEqual(["2026-12-05T16:00:00.000Z", "2026-12-05T22:00:00.000Z"]);
  });

  test("once: only while it is still ahead, in the task's zone", () => {
    expect(nextRuns({ kind: "once", at: "2026-12-08T10:00" }, SH, NOW)).toEqual(["2026-12-08T02:00:00.000Z"]);
    expect(nextRuns({ kind: "once", at: "2026-12-01T10:00" }, SH, NOW)).toEqual([]);
    expect(localTime("2026-12-08T02:00:00Z", SH)).toBe("2026-12-08T10:00");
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
});

describe("design/usecases/schedule-text.json", () => {
  for (const { id, input, expected } of useCases.cases) {
    test(id, () => {
      const rule = RuleSchema.parse(input.rule);
      const { timezone, local_timezone: local } = input;
      expect({ zh: describeRule(rule, timezone, tz, local), en: describeRule(rule, timezone, te, local) }).toEqual(expected.detail);
      expect({ zh: shortRule(rule, tz), en: shortRule(rule, te) }).toEqual(expected.compact);
    });
  }
});

describe("how a time reads", () => {
  test("a run time has its weekday and date", () => {
    expect(runTime("2026-12-07T01:00:00Z", SH, tz)).toBe("12月7日 周一 09:00");
    expect(runTime("2026-12-07T01:00:00Z", SH, te)).toBe("Mon, Dec 7, 09:00");
  });

  test("next to now: the day by name, then its weekday, then the date", () => {
    const near = (iso: string) => nearTime(iso, NOW, SH, tz);
    expect(near("2026-12-05T01:00:00Z")).toBe("今天 09:00");
    expect(near("2026-12-05T17:00:00Z")).toBe("明天 01:00");
    expect(near("2026-12-04T01:00:00Z")).toBe("昨天 09:00");
    expect(near("2026-12-09T01:00:00Z")).toBe("周三 09:00");
    expect(near("2026-12-12T01:00:00Z")).toBe("12/12 09:00");
    expect(nearTime("2026-11-20T01:00:00Z", NOW, SH, te)).toBe("Nov 20, 09:00");
  });

  test("an agent's own cron is put in words only when a sentence says it exactly", () => {
    expect(describeCron("0 9 * * 1-5", SH, tz)).toBe("每个工作日 09:00（Asia/Shanghai）");
    expect(describeCron("0 9 1 * *", SH, tz)).toBeUndefined();
    expect(describeRule({ kind: "cron", expr: "nope" }, SH, tz)).toBe("时间格式无效");
  });
});

describe("the list", () => {
  test("a copy stands after the original, paused, with nothing run", () => {
    const next = duplicateTask(tasks, "t2", "t9");
    const at = next.findIndex((x) => x.id === "t2");
    expect(next[at + 1]).toMatchObject({ id: "t9", name: byId("t2").name, paused: true, runs: [], queued: 0 });
    expect(next).toHaveLength(tasks.length + 1);
  });

  test("saving keeps an automation's place; a new one goes last", () => {
    const renamed = saveTask(tasks, { ...byId("t2"), name: "x" });
    expect(renamed.findIndex((x) => x.name === "x")).toBe(tasks.findIndex((x) => x.id === "t2"));
    expect(saveTask(tasks, { ...byId("t2"), id: "t9" }).at(-1)?.id).toBe("t9");
  });
});
