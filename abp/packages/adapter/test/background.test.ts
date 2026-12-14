import { expect, test } from "bun:test";
import { MAX_ENDED_TASKS, timestampFromMillis } from "@agent-bridge/protocol";
import { BackgroundWork, backgroundOf, DecoderCore, menuKey } from "../src/index.js";

test("no background state without active or ended work", () => {
  expect(backgroundOf(new Map())).toBeUndefined();
});

test("partial observations and foreground changes keep work until an explicit end", () => {
  const core = new DecoderCore("example", "1");
  core.work.start("one", { kind: "shell", command: "first", tool_call: "call" });
  core.work.start("two", { kind: "shell", command: "second" });
  core.working("hook", "turn");
  const before = core.state.background;
  core.work.start("one", { kind: "shell", label: "first command" });
  core.waiting("permission", "hook", "turn");
  expect(core.state.background).toMatchObject({ count: 2, tasks: [{ command: "first", label: "first command" }, { command: "second" }] });
  core.idle("hook");
  core.begin();
  core.work.end("one", "failed", timestampFromMillis(2), { exit_code: 3 });
  const out = core.finish(2);
  expect(out.events).toHaveLength(1);
  expect(core.state).toMatchObject({ activity: "idle", background: { count: 1, ended: [{ id: "one", tool_call: "call", status: "failed", exit_code: 3 }] } });
  expect(before).toMatchObject({ count: 2 });
  expect(before?.tasks?.[0]?.label).toBeUndefined();
  core.dropTurns(new Set(["turn"]));
  core.finish(2);
  expect(core.state.background?.ended).toBeUndefined();
});

test("out-of-order completions retain the newest ids once and explicit restarts remove the old result", () => {
  const work = new BackgroundWork();
  for (let i = MAX_ENDED_TASKS; i >= 0; i--) {
    const id = String(i);
    work.start(id, { kind: "subagent" });
    expect(work.end(id, "completed", timestampFromMillis(i))).toBe(true);
    expect(work.end(id, "cancelled", timestampFromMillis(i + 9))).toBe(false);
  }
  const saved = work.snapshot().background!;
  expect(saved.ended?.map((t) => t.id)).toEqual(Array.from({ length: MAX_ENDED_TASKS }, (_, i) => String(MAX_ENDED_TASKS - i)));
  work.start("2", { kind: "subagent" });
  expect(work.snapshot().background?.count).toBe(0);
  work.restart("2", { kind: "subagent" });
  expect(work.snapshot().background?.tasks).toEqual([{ id: "2", kind: "subagent", status: "running" }]);
  expect(work.snapshot().background?.ended?.some((t) => t.id === "2")).toBe(false);
  expect(saved.ended).toHaveLength(MAX_ENDED_TASKS);
});

test("menu navigation requires exactly one target and one selected row", () => {
  const row = { target: true, selected: false };
  const other = { target: false, selected: true };
  expect(menuKey([other, row], "x")).toBe("down");
  expect(menuKey([row, other], "x")).toBe("up");
  expect(menuKey([other, row, row], "x")).toBeUndefined();
  expect(menuKey([row, other, other], "x")).toBeUndefined();
  expect(menuKey([row], "x")).toBeUndefined();
});

test("only a complete native order can reorder active tasks without changing previous snapshots", () => {
  const work = new BackgroundWork({ requireOrder: true });
  work.start("a", { kind: "shell" });
  work.start("b", { kind: "monitor" });
  const initial = work.snapshot();
  expect(initial.background!.unordered).toBe(true);
  expect(initial.background!.incomplete).toBeUndefined();
  for (const ids of [["b"], ["b", "b"], ["b", "unknown"]]) {
    work.order(ids);
    expect(work.snapshot()).toBe(initial);
  }
  work.order(["b", "a"]);
  expect(work.snapshot().background!.unordered).toBeUndefined();
  expect(work.snapshot().background!.tasks!.map((t) => t.id)).toEqual(["b", "a"]);
  expect(initial.background!.tasks!.map((t) => t.id)).toEqual(["a", "b"]);
  expect(initial.background!.unordered).toBe(true);
});

test("order evidence and missing tasks change independently", () => {
  const work = new BackgroundWork({ requireOrder: true, incomplete: true });
  work.start("a", { kind: "shell" });
  work.start("b", { kind: "shell" });
  expect(work.snapshot().background).toMatchObject({ incomplete: true, unordered: true });
  work.order(["a", "b"]);
  expect(work.snapshot().background!.unordered).toBeUndefined();
  expect(work.snapshot().background!.incomplete).toBe(true);
  work.order(["b"]);
  expect(work.snapshot().background!.unordered).toBe(true);
  work.end("a", "completed", timestampFromMillis(1));
  expect(work.snapshot().background!.unordered).toBeUndefined();
  expect(work.snapshot().background!.incomplete).toBe(true);
});

test("a late cancellation only refines a failed result and preserves its place and exit data", () => {
  const work = new BackgroundWork();
  for (const id of ["a", "b"]) work.start(id, { kind: "shell" });
  work.end("a", "failed", timestampFromMillis(1), { exit_code: 1 });
  work.end("b", "completed", timestampFromMillis(2));
  const before = work.snapshot();
  work.confirmCancellation("b");
  work.confirmCancellation("a");
  expect(work.snapshot().background!.ended).toMatchObject([
    { id: "b", status: "completed" },
    { id: "a", status: "cancelled", exit_code: 1, ended_at: timestampFromMillis(1) },
  ]);
  expect(before.background!.ended![1]!.status).toBe("failed");
});
