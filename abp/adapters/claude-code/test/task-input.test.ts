import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { decoderName, type InputContext, type Observation, resolveProfile, type Step } from "@agent-bridge/adapter";
import { blankSession, decodeSnapshot, loadFixture } from "@agent-bridge/conformance";
import { type BackgroundTask, rawRecordText, type SubagentInfo } from "@agent-bridge/protocol";
import { type ScreenSnapshot, ScreenSnapshotSchema } from "@agent-bridge/term";
import { nodeFs } from "../../../tools/fixtures/node-fs.js";
import { claudeCode, input, parseScreen, TESTED_VERSIONS } from "../src/index.js";

const fixtures = join(import.meta.dir, "../../../fixtures/claude-code", TESTED_VERSIONS.at(-1)!);
const frames = readFileSync(join(fixtures, "subagent-message/bridge.jsonl"), "utf8")
  .trim()
  .split("\n")
  .flatMap((line) => {
    const entry = JSON.parse(line) as { type: string; snapshot: ScreenSnapshot };
    return entry.type === "screen" ? [entry.snapshot] : [];
  });
const first = frames.findIndex((s) => s.lines.some((l) => l.includes("View and manage this session's background work")));
const [ready, command, detail, child, draft] = frames.slice(first - 1, first + 4) as [ScreenSnapshot, ScreenSnapshot, ScreenSnapshot, ScreenSnapshot, ScreenSnapshot];
const observed = (screen: ScreenSnapshot, extra: Partial<Observation> = {}): Observation => ({
  now_ms: 0,
  cancelled: false,
  timed_out: false,
  screen_changed: true,
  screen,
  screen_state: parseScreen(screen),
  ...extra,
});
const changed = (screen: ScreenSnapshot, from: string, to: string) => ({ ...screen, lines: screen.lines.map((l) => l.replace(from, to)) });
const key = (step: Step) => (step.type === "do" ? step.actions.map((a) => (a.type === "keys" ? a.keys[0]?.key : a.type)) : step.type);
const chosen: SubagentInfo = { id: "chosen", name: "Orchard", type: "general-purpose", status: "running" };
const context = (subagents = [chosen]): InputContext => ({ session: { state: { subagents } } }) as unknown as InputContext;
const message = (ctx = context(), text = "After this command, reply QUEUED-RESULT.") => input.agent_message!(ctx, { agent: "chosen", text });

test("an indexed child with no unique top-level title is rejected before any writes", () => {
  for (const children of [[chosen, { ...chosen, id: "other" }], [{ id: chosen.id }], [{ ...chosen, parent: "outer", depth: 2 }]]) {
    expect(message(context(children)).step(observed(ready))).toMatchObject({ type: "abort", abort: { reason: "invalid_target" } });
  }
  expect(message(context([])).step(observed(ready))).toMatchObject({ type: "abort", abort: { reason: "unknown_subagent" } });
});

test("a title that becomes ambiguous in the picker blocks the message", () => {
  const send = message();
  expect([ready, command].map((s) => key(send.step(observed(s))))).toEqual([["type"], ["enter"]]);
  const picker = { ...ready, lines: ["Background", "❯ ⏺ Orchard running", "⏺ Orchard running", "Enter to view"] };
  expect(send.step(observed(picker))).toMatchObject({ type: "abort", abort: { reason: "invalid_target" } });
});

const recorded = (scenario: string, name: string) => ScreenSnapshotSchema.parse(JSON.parse(readFileSync(join(fixtures, scenario, "screens", `${name}.json`), "utf8")));
function launch(scenario: string, index: number) {
  const loaded = loadFixture(nodeFs, join(fixtures, scenario));
  if (!loaded.ok) throw new Error(loaded.error);
  const { raw } = loaded.value;
  const stop = raw.find((r) => r.label === "Stop")!;
  const ids = JSON.parse(rawRecordText(stop)!).background_tasks.map((t: BackgroundTask) => t.id);
  const profile = resolveProfile(claudeCode, { form: "terminal", agent_version: TESTED_VERSIONS.at(-1)! });
  const decoder = claudeCode.forms.terminal.decoder({ profile, name: decoderName(claudeCode, "terminal") });
  const { session } = decodeSnapshot(decoder, blankSession("s", "terminal", { id: "claude-code", support: "supported" }), raw.slice(0, raw.indexOf(stop) + 1));
  const tasks = session.state.background!.tasks!;
  expect(tasks.map((t) => t.id)).toEqual(ids);
  const task = tasks[index]!;
  const context = { session, profile } as InputContext;
  return { raw, task, tasks, context, strategy: input.background_stop!(context, { task }) };
}

