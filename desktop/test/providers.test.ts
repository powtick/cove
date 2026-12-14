import { describe, expect, test } from "bun:test";
import { modelProfile, PROVIDER_EXAMPLES } from "@cove/backend/ops";
import {
  blankModel,
  blankProvider,
  choiceIn,
  forModel,
  menuOf,
  modelForm,
  providerCheck,
  providersIn,
  toggleEffort,
  withModel,
  withoutModel,
  withoutProvider,
  withProvider,
} from "../../design/fixtures/providers.js";
import settings from "../../design/fixtures/settings.json";
import { modelCheck, readConfig, validOther } from "../src/shared/model-forms";

const demo = providersIn(settings.demo, "studio");
const worst = providersIn(settings.worst, "studio");
const ENV = modelProfile("claude-code");
const TOML = modelProfile("codex");
if (!ENV || !TOML) throw new Error("the agent table lost a provider format");

describe("the model menu (components §7)", () => {
  test("the subscription first, then each of the agent's providers; another agent's providers are not in it", () => {
    const groups = menuOf("claude", demo);
    expect(groups.map((g) => [g.provider, g.name])).toEqual([
      [null, null],
      ["p1", "DeepSeek"],
    ]);
    expect(groups[0]?.models.map((m) => m.name)).toEqual(["opus-5.5", "fable", "sonnet-5.5", "haiku-5.5"]);
    expect(groups[1]?.models.map((m) => m.name)).toEqual(["deepseek-flash", "deepseek-v4-pro"]);
    expect(menuOf("codex", demo).map((g) => g.provider)).toEqual([null, "p2"]);
    expect(menuOf("agy", demo)).toHaveLength(1);
    expect(menuOf("claude", providersIn(settings.demo, "lab"))).toHaveLength(1);
  });

  test("the same name in two groups stays two lines, a name with a slash as it is", () => {
    const names = menuOf("claude", worst).flatMap((g) => g.models.map((m) => `${g.provider}:${m.name}`));
    for (const service of ["p1", "p3"]) {
      expect(choiceIn(menuOf("claude", worst), { service, model: "deepseek-flash" }).service).toBe(service);
    }
    expect(names).toContain("p1:deepseek-flash");
    expect(names).toContain("p3:deepseek-flash");
    expect(names).toContain("p3:deepseek/deepseek-v4-pro");
  });

  test("the first model and its own effort are used without a matching choice", () => {
    expect(choiceIn(menuOf("claude", demo), {})).toEqual({ service: null, model: "opus-5.5", effort: "high", image: true });
    expect(choiceIn(menuOf("codex", demo), {})).toEqual({ service: null, model: "gpt-6.2-sol", effort: "medium", image: true });
    expect(choiceIn(menuOf("agy", demo), { service: "p1", model: "deepseek-flash", effort: "max" })).toEqual({ service: null, model: "gemini-3.5-pro", effort: "high", image: true });
  });

  test("a provider's model keeps its group; an effort it does not take falls back to its default, none when it takes none", () => {
    const groups = menuOf("claude", demo);
    expect(choiceIn(groups, { service: "p1", model: "deepseek-flash", effort: "max" })).toEqual({ service: "p1", model: "deepseek-flash", effort: "max", image: true });
    expect(choiceIn(groups, { service: "p1", model: "deepseek-flash", effort: "xhigh" })).toEqual({ service: "p1", model: "deepseek-flash", effort: "high", image: true });
    expect(choiceIn(groups, { service: "p1", model: "deepseek-v4-pro", effort: "high" })).toEqual({ service: "p1", model: "deepseek-v4-pro", effort: "", image: false });
  });

  test("a deleted model or provider gives way to the first available model", () => {
    const left = withoutModel(demo, "m1");
    expect(choiceIn(menuOf("claude", left), { service: "p1", model: "deepseek-flash", effort: "high" }).service).toBeNull();
    expect(choiceIn(menuOf("claude", withoutProvider(demo, "p1")), { service: "p1", model: "deepseek-v4-pro" }).model).toBe("opus-5.5");
  });

  test("with a model that cannot see images every image goes as a file; with one that can, as picked", () => {
    const files: { name: string; image?: boolean; asFile?: boolean }[] = [{ name: "a.png", image: true }, { name: "b.txt" }];
    expect(forModel(files, false)).toEqual([{ name: "a.png", image: true, asFile: true }, { name: "b.txt" }]);
    expect(forModel(files, true)).toEqual(files);
  });
});

