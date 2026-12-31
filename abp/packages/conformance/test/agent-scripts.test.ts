/**
 * Capability cases on the real agents' recordings, through their
 * fixture-driven scripts. Until their decoders exist (steps 4 to 7) most
 * cases fail; `adapters/<agent>/test/cases.json` lists which, so a case that
 * starts to pass (or stops) shows up here. `bun tools/fixtures/agent-cases.ts`
 * writes the file again.
 */
import { describe, expect, test } from "bun:test";

import { existsSync, readdirSync } from "node:fs";

import { SessionResultSchema } from "@agent-bridge/protocol";
import { agentScripts, caseKey, type Fixture, lastTyped, scriptKit, World } from "../src/index.js";
import { nodeFs, ROOT } from "./node-fs.js";

const entries = await agentScripts({ root: ROOT, fs: nodeFs, importScript: (path) => import(path) });

test("a menu's Enter is separate from the next paste, including its file lines", () => {
  const text = "hello\rAttachment: /files/error report.log";
  expect(lastTyped(["1\r", `\x1b[200~${text}\x1b[201~`, "\r"])).toBe("hello\nAttachment: /files/error report.log");
  expect(lastTyped(["1\r", text, "\r"])).toBe("hello\nAttachment: /files/error report.log");
});

describe("script terminal size", () => {
  const excerpt: Fixture = {
    id: { agent: "echo", version: "1.0.0", scenario: "excerpt" },
    dir: "/fixtures/echo/1.0.0/excerpt",
    meta: { agent: "echo", agent_version: "1.0.0", source: "terminal" },
    raw: [{ channel: "transcript", seq: 1, data: { text: "excerpt" } }],
    screens: [],
  };
  const recording = { ...excerpt, id: { ...excerpt.id, scenario: "recording" }, meta: { ...excerpt.meta, cols: 100, rows: 30 }, bridge: [] };

  test("decoder excerpts stay readable without constraining the terminal size", () => {
    const only = scriptKit("echo", "1.0.0", [excerpt]);
    expect(only.raw("excerpt")).toBe(excerpt.raw);
    expect(() => only.size).toThrow("no bridge recording");
    const kit = scriptKit("echo", "1.0.0", [excerpt, recording]);
    expect(kit.raw("excerpt")).toBe(excerpt.raw);
    expect(kit.size).toEqual({ cols: 100, rows: 30 });
    const wide = { ...excerpt, meta: { ...excerpt.meta, cols: 120, rows: 36 } };
    expect(scriptKit("echo", "1.0.0", [wide, recording]).size).toEqual(kit.size);
  });

  test("bridge recordings must agree on one declared size", () => {
    const wide = { ...excerpt, bridge: [], meta: { ...excerpt.meta, cols: 120, rows: 36 } };
    expect(() => scriptKit("echo", "1.0.0", [recording, wide])).toThrow("100x30, 120x36");
    expect(() => scriptKit("echo", "1.0.0", [recording, { ...excerpt, bridge: [] }])).toThrow("100x30, ?x?");
  });
});

test("every adapter directory with recordings has a fixture-driven script", () => {
  const withScript = readdirSync(`${ROOT}/adapters`, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith("_") && existsSync(`${ROOT}/adapters/${e.name}/test/script.ts`))
    .map((e) => e.name);
  expect(entries.map((e) => e.dir).sort()).toEqual(withScript.sort());
});

