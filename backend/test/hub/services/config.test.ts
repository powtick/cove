import { expect, test } from "bun:test";
import { configure, modelOptions, validModel } from "../../../src/hub/services/config.js";
import { modelInput } from "../../../src/hub/sessions/model.js";
import { modelIdentity } from "../../../src/ops/model-identity.js";
import { ENV_PROFILE } from "../../../src/ops/model-profile.js";
import { PROVIDER_EXAMPLES as example } from "../../../src/ops/provider-examples.js";
import { ModelName } from "../../../src/ops/types/provider.js";
import { scrubEnv } from "../../../src/shared/launch-env.js";

const key = "synthetic-key-9871";
const claude = (endpoint: string, credentials = "ANTHROPIC_API_KEY=" + key) => `export ANTHROPIC_BASE_URL='${endpoint}'\n${credentials}`;
const codex = (endpoint: string, extra = 'experimental_bearer_token = "' + key + '"') => `[model_providers.fixture]\nname="Fixture"\nbase_url="${endpoint}"\n${extra}`;

test.each([
  ["claude-code", claude("https://host.invalid/proxy/v1/v1/messages/"), "https://host.invalid/proxy", "ANTHROPIC_API_KEY"],
  ["claude-code", claude("https://host.invalid/anthropic", "ANTHROPIC_AUTH_TOKEN=" + key + "\nANTHROPIC_API_KEY=''"), "https://host.invalid/anthropic", "ANTHROPIC_AUTH_TOKEN"],
  ["codex", codex("https://host.invalid/v1/v1/responses"), "https://host.invalid/v1", "COVE_MODEL_API_KEY"],
  ["codex", codex("https://host.invalid/v1/responses/v1/responses"), "https://host.invalid/v1", "COVE_MODEL_API_KEY"],
  ["codex", codex("https://host.invalid/chat/completions"), "https://host.invalid", "COVE_MODEL_API_KEY"],
  ["codex", codex("https://host.invalid/custom/responses/responses", 'env_key="FIXTURE_TOKEN"'), "https://host.invalid/custom", "FIXTURE_TOKEN"],
])("%s saves a normalized endpoint and preserves the selected credential", (agent, native, endpoint, variable) => {
  const result = configure(agent, native, variable === "FIXTURE_TOKEN" ? key : undefined);
  if (!result.ok) throw new Error(result.error);
  expect(result.value.config_text).toContain(endpoint);
  expect(result.value.config_text).not.toMatch(/\/v1\/v1|\/messages|\/responses|\/chat\/completions|experimental_bearer_token/);
  expect(result.value.config_text).not.toContain(key);
  expect(result.value.secrets).toEqual({ [variable]: key });
  expect(configure(agent, result.value.config_text, undefined, result.value.secrets)).toEqual(result);
});

test.each([
  ["codex", codex("https://host.invalid", 'experimental_bearer_token="unterminated-' + key)],
  ["codex", codex("https://host.invalid", 'wire_api="chat"\nexperimental_bearer_token="' + key + '"')],
  ["codex", codex("https://host.invalid", 'env_key="MISSING_SECRET"')],
  ["claude-code", claude("https://host.invalid", "ANTHROPIC_AUTH_TOKEN=" + key + "\nANTHROPIC_API_KEY=another")],
  ["claude-code", claude("https://user:password@host.invalid")],
  ["claude-code", claude("https://host.invalid") + "\nmalformed " + key],
  ["agy", claude("https://host.invalid")],
])("%s refuses invalid native configuration without quoting the pasted text", (agent, native) => {
  const result = configure(agent, native);
  expect(result.ok).toBe(false);
  expect(JSON.stringify(result)).not.toContain(key);
});

test("secondary credentials are sealed, removed explicitly and excluded from model extras", () => {
  const text = claude("https://host.invalid") + "\nCUSTOM_SECRET=private-value\nEXTRA_TOKEN=second-value";
  const result = configure("claude-code", text);
  if (!result.ok) throw new Error(result.error);
  expect(result.value.secrets).toMatchObject({ CUSTOM_SECRET: "private-value", EXTRA_TOKEN: "second-value" });
  expect(result.value.config_text).not.toMatch(/private-value|second-value/);
  const edited = configure("claude-code", result.value.config_text + "\nCUSTOM_SECRET=", undefined, result.value.secrets);
  expect(edited.ok && edited.value.secrets).toEqual({ ANTHROPIC_API_KEY: key, EXTRA_TOKEN: "second-value" });
  expect(modelOptions("claude-code", "ANTHROPIC_API_KEY=" + key).ok).toBe(false);
  expect(modelOptions("codex", 'experimental_bearer_token="' + key + '"').ok).toBe(false);
  expect(scrubEnv({ ANTHROPIC_API_KEY: key, CLAUDE_CODE_SUBAGENT_MODEL: "old", CLAUDE_CODE_ENABLE_TASKS: "1", HOOK: "keep" }, ENV_PROFILE.scrub)).toEqual({
    CLAUDE_CODE_ENABLE_TASKS: "1",
    HOOK: "keep",
  });
});

test.each([
  ["org/model-4.6", true],
  ["id:latest", true],
  ["claude-opus[1m]", true],
  ["Org/team_v1.2:beta@tag[1M]", true],
  ["team/foo\n", false],
  ["Model Name", false],
  ["-option", false],
  ["id\nnext", false],
])("validates the native ID %s", (name, valid) => expect(ModelName.safeParse(name).success).toBe(valid));

test.each([
  { agent: "claude-code", levels: ["ultra"], valid: false },
  { agent: "claude-code", levels: ["turbo"], valid: false },
  { agent: "claude-code", levels: ["none"], valid: false },
  { agent: "claude-code", levels: ["low", "max"], valid: true },
  { agent: "codex", levels: ["minimal", "xhigh", "ultra"], valid: true },
  { agent: "codex", levels: ["none"], valid: true },
  { agent: "codex", levels: ["turbo"], valid: false },
])("$agent validates native effort levels $levels", ({ agent, levels, valid }) => {
  expect(validModel(agent, { name: "example-model", efforts: [...levels], default_effort: levels[0] ?? null })).toBe(valid);
});

test("model capabilities, folded snapshot IDs and native examples", () => {
  const base = { ...example.model, efforts: [...example.model.efforts] };
  expect(modelIdentity("org/model-2026-12-11[1m]")).toBe(modelIdentity("org/model-latest"));
  expect(modelIdentity("org/model-20261211")).toBe("org/model");
  expect(modelIdentity("Org/KeepCase-20261211-LATEST[1M]")).toBe("Org/KeepCase");
  expect(modelIdentity("org/model-latest-v1")).toBe("org/model-latest-v1");
  for (const [agent, native, other] of [
    ["claude-code", example.env, example.env_other],
    ["codex", example.toml, example.toml_other],
  ] as const) {
    expect(configure(agent, native).ok).toBe(true);
    expect(validModel(agent, { ...base, other })).toBe(true);
    expect(validModel(agent, { ...base, efforts: [], default_effort: null })).toBe(true);
    expect(validModel(agent, { ...base, efforts: ["high", "high"] })).toBe(false);
    expect(validModel(agent, { ...base, default_effort: "missing" })).toBe(false);
    expect(validModel(agent, { ...base, default_effort: null })).toBe(false);
  }
  const input = { input_id: "same", parts: [{ type: "image" as const, mime: "image/png", ref: "upload" }] };
  expect(modelInput(input, true)).toBe(input);
  expect(modelInput(input, false).parts).toEqual([{ type: "attachment", name: "upload", ref: "upload", mime: "image/png" }]);
});
