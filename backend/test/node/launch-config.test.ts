import { expect, test } from "bun:test";

import { agyLaunchChoices, claudeLaunchChoices, codexLaunchChoices, type LaunchConfigProbe } from "../../src/node/agents/config.js";
import { AgentProber } from "../../src/node/agents/prober.js";
import type { MenuModel } from "../../src/ops/index.js";
import { AGENT_MODEL_PROBE_TIMEOUT_MS } from "../../src/shared/constants.js";
import { FakeClock, FakeScheduler } from "./helpers.js";

const probe = (files: Readonly<Record<string, unknown>>, output?: string): LaunchConfigProbe => ({
  read: async (path) => files[path],
  command: async () => output,
});

test("Codex uses the installed model catalog without exposing hidden entries and keeps a configured custom model, Max, and ignores local permissions", async () => {
  const options = await codexLaunchChoices(
    probe({
      ".codex/config.toml": { model: "my-configured-model", model_reasoning_effort: "max", approval_policy: "on-request", sandbox_mode: "read-only" },
      ".codex/models_cache.json": {
        models: [
          { slug: "ordinary", display_name: "Ordinary", visibility: "list" },
          { slug: "hidden", visibility: "hide" },
        ],
      },
    }),
  );
  expect(options[0]).toMatchObject({ id: "model", value: "my-configured-model", choices: [{ value: "ordinary", label: "Ordinary" }, { value: "my-configured-model" }] });
  expect(options[1]?.value).toBe("max");
  expect(options[1]?.choices?.map((entry) => entry.value)).toEqual(["minimal", "low", "medium", "high", "xhigh", "max"]);
  expect(options[2]).toBeUndefined();
});

test("agy uses the selected model family and effort from the local label and the available models from the CLI", async () => {
  const options = await agyLaunchChoices(
    probe(
      {
        ".gemini/antigravity-cli/settings.json": { model: "Gemini 4 Neon (XHigh)" },
      },
      "Fetching available models...\ngemini-4-neon-xhigh\tGemini 4 Neon (XHigh)\ngemini-4-neon-low\tGemini 4 Neon (Low)\ngemini-4-carbon-low\tGemini 4 Carbon (Low)",
    ),
  );
  expect(options[0]).toMatchObject({
    value: "gemini-4-neon",
    choices: [
      { value: "gemini-4-neon", label: "Gemini 4 Neon" },
      { value: "gemini-4-carbon", label: "Gemini 4 Carbon" },
    ],
  });
  expect(options[1]).toMatchObject({ value: "xhigh", choices: [{ value: "low" }, { value: "xhigh" }] });
});

test("missing configuration leaves the agent's implicit model/effort unknown and ignores Claude permissions.defaultMode when present", async () => {
  const empty = await claudeLaunchChoices(probe({}));
  expect(empty[0]?.choices?.length).toBeGreaterThan(1);
  expect(empty[0]?.value).toBeUndefined();
  expect(empty[1]?.value).toBeUndefined();
  expect(empty[2]).toBeUndefined();

  const configured = await claudeLaunchChoices(
    probe({
      ".claude/settings.json": { model: "opus", effortLevel: "xhigh", permissions: { defaultMode: "bypassPermissions" } },
    }),
  );
  expect(configured[0]?.value).toBe("opus");
  expect(configured[1]?.value).toBe("xhigh");
  expect(configured[2]).toBeUndefined();
});

test("AgentProber defaults all agents to bypass regardless of local mode without duplicating mode options", async () => {
  const clock = new FakeClock();
  const prober = new AgentProber({
    clock,
    scheduler: new FakeScheduler(clock),
    onChanged: () => undefined,
    readConfig: async (path) => {
      if (path === ".codex/config.toml") return { model: "gpt-6.2-sol", model_reasoning_effort: "max", approval_policy: "never", sandbox_mode: "danger-full-access" };
      if (path === ".claude/settings.json") return { model: "opus", effortLevel: "xhigh", permissions: { defaultMode: "plan" } };
      return undefined;
    },
    runner: {
      async exec(program, [arg]) {
        if (arg === "--version") return { exitCode: 0, stdout: `${program} 1.0.0`, stderr: "" };
        if (arg === "auth" || arg === "login") return { exitCode: 0, stdout: "logged in", stderr: "" };
        return { exitCode: 0, stdout: "", stderr: "" };
      },
    },
  });
  await prober.probeNow();
  const agents = prober.lifecycleAgents();
  const modeOf = (id: string) => agents.find((a) => a.id === id)?.config?.filter((c) => c.id === "mode");
  expect(modeOf("codex")).toHaveLength(1);
  expect(modeOf("codex")?.[0]?.value).toBe("full-access");
  expect(modeOf("claude-code")).toHaveLength(1);
  expect(modeOf("claude-code")?.[0]?.value).toBe("bypassPermissions");
  for (const id of ["claude-code", "agy", "codex"]) {
    const option = modeOf(id)?.[0];
    expect(option?.choices?.filter((c) => c.full_access).map((c) => c.value)).toEqual([option?.value ?? ""]);
  }
  expect(modeOf("claude-code")?.[0]?.choices?.some((c) => c.value === "bypassPermissions")).toBe(true);
  expect(modeOf("agy")).toHaveLength(1);
  expect(modeOf("agy")?.[0]?.value).toBe("bypass");
  expect(modeOf("agy")?.[0]?.choices?.some((c) => c.value === "bypass")).toBe(true);
});