for (const entry of entries) {
  describe(`capability cases on ${entry.dir} ${entry.version} recordings`, () => {
    test("cases.json was written for these recordings", () => {
      expect(entry.expectations?.version).toBe(entry.version);
      const skipped = entry.cases.filter((c) => c.skip !== undefined).map((c) => [caseKey(c), c.skip]);
      expect(entry.expectations?.skipped).toEqual(Object.fromEntries(skipped));
    });
    const { script } = entry;
    const waitForPrompt = script.agent.forms.terminal?.sources.screen?.waitForPrompt;
    const { dialog, ready, deliver } = script;
    if (waitForPrompt && dialog && ready && deliver) {
      test("folder trust: the first input waits through the redraw, then submits exactly once", async () => {
        const agent = script.agent.id;
        const world = new World({
          adapters: [script.agent],
          config: { lifecycle: { agents: [{ id: agent, version: entry.version }] }, startup_timeout_ms: 10_000, status_min_interval_ms: 0 },
          launch: () => ({ ok: true, run: "run", terminal: { writable: true, screen: true, cols: 100, rows: 30 } }),
        });
        const phone = await world.connect("phone", { "session.status@1": {} });
        const first_input = { input_id: "first", parts: [{ type: "text" as const, text: "hello" }] };
        const session = SessionResultSchema.parse(await phone.call("session/create", { agent, idempotency_key: "new", first_input })).session.id;
        await phone.subscribe(session);
        const interaction = await dialog(world, session);
        const view = () => phone.snapshot(session);
        const card = view().interactions.find((i) => i.id === interaction)!;
        const option = card.options.find((o) => o.persists && o.kind === "allow_always")!.id;
        expect(world.typed(session)).toBe("");
        expect(phone.engine.status(session)?.awaiting_prompt).toBe(true);
        const answer = phone.send({ method: "interaction/respond", params: { session, interaction, occurrence: card.occurrence, option, allow_persist: true } });
        await world.settle();
        const keys = world.typed(session);
        expect(keys).toEndWith("\r");
        expect(keys).not.toContain("hello");
        // The dialog has gone, but the terminal has not yet enabled paste or drawn its input box.
        await world.screen(session, { cols: 100, rows: 30, cursor: { row: 0, col: 0 }, lines: [""] });
        expect(phone.answers.get(answer)?.ok).toBe(true);
        expect(world.typed(session)).toBe(keys);
        expect(view().inputs).toMatchObject([{ id: "first", state: "queued" }]);
        expect(phone.engine.status(session)?.awaiting_prompt).toBe(true);
        await world.output(session, "\x1b[?2004h");
        await ready(world, session);
        // Some adapters wait for the pasted draft before sending the submit key.
        const draft = `${keys}\x1b[200~hello\x1b[201~`;
        if (world.typed(session) === draft) await script.inputBox?.(world, session, "hello");
        expect(world.typed(session)).toBe(`${draft}\r`);
        expect(phone.engine.status(session)?.awaiting_prompt).toBeUndefined();
        expect(view().inputs).toMatchObject([{ id: "first", state: "sending" }]);
        await deliver(world, session);
        expect(view().inputs).toEqual([]);
        expect(view().items.filter((i) => i.body.type === "user_message" && "input_id" in i.body && i.body.input_id === "first")).toHaveLength(1);
      });
    } else if (waitForPrompt) {
      test.skip("folder trust (the script needs dialog, ready and deliver)", () => undefined);
    }
    const advance = script.background;
    if (advance) {
      test("background-multiple spans two distinct live commands and both completions", async () => {
        const world = new World({ adapters: [script.agent] });
        const session = await script.start(world);
        const client = await world.connect("phone");
        await client.subscribe(session);
        await advance(world, session, "background-multiple", "start");
        const active = client.snapshot(session).session.state.background;
        expect(active?.count).toBe(2);
        const ids = active?.tasks?.filter((t) => t.kind === "shell").map((t) => t.id);
        expect(new Set(ids).size).toBe(2);
        await advance(world, session, "background-multiple", "finish");
        const finished = client.snapshot(session).session.state.background;
        expect(finished?.count ?? 0).toBe(0);
        expect(finished?.tasks ?? []).toHaveLength(0);
      });
    }
    for (const c of entry.cases) {
      const key = caseKey(c);
      if (c.skip !== undefined) {
        test.skip(`${key} (${c.skip})`, () => undefined);
        continue;
      }
      const failing = entry.expectations?.failing[key];
      if (failing !== undefined) test.failing(`${key} (fails for now: ${failing})`, () => c.run());
      else if (entry.expectations?.passing.includes(key) !== true) test(`${key} (not in cases.json: run \`bun tools/fixtures/agent-cases.ts\`)`, () => c.run());
      else test(key, () => c.run());
    }
  });
}
