import { expect, test } from "bun:test";
import type { RecordKit, Run } from "../../../tools/dev/src/record/profile.js";
import { recordProfiles } from "../../../tools/dev/src/record/profiles.js";
import { backgroundScenarios } from "./background-record.js";

function scripts() {
  return backgroundScenarios({
    capture: (name: string, _description: string, step: unknown) => ({ name, run: step }),
    terminate: () => ({}),
    nested: () => ({}),
    pipe: () => () => {},
    prompt() {},
    children: () => ({ second() {} }),
    observed() {},
  } as unknown as RecordKit["background"]);
}

test("the /ps footer alone cannot open the recorded command list or confirm the slash was cleared", async () => {
  const hint = "  1 background terminal running · /ps to view · /stop to close";
  const open = `${hint}\n› /   \n  /model  choose a model`;
  const actions: string[] = [];
  const run = {
    type: (s: string) => actions.push(s),
    ready() {},
    quiet() {},
    waitScreen(re: RegExp) {
      if (actions.includes("/ps")) {
        expect(re.test("Background terminals")).toBe(true);
        return;
      }
      expect(re.test(hint)).toBe(false);
      expect(re.test(open)).toBe(true);
      actions.push("open");
    },
    snap: (s: string) => actions.push(s),
    keys: (s: string) => actions.push(s),
    waitScreenGone(re: RegExp) {
      expect(re.test(open)).toBe(true);
      expect(re.test(`${hint}\n› Ask Codex to do anything`)).toBe(false);
      actions.push("closed");
    },
    slash: (s: string) => actions.push(s),
    screen: () => "Background terminals",
  } as unknown as Run;
  await scripts()
    .find((s) => s.name === "commands-list")!
    .run(run);
  expect(actions).toEqual(["/", "open", "commands", "backspace", "closed", "/ps", "ps"]);
});

test("a nested recording leaves the parent time to report after the last child stops", async () => {
  const profile = (await recordProfiles()).find((p) => p.adapter.id === "codex")!;
  const steps: string[] = [];
  const run = {
    agent: { dialect: {} },
    launch() {},
    ready: () => steps.push("ready"),
    snap: (name: string) => steps.push(name),
    submit() {},
    rec: {
      hooks: ["SubagentStart", "SubagentStart", "SubagentStop", "SubagentStop"].map((event) => ({ event })),
      until(_what: string, found: () => boolean) {
        expect(found()).toBe(true);
      },
    },
    exitOrKill: () => steps.push("exit"),
  } as unknown as Run;
  await profile.scenarios!.find((s) => s.name === "subagent-nested")!.run(run);
  expect(steps.slice(-4)).toEqual(["grandchild", "ready", "final", "exit"]);
});

test.each(["subagent-interrupt", "permission-subagent-allow"])("%s waits for the parent after the child event", async (scenario) => {
  const steps: string[] = [];
  const run = {
    rec: { until() {} },
    screen: () => "Thread: perm_child\n$ echo CHILD > proof.txt\n› 1. Yes, proceed (y)",
    waitScreen() {},
    waitScreenGone() {},
    waitHook() {},
    keys: (name: string) => steps.push(name),
    quiet() {},
    snap() {},
    submit: () => steps.push("submit"),
    ready: () => steps.push("ready"),
  } as unknown as Run;
  await scripts()
    .find((s) => s.name === scenario)!
    .run(run);
  expect(steps).toEqual(scenario === "subagent-interrupt" ? ["submit", "ready"] : ["submit", "y", "ready"]);
});

test("tool listings inside exec output are scrubbed independently of long command output", async () => {
  const codex = (await recordProfiles()).find((p) => p.adapter.id === "codex")!;
  const description = "private definition ".repeat(20);
  const listing = `Warning: truncated output\n${JSON.stringify([{ name: "message_user__request_user_input", description }])}`;
  const output = ["Script completed", listing, "a".repeat(500)].map((text) => ({ type: "input_text", text }));
  const line = JSON.stringify({ type: "response_item", payload: { type: "custom_tool_call_output", output } });
  const parts = JSON.parse(codex.transform(line)).payload.output;
  expect(parts[0]).toEqual(output[0]);
  expect(parts[1].text).toBe(`<omitted: ${listing.length} characters>`);
  expect(parts[2]).toEqual(output[2]);
});

test("exiting a created Codex session waits for idle after the first reply’s Stop hook", async () => {
  const profile = (await recordProfiles()).find((p) => p.adapter.id === "codex")!;
  const process = { alive: true, state: "working" };
  const writes: string[] = [];
  const run = {
    p: () => process,
    async ready(_ms: number, session: string) {
      expect(session).toBe("created");
      process.state = "idle";
    },
    keysTo(_session: string, key: string) {
      writes.push(`${key} while ${process.state}`);
    },
    async exited() {},
  } as unknown as Run;
  await profile.exit(run, "created");
  expect(writes).toEqual(["ctrl+c while idle"]);
});

test("the recorder waits for the parsed effort, and only the actual /plan command row permits Enter", async () => {
  const profile = (await recordProfiles()).find((p) => p.adapter.id === "codex")!;
  const writes: string[] = [];
  let effort = "default";
  let plan = false;
  const lines = () => ["› ", `  GPT-6 Luna ${effort} · /lab/ws/plan-approval/repo`, plan ? "  ← for agents · ? for shortcuts    Plan mode (shift+tab to cycle)" : "  ? for shortcuts"];
  const run = {
    p: () => ({ emulator: { snapshot: () => ({ cols: 100, rows: 3, lines: lines(), cursor: { row: 0, col: 2 } }) } }),
    screen: () => lines().join("\n"),
    rec: {
      async until(_what: string, found: () => boolean) {
        if (effort === "default") {
          expect(found()).toBe(false);
          effort = "low";
        }
        expect(found()).toBe(true);
      },
    },
    type: (s: string) => writes.push(s),
    waitScreen(re: RegExp) {
      expect(re.test(lines().join("\n"))).toBe(false);
      expect(re.test("› /plan\n  tab to queue message")).toBe(false);
      expect(re.test("› /plan  switch to Plan mode\n› /plan")).toBe(true);
      writes.push("offered");
    },
    keys(key: string) {
      writes.push(key);
      plan = true;
    },
    async quiet() {},
    async ready() {},
  } as unknown as Run;
  await profile.dialect.afterStart!(run);
  await profile.dialect.planMode(run);
  expect(writes).toEqual(["/plan", "offered", "enter"]);
});