describe("registering (modules §4 “Model Services”)", () => {
  const env = (config: string, editing = false) => readConfig(ENV, { ...blankProvider("claude"), config }, editing ? demo[0] : null);
  const toml = (config: string, key = "") => readConfig(TOML, { ...blankProvider("codex"), config, key });

  test("both parsers sanitize the native examples and normalize the endpoint before display", () => {
    const claude = env(PROVIDER_EXAMPLES.env.replace("<your-deepseek-key>", "sk-live-1234abcd"));
    expect(claude).toEqual({ ok: true, config: 'ANTHROPIC_BASE_URL="https://api.deepseek.com/anthropic"', hint: "abcd" });
    const codex = toml(PROVIDER_EXAMPLES.toml.replace("<your-deepseek-key>", "sk-live-9999ffff"));
    if (!codex.ok) throw new Error(codex.error);
    expect(codex.config).not.toMatch(/experimental_bearer_token|sk-live/);
    expect(codex.hint).toBe("ffff");
    const added = withProvider(demo, { ...blankProvider("codex"), name: "DeepSeek 2" }, codex, null);
    expect(added.at(-1)).toMatchObject({ id: "p3", name: "DeepSeek 2", agent: "codex", key_last4: "ffff", models: [] });
    expect(env("ANTHROPIC_BASE_URL=https://x.example/v1/messages", true)).toEqual({ ok: true, config: 'ANTHROPIC_BASE_URL="https://x.example"', hint: "a1b2" });
    const short = env("ANTHROPIC_BASE_URL=https://x.example\nANTHROPIC_AUTH_TOKEN=abc", true);
    if (!short.ok) throw new Error(short.error);
    expect(withProvider(demo, blankProvider("claude"), short, "p1")[0]?.key_last4).toBeUndefined();
  });

  test("unreadable configuration, invalid credentials and secret model extras are rejected", () => {
    const bad = { ok: false, error: "invalid_params" } as const;
    const secret = { ok: false, error: "invalid_secret" } as const;
    expect(env("not an env line")).toEqual(bad);
    expect(env("ANTHROPIC_BASE_URL=https://x.example")).toEqual(secret);
    expect(env(PROVIDER_EXAMPLES.env + "\nOTHER=value")).toEqual(bad);
    expect(env(PROVIDER_EXAMPLES.env + "\nANTHROPIC_API_KEY=another")).toEqual(secret);
    expect(toml('base_url = "https://x.example"', "k")).toEqual(bad);
    expect(toml('[model_providers.x]\nname="X"\nbase_url = 1', "sk-abcdef")).toEqual(bad);
    expect(toml(PROVIDER_EXAMPLES.toml, "different")).toEqual(secret);
    expect(validOther(TOML, 'experimental_bearer_token="bad"')).toBe(false);
    expect(validOther(ENV, "ANTHROPIC_API_KEY=bad")).toBe(false);
  });

  test("a provider needs a name and a config; the same name under the same agent is taken, under another it is not", () => {
    expect(providerCheck(blankProvider("claude"), demo, null)).toEqual({ nameTaken: false, ready: false });
    expect(providerCheck({ agent: "claude", name: "DeepSeek", config: "x", key: "" }, demo, null)).toEqual({ nameTaken: true, ready: false });
    expect(providerCheck({ agent: "claude", name: "DeepSeek", config: "x", key: "" }, demo, "p1")).toEqual({ nameTaken: false, ready: true });
    expect(providerCheck({ agent: "codex", name: "Other", config: "x", key: "" }, demo, null).ready).toBe(true);
  });

  test("a model needs a name without spaces, new under its provider, and a whole context window", () => {
    const p1 = demo[0];
    const ok = { ...blankModel(), name: "deepseek-chat", context: "65536" };
    expect(modelCheck(ok, p1, null)).toEqual({ nameBad: false, contextBad: false, ready: true });
    for (const name of ["DeepSeek Chat", "中文", "-x", ".hidden", "x%", "deepseek-flash-latest", "x "]) expect(modelCheck({ ...ok, name }, p1, null).nameBad).toBe(true);
    expect(modelCheck({ ...ok, name: "team/model:latest[1m]" }, p1, null).ready).toBe(true);
    expect(modelCheck({ ...ok, name: "deepseek-flash" }, p1, null).nameBad).toBe(true);
    expect(modelCheck({ ...ok, name: "deepseek-flash" }, p1, "m1").nameBad).toBe(false);
    expect(modelCheck({ ...ok, context: "1M" }, p1, null)).toMatchObject({ contextBad: true, ready: false });
    expect(modelCheck({ ...ok, context: "" }, p1, null).ready).toBe(false);
  });

  test("efforts keep the agent's order; the default stays while picked, else it is the first picked", () => {
    let f = toggleEffort(blankModel(), "max", ENV.efforts);
    f = toggleEffort(f, "low", ENV.efforts);
    expect(f).toMatchObject({ efforts: ["low", "max"], effort: "max" });
    f = toggleEffort(f, "max", ENV.efforts);
    expect(f).toMatchObject({ efforts: ["low"], effort: "low" });
    expect(toggleEffort(f, "low", ENV.efforts)).toMatchObject({ efforts: [], effort: null });
  });

  test("a model is added last under its provider, changed in place, and goes alone", () => {
    const form = { ...blankModel(), name: "deepseek-chat", context: "65536", efforts: ["high"], effort: "high", image: true };
    const added = withModel(demo, "p2", form, null);
    expect(added[1]?.models.at(-1)).toEqual({ id: "m4", name: "deepseek-chat", context_window: 65536, efforts: ["high"], default_effort: "high", image_input: true });
    const m1 = demo[0]?.models[0];
    if (!m1) throw new Error("sample");
    const changed = withModel(demo, "p1", { ...modelForm(m1), image: false }, "m1");
    expect(changed[0]?.models[0]).toMatchObject({ id: "m1", name: "deepseek-flash", image_input: false });
    expect(withoutModel(demo, "m2")[0]?.models.map((m) => m.id)).toEqual(["m1"]);
    expect(withoutProvider(demo, "p1").map((p) => p.id)).toEqual(["p2"]);
  });
});
