import { describe, expect, test } from "bun:test";
import { ok } from "@agent-bridge/protocol";

import {
  type AgentDefinition,
  capabilitiesUsingHook,
  composeInputText,
  decoderName,
  defineAgent,
  formOfSource,
  type HookSource,
  inputPieces,
  isAgentDefinition,
  nullDecoder,
  nullScreenParser,
  pasteAndSubmit,
  resolveProfile,
  type SessionFacts,
  sendKeys,
  terminalReferences,
} from "../src/index.js";

const hooks: HookSource = {
  required: [
    { event: "Start", purpose: "discover the session", blocking: false, timeout_s: 5 },
    { event: "Ask", purpose: "permission", blocking: true, timeout_s: 60 },
    { event: "Stop", purpose: "end of turn", blocking: false, timeout_s: 5 },
  ],
  targets: () => [{ scope: "launch", format: "json" }],
  config: () => ({}),
  install: () => ok({ path: "/x", after: "", changed: false, summary: [] }),
  uninstall: () => ok({ path: "/x", after: "", changed: false, summary: [] }),
  identify: () => undefined,
  holdBudgetMs: () => 50_000,
};

function agent(overrides: Partial<AgentDefinition> = {}): AgentDefinition {
  return defineAgent({
    id: "toy",
    name: "Toy",
    manifest: { supported: { min: "1.0.0" }, tested: ["1.0.0"] },
    capabilities: {
      "session.steering@1": { requires: ["terminal.write", "hook:Stop", "input:steer"], params: { joins: "immediate" } },
      "interaction.permission@1": {
        requires: {
          any: [
            ["hook_hold:Ask", "input:respond"],
            ["screen", "terminal.write", "input:respond"],
          ],
        },
      },
      "terminal.view@1": { requires: ["terminal.read"] },
      "session.interrupt@1": { requires: ["terminal.write", "input:interrupt"], when: [{ fact: "mode", not_in: ["plan"], unknown: "pass" }] },
      "session.fork@1": { requires: ["agent.launch"], params: { at_turn: false } },
    },
    forms: {
      terminal: {
        version: { from: "launch" },
        sources: { hooks, screen: { rules: "1", parser: () => nullScreenParser } },
        decoder: () => nullDecoder("1"),
        input: { steer: (_ctx, r) => pasteAndSubmit(r.text), interrupt: () => sendKeys(["escape"]), respond: () => sendKeys(["y"]) },
      },
    },
    ...overrides,
  });
}

const facts: SessionFacts = {
  form: "terminal",
  agent_version: "1.0.0",
  terminal_readable: true,
  terminal_writable: true,
  screen: false,
  installed_hooks: ["Start", "Ask", "Stop"],
  hold_hooks: true,
};

describe("defineAgent", () => {
  test("brands definitions; helpers read them", () => {
    const a = agent();
    expect(isAgentDefinition(a)).toBe(true);
    expect(isAgentDefinition({ ...a })).toBe(false);
    expect(decoderName(a, "terminal")).toBe("toy/terminal");
    expect(formOfSource("app-server")).toBe("appServer");
    expect(capabilitiesUsingHook(a, "Ask")).toEqual(["interaction.permission@1"]);
  });

  test("rejects broken definitions", () => {
    expect(() => agent({ id: "Toy" })).toThrow(/id must be/);
    expect(() => agent({ forms: {} })).toThrow(/at least one form/);
    expect(() => agent({ capabilities: { "bad key": { requires: [] } } })).toThrow(/not `id@major`/);
    expect(() => agent({ capabilities: { "x@1": { requires: ["telepathy" as never] } } })).toThrow(/unknown requirement/);
    expect(() => agent({ capabilities: { "x@1": { requires: ["hook_hold:Missing"] } } })).toThrow(/does not list that hook/);
    expect(() => agent({ capabilities: { "x@1": { requires: { any: [] } } } })).toThrow(/at least one group/);
    // Parameters must fit the card's schema.
    expect(() => agent({ capabilities: { "session.steering@1": { requires: [], params: { joins: "later" } } } })).toThrow(/session.steering@1: params do not fit the card: joins/);
    expect(() => agent({ capabilities: { "session.rewind@1": { requires: [] } } })).toThrow(/session.rewind@1: params do not fit the card: files/);
    expect(() => agent({ capabilities: { "session.fork@1": { requires: [], params: { at_turn: true } } } })).not.toThrow();
  });
});