test("parallel launch receipts alone cannot establish the picker order", () => {
  const {
    raw,
    context: { profile, session: ordered },
  } = launch("background-terminate", 0);
  const decoder = claudeCode.forms.terminal.decoder({ profile, name: decoderName(claudeCode, "terminal") });
  const { session } = decodeSnapshot(
    decoder,
    blankSession("s", "terminal", { id: "claude-code", support: "supported" }),
    raw.slice(
      0,
      raw.findIndex((r) => r.label === "Stop"),
    ),
  );
  const { tasks, incomplete, unordered } = session.state.background!;
  expect(tasks).toHaveLength(3);
  expect(incomplete).toBeUndefined();
  expect(unordered).toBe(true);
  expect(input.background_stop!({ session, profile } as InputContext, { task: tasks![0]! }).step(observed(ready))).toMatchObject({ type: "abort", abort: { reason: "invalid_target" } });
  expect(ordered.state.background!.unordered).toBeUndefined();
});

test.each(["unordered", "incomplete"])("a list that becomes %s during navigation blocks the stop even when the ids match", (flag) => {
  const { strategy, context } = launch("background-truncated", 1);
  const picker = recorded("background-truncated", "003-picker");
  expect([ready, command, picker].map((s) => key(strategy.step(observed(s))))).toEqual([["type"], ["enter"], ["down"]]);
  const state = { ...context.session.state, background: { ...context.session.state.background, [flag]: true } };
  const row = recorded("background-truncated", "004-second");
  expect(key(strategy.step(observed(row, { events: [{ type: "session_updated", patch: { state } }] })))).toEqual(["escape"]);
  expect(strategy.step(observed(ready))).toMatchObject({ type: "abort", abort: { reason: "invalid_target" } });
});

const withTaskMarker = (screen: ScreenSnapshot, marker: string) => ({
  ...screen,
  lines: screen.lines.map((line) => line.replace(/^(\s*(?:❯ )?)[⏺●] /, `$1${marker} `)),
});

test.each(["⏺", "●"])("stopping the last running row (%s) can move the selection to history", (marker) => {
  const { strategy: stop } = launch("background-stop", 0);
  const picker = withTaskMarker(recorded("background-stop", "003-picker"), marker);
  // Move the cursor to the older shell. When that row disappears the cursor lands on history.
  const last = changed(changed(picker, `❯ ${marker} cat signal-b`, `${marker} cat signal-b`), `${marker} cat signal-a`, `❯ ${marker} cat signal-a`);
  const remaining = changed(withTaskMarker(recorded("background-stop", "004-stop-one"), marker), `❯ ${marker} cat signal-a; echo OUTPUT_ALPHA`, `${marker} cat signal-b; echo OUTPUT_BETA`);
  const history = changed(remaining, "Earlier in this session", "❯ Earlier in this session");
  expect([ready, command, picker, last].map((s) => key(stop.step(observed(s))))).toEqual([["type"], ["enter"], ["down"], ["x"]]);
  expect(key(stop.step(observed(last)))).toBe("wait");
  expect(key(stop.step(observed(history)))).toEqual(["escape"]);
  expect(key(stop.step(observed(ready)))).toBe("done");
});

// The two-shell picker seen on 2.1.346, with paths shortened.
const shellRow = "⏺ sed -n 225,250p docs/releasing.md; find ~ -maxdep…   running";
const hints = "↑/↓ to navigate · x to stop · enter to view · esc to close";
const picker = {
  ...ready,
  lines: ["❯ /tasks", "Background update waiting while this panel is open", "  Background", "  2 shells", "  ❯ ⏺ W=/path/to/scripts/wa…   running", `    ${shellRow}`, hints],
};

test("the 2.1.346 lowercase task picker stops the newest shell and closes", () => {
  const { strategy } = launch("background-stop", 1);
  const stopped = { ...picker, lines: ["❯ /tasks", "Background", "1 shell", `❯ ${shellRow}`, hints] };
  expect([ready, command, picker, stopped, ready].map((s) => key(strategy.step(observed(s))))).toEqual([["type"], ["enter"], ["x"], ["escape"], "done"]);
});

