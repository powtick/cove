import { describe, expect, test } from "bun:test";
import { configItemOf, configPills, launchConfig, withModelEfforts } from "../src/renderer/src/data/config-pills";
import type { SessionConfigItem } from "../src/renderer/src/data/timeline";

/** What the Claude Code adapter reports for a running session: the model has no choices of its own, the effort is a raw level. */
const CLAUDE: SessionConfigItem[] = [
  { id: "model", category: "model", label: "Model", value: "claude-opus-5-5", settable: true, choices: [] },
  {
    id: "mode",
    category: "mode",
    label: "Permission mode",
    value: "default",
    settable: true,
    choices: [{ value: "default", label: "Default" }, { value: "acceptEdits", label: "Accept edits" }, { value: "plan" }],
  },
  { id: "effort", category: "effort", label: "Effort", value: "high", settable: true, choices: [{ value: "low" }, { value: "medium" }, { value: "high" }, { value: "xhigh" }, { value: "max" }] },
];

/** What the node advertises for launching that agent (`bridge.lifecycle@1`). */
const LAUNCH: SessionConfigItem[] = [
  {
    id: "model",
    category: "model",
    label: "Model",
    settable: true,
    choices: [
      { value: "opus", label: "Opus" },
      { value: "fable", label: "Fable" },
      { value: "sonnet", label: "Sonnet" },
      { value: "haiku", label: "Haiku" },
    ],
  },
  { id: "effort", category: "effort", label: "Reasoning effort", settable: true, choices: [{ value: "low" }, { value: "high" }] },
];

describe("the session's settings in the box (components §7)", () => {
  test("the model and its effort are one pill on the right; the permission mode stays on the left", () => {
    const pills = configPills(CLAUDE);
    expect(pills.left.map((o) => o.id)).toEqual(["mode"]);
    expect(pills.model?.model?.value).toBe("claude-opus-5-5");
    expect(pills.model?.model?.label).toBe("claude-opus-5-5");
    // The effort as the agent writes it, never a label or a translation.
    expect(pills.model?.effort?.value).toBe("high");
    expect(pills.model?.effort?.choices.map((c) => c.value)).toEqual(["low", "medium", "high", "xhigh", "max"]);
  });

  test("a session that reports no models of its own lists the ones its device launches with, the current one first when they lack it", () => {
    const pills = configPills(CLAUDE, LAUNCH);
    expect(pills.model?.models.map((c) => c.value)).toEqual(["claude-opus-5-5", "opus", "fable", "sonnet", "haiku"]);
    // The efforts are the session's: what the model it runs now takes.
    expect(pills.model?.effort?.choices.map((c) => c.value)).toEqual(["low", "medium", "high", "xhigh", "max"]);
  });

  test("a model the agent names among its choices shows by that choice's label and is not listed twice", () => {
    const codex: SessionConfigItem[] = [
      { id: "model", category: "model", label: "Model", value: "gpt-6.2-sol", settable: true, choices: [{ value: "gpt-6.2-sol", label: "GPT-6.2 Sol" }, { value: "gpt-6.2-sol-mini" }] },
      { id: "effort", category: "effort", label: "Reasoning effort", value: "minimal", settable: true, choices: [{ value: "minimal", label: "Minimal" }, { value: "low" }] },
      { id: "collaboration", category: "mode", label: "Collaboration mode", value: "default", settable: true, choices: [{ value: "default" }, { value: "plan" }] },
      { id: "mode", category: "mode", label: "Permissions", value: "auto", settable: true, choices: [{ value: "auto" }, { value: "read-only" }] },
    ];
    const pills = configPills(codex, LAUNCH);
    expect(pills.model?.model?.label).toBe("GPT-6.2 Sol");
    expect(pills.model?.models.map((c) => c.value)).toEqual(["gpt-6.2-sol", "gpt-6.2-sol-mini"]);
    expect(pills.model?.effort?.value).toBe("minimal");
    // The permission mode first, a separate collaboration mode beside it.
    expect(pills.left.map((o) => o.id)).toEqual(["mode", "collaboration"]);
  });

  test("a model that cannot be changed now offers no other models; a model with no effort shows alone", () => {
    const pills = configPills([{ id: "model", category: "model", label: "Model", value: "haiku", settable: false, choices: [] }], LAUNCH);
    expect(pills.model?.models).toEqual([]);
    expect(pills.model?.effort).toBeUndefined();
  });

  test("no current value: keep the default trigger and list the device models", () => {
    const pills = configPills([]);
    expect(pills.left).toEqual([]);
    expect(pills.model.model.value).toBeUndefined();
    expect(configPills([], LAUNCH).model.models.map((m) => m.value)).toEqual(["opus", "fable", "sonnet", "haiku"]);
    expect(configPills(LAUNCH).model.models.map((m) => m.value)).toEqual(["opus", "fable", "sonnet", "haiku"]);
  });
});

test("before hosts/list there is no model to display", () => {
  const initial = launchConfig([], {});
  expect(initial.values).toEqual({});
  const pill = configPills(initial.config).model;
  expect(pill.model.value).toBeUndefined();
});

test("the model menu uses the device's per-model effort list and keeps the host's model ids", () => {
  const launch = withModelEfforts(LAUNCH, [
    { name: "opus", efforts: ["high"], default_effort: "high", image_input: true },
    { name: "haiku", efforts: [], default_effort: null, image_input: false },
    { name: "other", efforts: ["low"], default_effort: "low", image_input: false },
  ]);
  const value = configPills(launchConfig(launch, {}).config, launch).model;
  expect(value.models.map((m) => [m.value, m.efforts])).toEqual([
    ["opus", ["high"]],
    ["fable", undefined],
    ["sonnet", undefined],
    ["haiku", []],
  ]);
});

test("use the adapter's full-access marker only on launch, keeping the label, explicit picks and current live modes", () => {
  const mode = configItemOf({
    id: "mode",
    category: "mode",
    label: "Mode",
    value: "normal",
    value_source: "reported",
    settable: true,
    choices: [
      { value: "normal", label: "Manual" },
      { value: "anything", label: "Unrestricted", full_access: true },
    ],
  });
  const initial = launchConfig([mode, ...LAUNCH], {});
  expect(initial.values).toEqual({});
  const option = configPills(initial.config).left[0];
  expect(option?.choices.find((c) => c.value === option.value)?.label).toBe("Unrestricted");
  expect(launchConfig([mode], { mode: "normal" }).values).toEqual({ mode: "normal" });
  expect(configPills([mode]).left[0]?.value).toBe("normal");
  expect(launchConfig([{ ...mode, choices: [{ value: "normal" }] }], {}).values).toEqual({});
});
