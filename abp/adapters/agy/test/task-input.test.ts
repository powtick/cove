import { expect, test } from "bun:test";
import { join } from "node:path";
import { decoderName, type InputContext, type Observation, resolveProfile, type Step } from "@agent-bridge/adapter";
import { blankSession, decodeSnapshot, loadFixture } from "@agent-bridge/conformance";
import { type BackgroundTask, type RawRecord, rawRecordText } from "@agent-bridge/protocol";
import type { ScreenSnapshot } from "@agent-bridge/term";
import { nodeFs } from "../../../tools/fixtures/node-fs.js";
import { agy, input, parseScreen, TESTED_VERSIONS } from "../src/index.js";
import { KILL_TASK_HINT } from "../src/task-input.js";
import { truncatedResult } from "./truncated-result.js";

function recording(name: string) {
  const version = TESTED_VERSIONS.at(-1)!;
  const loaded = loadFixture(nodeFs, join(import.meta.dir, "../../../fixtures/agy", version, name));
  if (!loaded.ok) throw new Error(loaded.error);
  const { raw, screens } = loaded.value;
  const cancelled = raw.filter((r) => r.channel === "hook" && r.label === "PostToolUse" && rawRecordText(r)?.includes("Cron schedule cancelled"));
  const profile = resolveProfile(agy, { form: "terminal", agent_version: version });
  const decode = (records: readonly RawRecord[]): InputContext => {
    const decoder = agy.forms.terminal.decoder({ profile, name: decoderName(agy, "terminal") });
    const { session, interactions } = decodeSnapshot(decoder, blankSession("s", "terminal", { id: "agy", support: "supported" }), records);
    return { session, profile, interactions };
  };
  const before = (index: number) => {
    const context = decode(raw.slice(0, raw.indexOf(cancelled[index]!)));
    const hook = JSON.parse(rawRecordText(cancelled[index]!)!);
    const task = context.session.state.background!.tasks!.find((t) => t.id === `${hook.conversationId}/task-${hook.stepIdx}`)!;
    return { task, context };
  };
  return { raw, decode, before, frame: (label: string) => screens.find((s) => s.name.includes(`-${label}.`))!.screen };
}

const view = (screen: ScreenSnapshot, extra: Partial<Observation> = {}): Observation => ({
  now_ms: 0,
  cancelled: false,
  timed_out: false,
  screen_changed: true,
  screen,
  screen_state: parseScreen(screen),
  ...extra,
});
const key = (step: Step) => (step.type === "do" ? step.actions.map((a) => (a.type === "keys" ? a.keys[0]!.key : a.type)) : step.type);
const identical = recording("schedule-identical");
const parallel = recording("schedule-parallel");
const ready = identical.frame("scheduled");
const command = { ...ready, lines: ["> /tasks", "> /tasks View background tasks"] };
function open(context: InputContext, task: BackgroundTask) {
  const stop = input.background_stop!(context, { task });
  expect(key(stop.step(view(ready)))).toEqual(["type"]);
  expect(key(stop.step(view(command, { screen_state: { input: { ready: true, empty: false, text: "/tasks" } } })))).toEqual(["enter"]);
  return stop;
}

test("a truncated completion leaves only the other command running in /tasks", () => {
  const { raw, decode, frame } = recording("background-stop");
  // Deliver ALPHA's completion without its PostToolUse hook before stopping BETA.
  const launched = raw.slice(0, raw.findIndex((r) => r.label === "Stop") + 1);
  const finished = raw.find((r) => r.channel === "transcript" && rawRecordText(r)?.includes("finished with result:"))!;
  const step = JSON.parse(rawRecordText(finished)!);
  const result = truncatedResult(0);
  step.content = step.content.replace(/Duration:[\s\S]*\nLog:/, `${result}\nLog:`);
  expect(step.content).toContain(result);
  const context = decode([...launched, { ...finished, data: { text: JSON.stringify(step) } }]);
  const task = context.session.state.background!.tasks!.find((t) => t.command?.includes("OUTPUT_BETA"))!;
  const stop = open(context, task);
  const screens = ["picker", "stop-one"].map((name) => {
    const screen = frame(name);
    const lines = screen.lines.map((line) => line.replace(/(OUTPUT_ALPHA\s+)running$/, "$1completed"));
    expect(lines.find((line, i) => line !== screen.lines[i])).toMatch(/OUTPUT_ALPHA\s+completed$/);
    return { ...screen, lines };
  });
  expect([...screens, frame("stopped")].map((screen) => key(stop.step(view(screen))))).toEqual([["k"], ["escape"], "done"]);
  expect(context.session.state.background).toMatchObject({ count: 1, tasks: [{ id: task.id, status: "running" }], ended: [{ status: "completed", duration_ms: 14000 }] });
});

test("the cancellation hook identifies the middle of three rows with identical times and summaries", () => {
  const { task, context } = parallel.before(0);
  expect(task.prompt).toBe("Reply only BERRY");
  const stop = open(context, task);
  const screens = ["picker", "picker", "second", "cancelled", "final"].map(parallel.frame);
  expect(screens.map((s) => key(stop.step(view(s))))).toEqual([["down"], "wait", ["k"], ["escape"], "done"]);
});