test.each(["picker", "submitted"])("an unrecognized %s screen on timeout gets one Escape before the stop fails", (phase) => {
  const { strategy } = launch("background-stop", 1);
  expect([ready, command].map((s) => key(strategy.step(observed(s))))).toEqual([["type"], ["enter"]]);
  if (phase === "submitted") expect(key(strategy.step(observed(recorded("background-stop", "003-picker"))))).toEqual(["x"]);
  const unknown = { ...picker, lines: picker.lines.slice(0, -1) };
  expect(key(strategy.step(observed(unknown)))).toBe("wait");
  expect(key(strategy.step(observed(unknown, { screen_changed: false, timed_out: true })))).toEqual(["escape"]);
  expect(key(strategy.step(observed(unknown)))).toBe("wait");
  expect(strategy.step(observed(ready))).toMatchObject({ type: "abort", abort: { reason: phase === "picker" ? "invalid_target" : "timed_out" } });
});

test("a stop cannot dismiss an existing panel, a new dialog or the foreground prompt", () => {
  expect(key(launch("background-stop", 1).strategy.step(observed(picker)))).toBe("abort");
  for (const next of [
    observed(ready, { timed_out: true }),
    observed(picker, { cancelled: true }),
    observed(picker, { local_active: true }),
    observed(recorded("permission-allow", "002-dialog")),
    observed(picker, { screen_state: { blocker: { kind: "auth", text: "Sign in" } } }),
  ]) {
    const { strategy } = launch("background-stop", 1);
    expect([ready, command].map((s) => key(strategy.step(observed(s))))).toEqual([["type"], ["enter"]]);
    expect(key(strategy.step(next))).toBe("abort");
  }
});

test("child navigation ignores hint case and checks the exact name", () => {
  const send = message();
  const list = { ...ready, lines: ["Background", "❯ ⏺ orchard running", "⏺ Orchard running", hints] };
  const selected = { ...list, lines: ["Background", "⏺ orchard running", "❯ ⏺ Orchard running", hints] };
  const target = { ...detail, lines: detail.lines.map((l) => (l.includes("← to go back") ? l.toUpperCase() : l)) };
  expect([ready, command, list, selected, target].map((s) => key(send.step(observed(s))))).toEqual([["type"], ["enter"], ["down"], ["enter"], ["f"]]);
});

test("lowercase task hints still guard parent input on a history row", () => {
  const history = { ...ready, lines: ["Background", "❯ ✔ Finished done", "↑/↓ to navigate · enter to view · esc to close"] };
  const prompt = input.prompt!(context(), { input_id: "one", text: "parent", parts: [{ type: "text", text: "parent" }] });
  expect(key(prompt.step(observed(history)))).toBe("abort");
});

test.each([
  ["background-id-probe", 1, ["004-picker", "005-second", "006-stop-second", "007-final"], [["down"], ["x"], ["escape"], "done"]],
  ["background-truncated", 1, ["003-picker", "004-second", "005-stop-one", "006-closed"], [["down"], ["x"], ["escape"], "done"]],
  ["background-terminate", 2, ["003-picker", "004-stop-newest", "005-closed"], [["x"], ["escape"], "done"]],
] satisfies [string, number, string[], (string[] | "done")[]][])("the launch id selects the exact %s shell without opening a detail", (scenario, index, frames, expected) => {
  const { raw, task, tasks, strategy } = launch(scenario, index);
  const killed = raw.find((r) => r.channel === "transcript" && rawRecordText(r)?.includes("<status>killed"))!;
  expect(rawRecordText(killed)).toContain(`<task-id>${task.id}</task-id>`);
  if (scenario === "background-terminate") {
    expect(new Set(tasks.map((t) => t.command)).size).toBe(1);
  }
  expect([ready, command, ...frames.map((name) => recorded(scenario, name))].map((s) => key(strategy.step(observed(s))))).toEqual([["type"], ["enter"], ...expected]);
});

test("the Stop snapshot orders three identical shells despite reversed launch receipts", () => {
  const {
    raw,
    tasks,
    context: { profile },
  } = launch("background-terminate", 2);
  // Replay the recorded receipts newest first even when this run delivered them in launch order.
  const stop = raw.findIndex((r) => r.label === "Stop");
  const receipts = raw.filter((r) => r.label === "PostToolUse");
  const ordered = tasks.map((t) => receipts.find((r) => JSON.parse(rawRecordText(r)!).tool_response.backgroundTaskId === t.id)!);
  const reordered = raw.slice(0, stop + 1).map((r) => (r.label === "PostToolUse" ? { ...r, data: ordered.pop()!.data } : r));
  const decoder = claudeCode.forms.terminal.decoder({ profile, name: decoderName(claudeCode, "terminal") });
  const { session } = decodeSnapshot(decoder, blankSession("s", "terminal", { id: "claude-code", support: "supported" }), reordered);
  expect(session.state.background!.tasks!.map((t) => t.id)).toEqual(tasks.map((t) => t.id));
});