test("a failed model fetch is retried on the next probe, and a successful response is cached", async () => {
  const clock = new FakeClock();
  let modelCalls = 0;
  const prober = new AgentProber({
    clock,
    scheduler: new FakeScheduler(clock),
    onChanged: () => undefined,
    runner: {
      async exec(program, [arg], options) {
        if (program !== "agy") return { exitCode: 127, stdout: "", stderr: "", notFound: true };
        if (arg === "--version") return { exitCode: 0, stdout: "agy 1.5.25", stderr: "" };
        if (arg === "login") return { exitCode: 0, stdout: "", stderr: "" };
        expect(options?.timeoutMs).toBe(AGENT_MODEL_PROBE_TIMEOUT_MS);
        modelCalls++;
        if (modelCalls === 1) return { exitCode: 1, stdout: "", stderr: "not available" };
        return { exitCode: 0, stdout: "gemini-4-carbon-medium\tGemini 4 Carbon (Medium)", stderr: "" };
      },
    },
  });
  const models = () =>
    prober
      .lifecycleAgents()
      .find((a) => a.id === "agy")
      ?.config?.find((option) => option.id === "model")?.choices;
  await prober.probeNow();
  expect(models()).toEqual([]);
  await prober.probeNow();
  expect(models()).toEqual([{ value: "gemini-4-carbon", label: "Gemini 4 Carbon" }]);
  await prober.probeNow();
  expect(modelCalls).toBe(2);
});

test("subscription menus retain per-model capabilities, fold aliases and offer the returned Claude name at launch", async () => {
  let models: MenuModel[] = [];
  const versions = ["org/model-20261211", "org/model", "org/model-latest"];
  await codexLaunchChoices({
    ...probe({
      ".codex/models_cache.json": {
        models: [
          ...versions.map((slug) => ({
            slug,
            visibility: "list",
            supported_reasoning_levels: [{ effort: "low" }, { effort: "high" }],
            default_reasoning_level: "high",
            input_modalities: ["text", "image"],
          })),
          { slug: "text-only", visibility: "list", supported_reasoning_levels: [], default_reasoning_level: null, input_modalities: ["text"] },
        ],
      },
    }),
    models: (rows) => {
      models = rows;
    },
  });
  expect(models).toEqual([
    { name: "org/model", efforts: ["low", "high"], default_effort: "high", image_input: true },
    { name: "text-only", efforts: [], default_effort: null, image_input: false },
  ]);
  const options = await claudeLaunchChoices({
    ...probe({ ".claude/settings.json": { env: { ANTHROPIC_DEFAULT_SONNET_MODEL: "org/chat", ANTHROPIC_DEFAULT_OPUS_MODEL: "org/chat", ANTHROPIC_DEFAULT_FABLE_MODEL: "org/fable" } } }),
    models: (rows) => {
      models = rows;
    },
  });
  expect(models.map((row) => row.name)).toEqual(["opus", "fable", "sonnet", "haiku", "org/chat", "org/fable"]);
  expect(options[0]?.choices?.map((c) => c.value)).toEqual(models.map((m) => m.name));
  expect(options[0]?.choices).toContainEqual({ value: "org/chat" });
});

for (const [result, expected] of [
  [{ exitCode: 0, stdout: "Signed in as test (Google OAuth)." }, "ok"],
  [{ exitCode: 9, stdout: "authenticated" }, "required"],
  [{ exitCode: 127, notFound: true }, "unknown"],
  [{ exitCode: 137, timedOut: true }, "unknown"],
] as const) {
  test(`agy login --status exits with ${result.exitCode}: ${expected}`, async () => {
    const clock = new FakeClock();
    const calls: string[][] = [];
    const prober = new AgentProber({
      clock,
      scheduler: new FakeScheduler(clock),
      onChanged: () => undefined,
      runner: {
        async exec(program, args) {
          if (program !== "agy") return { exitCode: 127, stdout: "", stderr: "", notFound: true };
          if (args[0] === "--version") return { exitCode: 0, stdout: "agy 1.5.30", stderr: "" };
          if (args[0] === "models") return { exitCode: 0, stdout: "", stderr: "" };
          calls.push([...args]);
          return { stdout: "", stderr: "", ...result };
        },
      },
    });
    const agent = (await prober.probeNow()).find((x) => x.agent === "agy");
    expect(calls).toEqual([["login", "--status"]]);
    expect(agent?.login.state).toBe(expected);
  });
}

test("the subscription catalogue follows the provider order for all model probes", async () => {
  const orders: string[][] = [];
  const models = (rows: MenuModel[]) => {
    orders.push(rows.map((row) => row.name));
  };
  await claudeLaunchChoices({ ...probe({}), models });
  await agyLaunchChoices({ ...probe({}, "zeta-high\tZeta (High)\nalpha-low\tAlpha (Low)"), models });
  await codexLaunchChoices({ ...probe({ ".codex/models_cache.json": { models: ["zeta", "alpha"].map((slug) => ({ slug, visibility: "list" })) } }), models });
  expect(orders).toEqual([
    ["opus", "fable", "sonnet", "haiku"],
    ["zeta", "alpha"],
    ["zeta", "alpha"],
  ]);
});