describe("resolveProfile", () => {
  test("a tested version gets what the session meets; any-of groups need one group", () => {
    const p = resolveProfile(agent(), facts);
    expect(p.status).toBe("supported");
    expect(Object.keys(p.capabilities).sort()).toEqual(["interaction.permission@1", "session.fork@1", "session.interrupt@1", "session.steering@1", "terminal.view@1"]);
    const noHold = resolveProfile(agent(), { ...facts, hold_hooks: false });
    expect(noHold.withheld.find((w) => w.capability === "interaction.permission@1")?.reasons).toEqual(["hold_disabled"]);
    const viaScreen = resolveProfile(agent(), { ...facts, hold_hooks: false, screen: true });
    expect(Object.hasOwn(viaScreen.capabilities, "interaction.permission@1")).toBe(true);
  });

  test("untested and unknown versions keep read capabilities and lose write ones, with a diagnostic", () => {
    const p = resolveProfile(agent(), { ...facts, agent_version: "1.5.0" });
    expect(p.status).toBe("untested");
    expect(Object.keys(p.capabilities)).toEqual(["terminal.view@1"]);
    expect(p.withheld.find((w) => w.capability === "session.steering@1")?.reasons).toEqual(["untested_version"]);
    // Starting the agent again acts on it too.
    expect(p.withheld.find((w) => w.capability === "session.fork@1")).toEqual({ capability: "session.fork@1", reasons: ["untested_version"], missing: ["tested"] });
    expect(p.diagnostics.map((d) => d.code)).toContain("untested_version");
    const { agent_version: _known, ...versionless } = { ...facts, agent_version: "1.0.0" };
    const unknown = resolveProfile(agent(), versionless);
    expect(unknown.diagnostics.map((d) => d.code)).toContain("version_unknown");
    expect(resolveProfile(agent(), { ...facts, agent_version: "0.9.0" }).withheld.find((w) => w.capability === "session.steering@1")?.reasons).toEqual(["unsupported_version"]);
  });

  test("conditions on facts; undeclared capabilities are withheld as not supported; external sessions are read-only", () => {
    expect(resolveProfile(agent(), { ...facts, facts: { mode: "plan" } }).withheld.find((w) => w.capability === "session.interrupt@1")?.reasons).toEqual(["condition_failed"]);
    expect(Object.hasOwn(resolveProfile(agent(), facts).capabilities, "session.interrupt@1")).toBe(true);
    expect(resolveProfile(agent(), facts).withheld.find((w) => w.capability === "session.prompt@1")?.reasons).toEqual(["not_supported_by_agent"]);
    const external = resolveProfile(agent(), { ...facts, external: true });
    expect(external.withheld.filter((w) => w.capability === "session.steering@1" || w.capability === "session.fork@1").map((w) => [w.capability, w.reasons])).toEqual([
      ["session.fork@1", ["external_session"]],
      ["session.steering@1", ["external_session"]],
    ]);
    expect(resolveProfile(agent(), { ...facts, terminal_writable: false }).withheld.find((w) => w.capability === "session.steering@1")?.reasons).toEqual(["read_only_terminal"]);
  });
});

describe("input text", () => {
  test("terminal files stay on their own lines, even without text or with a staged image and a workspace mention", () => {
    const file = { type: "attachment", ref: "a", name: "oversize.png", mime: "image/png" } as const;
    const attachments = { a: "/uploads/large image.png", b: "/uploads/b", img: "/uploads/i.png" };
    expect(composeInputText([file], attachments, terminalReferences)).toBe("Attachment: /uploads/large image.png");
    expect(composeInputText([{ type: "text", text: "" }, file], attachments, terminalReferences)).toBe("Attachment: /uploads/large image.png");
    const parts = [
      file,
      { type: "text", text: " first  \nline " },
      { type: "attachment", ref: "missing", name: "unstaged" },
      { type: "text", text: "  second" },
      { type: "file", path: "src/app.ts" },
      { type: "attachment", ref: "b", name: "notes" },
      { type: "image", ref: "img", mime: "image/png" },
    ] as const;
    const text = composeInputText(parts, attachments, terminalReferences);
    expect(text).toBe(" first  \nline \n  second @src/app.ts /uploads/i.png\nAttachment: /uploads/large image.png\nAttachment: /uploads/b");
    const pieces = inputPieces({ input_id: "i", parts, text, attachments });
    expect(pieces.map((p) => p.text).join("")).toBe(text);
    expect(pieces.filter((p) => p.text.startsWith("/")).map((p) => p.text)).toEqual(["/uploads/i.png"]);
  });

  test("parts in order: text as it is, references and staged attachments written the adapter's way, attachments not staged left out", () => {
    const parts = [
      { type: "text" as const, text: "explain" },
      { type: "file" as const, path: "src/app.ts" },
      { type: "text" as const, text: "and" },
      { type: "text" as const, text: "this" },
      { type: "image" as const, ref: "u1", mime: "image/png" },
      { type: "attachment" as const, ref: "u2", name: "notes.pdf" },
    ];
    expect(composeInputText(parts, { u1: "/path/to/repo/.uploads/u1.png" })).toBe("explain @src/app.ts and\nthis @/path/to/repo/.uploads/u1.png");
    const style = { file: (p: string) => `[${p}]`, attachment: (p: string, part: { type: string }) => `<${part.type}:${p}>` };
    expect(composeInputText(parts, { u1: "/u/1", u2: "/u/2" }, style)).toBe("explain [src/app.ts] and\nthis <image:/u/1> <attachment:/u/2>");
    expect(
      composeInputText([
        { type: "text", text: "a" },
        { type: "text", text: "b" },
      ]),
    ).toBe("a\nb");
  });
});