test("a partial or changed picker, a replaced id and a stalled cursor close without stopping another row", () => {
  const sample = (name: string) => recorded("background-truncated", name);
  for (const why of ["missing", "changed", "replaced", "reordered", "timeout"]) {
    const { strategy, context, tasks } = launch("background-truncated", 1);
    const picker = sample("003-picker");
    expect([ready, command].map((s) => key(strategy.step(observed(s))))).toEqual([["type"], ["enter"]]);
    if (why !== "missing") expect(key(strategy.step(observed(picker)))).toEqual(["down"]);
    const second = sample("004-second");
    const view = why === "missing" ? recorded("background-terminate", "004-stop-newest") : why === "changed" ? changed(second, "mkdir", "changed") : second;
    const state = { ...context.session.state, background: { tasks: why === "reordered" ? [...tasks].reverse() : [{ ...tasks[0]!, id: "new" }, ...tasks.slice(1)] } };
    expect(key(strategy.step(observed(view, { timed_out: why === "timeout", events: why === "replaced" || why === "reordered" ? [{ type: "session_updated", patch: { state } }] : [] })))).toEqual([
      "escape",
    ]);
    expect(strategy.step(observed(sample("006-closed")))).toMatchObject({ type: "abort", abort: { reason: "invalid_target" } });
  }
});

const childTask: BackgroundTask = { id: chosen.id, kind: "subagent", status: "running" };
const childActivity: Partial<Observation> = {
  events: [
    {
      type: "session_updated",
      patch: { state: { presence: "live", activity: "working", since: "2026-12-13T00:00:00.000Z", fresh: true, subagents: [{ ...chosen, last_activity_at: "2026-12-13T00:00:01.000Z" }] } },
    },
  ],
};

test.each(["command", "detail"])("activity during the %s step keeps a sole child indexed only in subagents stoppable", (phase) => {
  const stop = input.background_stop!(context(), { task: childTask });
  expect(key(stop.step(observed(ready)))).toEqual(["type"]);
  expect(key(stop.step(observed(command, phase === "command" ? childActivity : {})))).toEqual(["enter"]);
  expect(key(stop.step(observed(recorded("subagent-stop", "003-picker"), phase === "detail" ? childActivity : {})))).toEqual(["x"]);
  expect(key(stop.step(observed(ready)))).toBe("done");
});

test("losing an existing background list invalidates even a sole child", () => {
  const ctx = context();
  ctx.session.state.background = { count: 1, tasks: [childTask] };
  const stop = input.background_stop!(ctx, { task: childTask });
  expect([ready, command].map((s) => key(stop.step(observed(s))))).toEqual([["type"], ["enter"]]);
  expect(key(stop.step(observed(recorded("subagent-stop", "003-picker"), childActivity)))).toEqual(["escape"]);
  expect(stop.step(observed(ready))).toMatchObject({ type: "abort", abort: { reason: "invalid_target" } });
});

test.each(["← to go back · x to stop · Enter/Space to close · Esc to close", "← to go back · x to stop · enter/space to close · esc to close", "← TO GO BACK · X TO STOP · ENTER/SPACE TO CLOSE"])(
  "a sole running shell accepts x with the detail hints %s",
  (footer) => {
    const task: BackgroundTask = { id: "one", kind: "shell", status: "running" };
    const ctx = context([]);
    ctx.session.state.background = { count: 1, tasks: [task] };
    const stop = input.background_stop!(ctx, { task });
    // The shell detail layout from 2.1.336, with the output pane omitted.
    const shell = {
      ...ready,
      lines: ["❯ /tasks", "─".repeat(100), "Wait on gate-charlie pipe", "shell", "Status:   running", "Runtime:  0s", "Command:  cat gate-charlie", footer],
    };
    expect([ready, command, shell, ready].map((s) => key(stop.step(observed(s))))).toEqual([["type"], ["enter"], ["x"], "done"]);
    const other = changed(recorded("monitor-stop", "003-picker"), "Watch Orchard", "shell");
    const mismatch = input.background_stop!(ctx, { task });
    expect([ready, command, other].map((s) => key(mismatch.step(observed(s))))).toEqual([["type"], ["enter"], ["escape"]]);
    expect(mismatch.step(observed(ready))).toMatchObject({ type: "abort", abort: { reason: "invalid_target" } });
  },
);

