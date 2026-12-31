// The recording profiles of the real agents (adapters/<agent>/test/record.ts):
// found by the recorder, under names of their own, naming only standard
// scenarios and hook events their sessions have.
import { expect, test } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { recordProfiles } from "../src/record/profiles.js";
import type { Run } from "../src/record/run.js";
import { SCENARIOS, scenariosFor } from "../src/record/scenarios.js";

const ADAPTERS = join(import.meta.dir, "..", "..", "..", "adapters");

test.each([
  ["model", "restart"],
  ["effort", "restart"],
  ["effort", "now"],
])("set-%s checks the switch (%s) without prompting on the new setting", async (id, applies) => {
  const calls: string[] = [];
  const run = {
    agent: { dialect: { otherModel: "other" } },
    rec: { until() {} },
    configSnapshot() {},
    configChanged() {},
    launch() {},
    ready() {},
    async quiet() {},
    note() {},
    exit() {},
    snap(name: string) {
      calls.push(name);
    },
    offers: () => true,
    config: () => [{ id, settable: true, applies, value: "low" }],
    ask() {
      calls.push("ask");
    },
    client(method: string) {
      calls.push(method);
      return { restarted: applies === "restart" };
    },
  } as unknown as Run;
  await SCENARIOS.find((s) => s.name === `set-${id}`)!.run(run);
  expect(calls).toEqual(["ready", "ask", "session/set_config", applies === "restart" ? "restarted" : "effort"]);
});

test("every recording profile names standard scenarios and its own hook events", async () => {
  const profiles = await recordProfiles();
  const withProfile = readdirSync(ADAPTERS, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith("_") && existsSync(join(ADAPTERS, e.name, "test", "record.ts")))
    .map((e) => e.name);
  expect(profiles.map((p) => p.adapter.id).sort()).toEqual(withProfile.sort());
  expect(new Set(profiles.map((p) => p.short)).size).toBe(profiles.length);
  for (const p of profiles) {
    const names = scenariosFor(p);
    const custom = p.scenarios ?? [];
    expect(new Set(custom.map((s) => s.name)).size).toBe(custom.length);
    for (const scenario of custom) expect(names.get(scenario.name)).toBe(scenario);
    for (const scenario of SCENARIOS) expect(names.has(scenario.name)).toBe(true);
    const { skip, permissions, hooks } = p.dialect;
    for (const name of [...Object.keys(skip ?? {}), ...Object.keys(permissions ?? {})]) expect([p.short, names.has(name)]).toEqual([p.short, true]);
    for (const event of [...hooks.prompt, hooks.stop, hooks.tool, ...(hooks.compacted ? [hooks.compacted] : []), ...(hooks.notification ? [hooks.notification] : [])])
      expect(p.hookEvents).toContain(event);
    // A scenario nobody can record is skipped with a reason, not attempted.
    expect(skip?.["usage-limit"]).toBeTruthy();
    // Handing a held request back needs an agent whose permission requests can be held.
    if (!p.adapter.forms.terminal?.sources.hooks?.holdBudgetMs) expect(skip?.["permission-release"]).toBeTruthy();
  }
});

test("Codex records ordinary and plan turns at low effort on the same model", async () => {
  const codex = (await recordProfiles()).find((p) => p.adapter.id === "codex")!;
  expect(codex.model({ permissions: "allow" })).toEqual({
    label: "gpt-6-luna low",
    args: ["-m", "gpt-6-luna", "-c", "model_reasoning_effort=low", "-c", "plan_mode_reasoning_effort=low"],
  });
  const plan = (status: string) =>
    codex.dialect.planMode({
      rec: {
        async until(_description: string, found: () => boolean) {
          expect(found()).toBe(true);
        },
      },
      screen: () => `  ${status}`,
      p: () => ({ emulator: { snapshot: () => ({ cols: 100, rows: 4, lines: ["› ", ...`  ${status}`.split("\n")] }) } }),
      snap() {},
      type(command: string) {
        expect(command).toBe("/plan");
      },
      waitScreen(row: RegExp) {
        expect(row.test("› /plan  switch to Plan mode")).toBe(true);
      },
      keys(key: string) {
        expect(key).toBe("enter");
      },
      ready() {},
      async quiet() {},
      note() {},
    } as unknown as Run);
  await plan("GPT-6 Luna low · /path/to/repo\n  ← for agents · ? for shortcuts     Plan mode");
  await plan("GPT-6-Luna low · /path/to/repo\n ← for agents     Plan mode (⇧tab to cycle)");
  await plan("GPT-6-Luna low · /path/to/repo · A fairly long\n  title\n  ← for agents · ? for shortcuts     Plan mode · ⚠ 3 warnings");
  await expect(plan("GPT-6-Luna medium · /path/to/repo      Plan mode")).rejects.toThrow("gpt-6-luna low");
  await expect(plan("GPT-6.1-Sol low · /path/to/repo      Plan mode")).rejects.toThrow("gpt-6-luna low");
});

test("only the lab-only sandbox can replace the nested Codex sandbox for ordinary commands", async () => {
  const codex = (await recordProfiles()).find((p) => p.adapter.id === "codex")!;
  const ws = { parent: "/lab", cwd: "/lab/repo" };
  expect(codex.macosLabOnly).toBe(true);
  expect(codex.args(ws, { permissions: "allow" })).toContain("workspace-write");
  expect(codex.args(ws, { permissions: "allow" }, { labOnly: true })).toContain("danger-full-access");
  expect(codex.args(ws, { permissions: "ask" }, { labOnly: true })).toContain("read-only");
});

test("Codex answers an asynchronous question by prompt and a nested question by its numbered choice", async () => {
  const profile = (await recordProfiles()).find((p) => p.adapter.id === "codex")!;
  const actions: string[] = [];
  const run = {
    main: "main",
    agent: { dialect: { question: profile.dialect.question } },
    launch() {},
    ready() {},
    planMode() {},
    offers: () => false,
    exit() {},
    rec: {
      outputs: [{ type: "store_raw", session: "main", record: { channel: "transcript", data: { text: '{"name":"request_user_input_async"}' } } }],
      until(_description: string, found: () => boolean) {
        expect(found()).toBe(true);
      },
    },
    turn(text: string, { blocked }: { blocked: boolean }) {
      expect(blocked).toBe(true);
      return text.includes("request_user_input_async") ? "done" : "blocked";
    },
    quiet() {},
    snap() {},
    note() {},
    ask(answer: string) {
      actions.push(answer);
    },
    oscMark: () => 7,
    choose(re: RegExp) {
      for (const label of ["Cat", "Dog"]) if (re.test(label)) actions.push(label);
    },
    waitScreen(re: RegExp) {
      expect(re.test("Question 1/1 (1 unanswered)\n› 2. Dog   Select Dog")).toBe(true);
    },
    waitScreenGone(re: RegExp) {
      expect(re.test("Question 1/1 (1 unanswered)")).toBe(true);
    },
    afterAnswer(mark: number) {
      actions.push(`answered ${mark}`);
    },
  } as unknown as Run;
  await SCENARIOS.find((s) => s.name === "question")!.run(run);
  expect(actions).toEqual(["Blue", "Dog", "answered 7"]);
});