test("the newest id is first, including after the middle row completed", () => {
  const { task, context } = parallel.before(1);
  expect(task.prompt).toBe("Reply only CHERRY");
  const stop = open(context, task);
  const screens = ["cancelled", "first", "stopped-first", "final"].map(parallel.frame);
  expect(screens.map((s) => key(stop.step(view(s))))).toEqual([["up"], ["k"], ["escape"], "done"]);
});

test.each([
  ["identical", identical],
  ["parallel", parallel],
] as const)("%s schedules need two distinct cursor moves to reach the last row across a numeric id boundary", (_order, sample) => {
  const { context } = sample.before(0);
  const tasks = context.session.state.background!.tasks!.map((t, i) => ({ ...t, id: `conversation/task-${8 + i}` }));
  context.session.state.background!.tasks = [tasks[1]!, tasks[0]!, tasks[2]!];
  const stop = open(context, tasks[0]!);
  const second = sample.frame("second");
  const lines = [...second.lines];
  const i = lines.findIndex((line) => line.startsWith("> ●"));
  // Only the selection moves. Swapping whole rows also changes the order of their timestamps.
  lines[i] = lines[i]!.replace(/^>/, " ");
  lines[i + 1] = lines[i + 1]!.replace(/^ /, ">");
  expect([sample.frame("picker"), second, second, { ...second, lines }].map((s) => key(stop.step(view(s))))).toEqual([["down"], ["down"], "wait", ["k"]]);
});

test("a missing row, a changed list or an expired lookup closes without killing a neighbour", () => {
  for (const reason of ["missing", "changed", "timeout"]) {
    const { task, context } = identical.before(0);
    const stop = open(context, task);
    const picker = identical.frame("picker");
    if (reason !== "missing") expect(key(stop.step(view(picker)))).toEqual(["down"]);
    const next = reason === "missing" ? parallel.frame("cancelled") : reason === "changed" ? parallel.frame("second") : picker;
    expect(key(stop.step(view(next, { timed_out: reason === "timeout" })))).toEqual(["escape"]);
    expect(stop.step(view(ready))).toMatchObject({ type: "abort", abort: { reason: "invalid_target" } });
  }
});

test.each(["picker", "submitted"])("an unrecognized %s screen with a visible ready input gets one Escape on timeout", (phase) => {
  const { task, context } = identical.before(0);
  const stop = open(context, task);
  const picker = identical.frame("picker");
  if (phase === "submitted") {
    expect(key(stop.step(view(picker)))).toEqual(["down"]);
    expect(key(stop.step(view(identical.frame("second"))))).toEqual(["k"]);
  }
  const unknown = { ...picker, lines: picker.lines.map((line) => line.replace(KILL_TASK_HINT, "k Cancel")) };
  expect(unknown.lines).not.toEqual(picker.lines);
  expect(parseScreen(unknown).input).toMatchObject({ ready: true, empty: true });
  expect(key(stop.step(view(unknown)))).toBe("wait");
  expect(key(stop.step(view(unknown, { timed_out: true, screen_changed: false })))).toEqual(["escape"]);
  expect(key(stop.step(view(unknown)))).toBe("wait");
  expect(stop.step(view(ready))).toMatchObject({ type: "abort", abort: { reason: phase === "picker" ? "invalid_target" : "timed_out" } });
});

test("unrelated native ids or an incomplete snapshot cannot establish schedule order", () => {
  for (const reason of ["scope", "id", "incomplete"]) {
    const { task, context } = identical.before(0);
    const bg = context.session.state.background!;
    if (reason === "incomplete") bg.incomplete = true;
    else bg.tasks![0]!.id = reason === "scope" ? "other/task-2" : "unknown";
    expect(input.background_stop!(context, { task }).step(view(ready))).toMatchObject({ type: "abort", abort: { reason: "invalid_target" } });
  }
});

test("terminate submits /exit while OSC still reports a working schedule and hooks cancel the remaining ids", () => {
  const sample = recording("background-terminate");
  const { task, context } = sample.before(0);
  // The model may issue the three schedules in one response or in separate steps.
  const launches = sample.raw.filter((r) => r.label === "PreToolUse").map((r) => JSON.parse(rawRecordText(r)!).stepIdx as number);
  expect(launches).toHaveLength(3);
  expect(task.id).toEndWith(`/task-${Math.max(...launches)}`);
  const stop = open(context, task);
  expect(["picker", "stop-newest", "closed"].map((name) => key(stop.step(view(sample.frame(name)))))).toEqual([["k"], ["escape"], "done"]);
  const closed = sample.frame("closed");
  const { context: after } = sample.before(1);
  expect(after.session.state.background?.count).toBe(2);
  const exit = input.exit!(after);
  expect(exit.step(view(closed, { status: { state: "working" } as NonNullable<Observation["status"]> }))).toMatchObject({
    type: "do",
    actions: [
      { type: "paste", text: "/exit" },
      { type: "keys", keys: [{ key: "enter" }] },
    ],
  });
});