test("a stopped monitor detail can remain open until dismissed", () => {
  const { strategy } = launch("monitor-stop", 0);
  const monitor = recorded("monitor-stop", "003-picker");
  const stopped = {
    ...monitor,
    lines: ["❯ /tasks", "─".repeat(100), "Watch Orchard", "monitor", "Status:   stopped", "Runtime:  0s", "Output", "No output", "  enter/space to close · esc to close"],
  };
  const stillRunning = changed(stopped, "stopped", "running");
  expect([ready, command, monitor, stillRunning, stopped, ready].map((s) => key(strategy.step(observed(s))))).toEqual([["type"], ["enter"], ["x"], "wait", ["escape"], "done"]);
  const prompt = input.prompt!(context(), { input_id: "one", text: "parent", parts: [{ type: "text", text: "parent" }] });
  expect(prompt.step(observed(stopped))).toMatchObject({ type: "abort", abort: { reason: "unexpected" } });
});

test("a sole row of a different kind cannot be the selected id", () => {
  const { task, context } = launch("monitor-stop", 0);
  const stop = input.background_stop!(context, { task });
  const child = recorded("subagent-stop", "003-picker");
  expect([ready, command, child].map((s) => key(stop.step(observed(s))))).toEqual([["type"], ["enter"], ["escape"]]);
  expect(stop.step(observed(ready))).toMatchObject({ type: "abort", abort: { reason: "invalid_target" } });
  expect(input.background_stop!(context, { task }).step(observed(ready, { screen_state: {} }))).toMatchObject({ type: "abort", abort: { reason: "invalid_target" } });
});

test("never clear an existing draft and undo only our own command on timeout", () => {
  const { task, context, strategy } = launch("background-truncated", 1);
  expect(input.background_stop!(context, { task }).step(observed(command))).toMatchObject({ type: "abort", abort: { reason: "input_draft" } });
  expect(key(strategy.step(observed(ready)))).toEqual(["type"]);
  expect(strategy.step(observed(command, { timed_out: true }))).toMatchObject({ type: "do", actions: [{ keys: [{ ctrl: true, key: "u" }] }] });
  expect(strategy.step(observed(ready))).toMatchObject({ type: "abort", abort: { reason: "invalid_target" } });
});

test("a draft or an intervening dialog cannot authorize writes", () => {
  expect(message().step(observed(command))).toMatchObject({ type: "abort", abort: { reason: "input_draft" } });
  const send = message();
  expect(key(send.step(observed(ready)))).toEqual(["type"]);
  expect(key(send.step(observed(command, { screen_changed: false })))).toBe("wait");
  expect(key(send.step(observed(command)))).toEqual(["enter"]);
  expect(key(send.step(observed(detail, { screen_state: { blocker: { kind: "auth", text: "Sign in" } } })))).toBe("abort");
});

test.each(["⏺", "●"])("check the selected child before foregrounding, pasting and submitting (%s)", (marker) => {
  const foreground = withTaskMarker(child, marker);
  const typed = withTaskMarker(draft, marker);
  const send = message();
  expect([ready, command].map((s) => key(send.step(observed(s))))).toEqual([["type"], ["enter"]]);
  const other = changed(detail, "Orchard", "Other");
  expect(key(send.step(observed({ ...other, lines: ["Orchard", "general-purpose · 0s", ...other.lines] })))).toBe("wait");
  expect(key(send.step(observed(detail)))).toEqual(["f"]);
  expect(key(send.step(observed(changed(foreground, "Orchard", "Orchard team"))))).toBe("wait");
  expect(key(send.step(observed(foreground)))).toEqual(["paste"]);
  expect(key(send.step(observed(changed(typed, "Orchard", "Other"))))).toBe("wait");
  expect(key(send.step(observed(changed(typed, "QUEUED-RESULT", "wrong"))))).toBe("wait");
  expect(send.step(observed(typed, { timed_out: true }))).toMatchObject({ type: "abort", abort: { reason: "timed_out" } });
  expect(key(input.interrupt!(context(), {}).step(observed(foreground)))).toBe("abort");
  expect(key(input.prompt!(context(), { input_id: "one", text: "parent", parts: [{ type: "text", text: "parent" }] }).step(observed(foreground)))).toBe("abort");
});

test("a completed child in its own view acknowledges direct delivery on the same id", () => {
  const text = "Reply only SECOND-RESULT.";
  const typed = frames.findIndex((s) => s.lines.some((l) => l.includes(text)));
  const send = message(context([{ ...chosen, status: "completed" }]), text);
  const steps = frames.slice(typed - 1, typed + 2).map((s) => send.step(observed(s)));
  expect(steps.map(key)).toEqual([["paste"], ["enter"], "done"]);
  expect(steps[2]).toMatchObject({ value: { state: "delivered" } });
});
