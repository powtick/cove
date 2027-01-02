import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { World } from "@agent-bridge/conformance";
import type { InputPart } from "@agent-bridge/protocol";
import type { ScreenSnapshot } from "@agent-bridge/term";

import { codex, parseScreen, TESTED_VERSIONS } from "../src/index.js";

const timeout = 10_000;
const terminal = { writable: true, cols: 100, rows: 30, screen: true };

async function launch({ version = "0.167.0", parts = [{ type: "text", text: "first prompt" }], wait = true }: { version?: string; parts?: InputPart[]; wait?: boolean } = {}) {
  const world = new World({
    adapters: [codex],
    config: { status_min_interval_ms: 0, ...(wait && { startup_timeout_ms: timeout }), lifecycle: { agents: [{ id: "codex", version }] } },
    launch: () => ({ ok: true, run: "one", terminal }),
  });
  const phone = await world.connect("phone", { "session.status@1": {} });
  const created = (await phone.call("session/create", {
    agent: "codex",
    idempotency_key: "launch",
    first_input: { input_id: "first", parts },
  })) as { session: { id: string } };
  const session = created.session.id;
  await phone.subscribe(session);
  const view = () => phone.snapshot(session);
  const screen = (lines: string[]) => world.screen(session, { cols: terminal.cols, rows: terminal.rows, cursor: { row: 0, col: 0 }, lines });
  const recover = async () => {
    const next = world.restart();
    await next.open({ id: session, agent: "codex", terminal, reattach: { run: view().session.run!.id } });
    const client = await next.connect("reconnected", { "session.status@1": {} });
    await client.subscribe(session);
    return { next, snapshot: () => client.snapshot(session), status: () => client.engine.status(session) };
  };
  return { world, phone, session, view, screen, recover };
}

const fixtureVersion = TESTED_VERSIONS.at(-1)!;
const banner = `  >_ OpenAI Codex (v${fixtureVersion})`;
const loading = "     loading";
const logo = ["     ⠁⠂⠄", "   \u2800⣿ ⠈", "      ⡀⢀"] as const;
const status = "  GPT-6-Luna default · /path/to/repo";

function composer(above: string[], draft = "", below: string[] = []): ScreenSnapshot {
  const lines = [...above, `› ${draft || "Ask Codex to do anything"}`, "", ...below, "  ? for shortcuts"];
  return {
    cols: terminal.cols,
    rows: lines.length,
    lines,
    cursor: { row: above.length, col: 2 },
    styles: lines.map((line, row) => (row === above.length && !draft ? [{ start: 2, length: line.length - 2, dim: true }] : [])),
  };
}

test("the text-only startup composer keeps the version and any draft while the prompt is unavailable", () => {
  expect(parseScreen(composer([" ", banner, loading, "", " "]))).toMatchObject({ input: { ready: false, empty: true }, observed: { version: fixtureVersion } });
  expect(parseScreen(composer([banner, loading, ...logo], "local draft")).input).toEqual({ ready: false, empty: false, text: "local draft" });
});

test("loading in a live prompt, transcript or tool output leaves the prompt available", () => {
  for (const snapshot of [
    composer([]),
    composer([loading]),
    composer(["  >_ OpenAI Codex (v0.167.0)", "     /path/to/repo"]),
    composer([banner, "     /path/to/repo"], "loading"),
    composer([banner, "     /path/to/repo", "› loading", "• Done"]),
    composer(["• Tool output", banner, loading]),
    composer([banner, loading, ...logo, "• Done"]),
    composer([banner, loading, "  ⠙ Working"]),
    composer([banner, "     /path/to/repo", ...logo]),
    composer([banner, "", loading]),
    composer([banner, "     loading files"]),
    composer([banner, loading, ...logo], "", [status]),
  ]) {
    const state = parseScreen(snapshot);
    expect(state.input?.ready).toBe(true);
    expect(state.blocker).toBeUndefined();
  }
});

test("the first prompt waits for the full composer and both image markers before submitting once", async () => {
  const text = "Compare the two images. ".padEnd(677, "x");
  const images = ["left.jpg", "right.jpg"];
  const { world, phone, session, view } = await launch({
    version: fixtureVersion,
    parts: [{ type: "text", text }, ...images.map((ref) => ({ type: "image" as const, ref, mime: "image/jpeg" }))],
  });
  await world.output(session, "\x1b[?2004h");
  const above = Array<string>(33).fill("");
  above[1] = banner;
  above[2] = loading;
  above[9] = logo[0];
  above[17] = logo[1];
  above[25] = logo[2];
  await world.screen(session, { ...composer(above), cols: 120 });
  expect(world.typed(session)).toBe("");
  await world.output(session, "\x1b]7501;state=idle:app=codex\x1b\\");
  above[17] = "    ⠈⠐ ⠁";
  await world.screen(session, { ...composer(above), cols: 120 });
  await world.advance(5001);
  expect(phone.engine.status(session)?.awaiting_prompt).toBe(true);
  expect(view().inputs).toMatchObject([{ id: "first", state: "queued" }]);
  expect(world.staged).toEqual([]);
  expect(world.typed(session)).toBe("");

  const ready = JSON.parse(readFileSync(join(import.meta.dir, "../../../fixtures/codex", fixtureVersion, "attach-image/screens/001-ready.json"), "utf8")) as ScreenSnapshot;
  await world.screen(session, ready);
  expect(phone.engine.status(session)?.awaiting_prompt).toBeUndefined();
  expect(world.staged).toEqual(images);
  const paths = images.map((ref) => `${world.stagingDir}/${ref}`);
  const pasted = [text, ...paths].map((part) => `\x1b[200~${part}\x1b[201~`).join(" ");
  expect(world.typed(session)).toBe(pasted);
  await world.screen(session, composer([], "[Image #1]", [status]));
  expect(world.typed(session)).toBe(pasted);
  const attached = composer([], "[Image #1] [Image #2]", [status]);
  await world.screen(session, attached);
  await world.screen(session, attached);
  expect(world.typed(session)).toBe(`${pasted}\r`);
  expect(view().inputs).toMatchObject([{ id: "first", state: "sending" }]);

  const thread = "01a20000-0000-7000-8000-000000000001";
  const path = `${world.home}/.codex/sessions/2026/01/01/rollout-2026-01-01T00-00-00-${thread}.jsonl`;
  await world.hook("codex", { hook_event_name: "SessionStart", session_id: thread, transcript_path: path, source: "startup" }, session);
  const content = [{ type: "text", text: `${text} [Image #1] [Image #2]` }, ...paths.map((path) => ({ type: "local_image", path }))];
  await world.append(path, { type: "event_msg", ordinal: 1, payload: { type: "item_completed", turn_id: "turn", item: { type: "UserMessage", id: "user", content } } });
  expect(view().turns).toMatchObject([{ input: "first" }]);
  expect(view().items).toMatchObject([{ body: { type: "user_message", input_id: "first", attachments: [{ kind: "image" }, { kind: "image" }] } }]);
  expect(view().inputs).toEqual([]);
  expect(world.typed(session)).toBe(`${pasted}\r`);
});

test("an early idle signal keeps the first text prompt queued even without a startup timer", async () => {
  const { world, session, view } = await launch({ version: fixtureVersion, wait: false });
  await world.screen(session, composer([banner, loading]));
  await world.output(session, "\x1b]7501;state=idle:app=codex\x1b\\");
  expect(view().session.state.activity).toBe("idle");
  expect(world.typed(session)).toBe("");
  expect(view().inputs).toMatchObject([{ id: "first", state: "queued" }]);
  await world.screen(session, composer([banner, "     /path/to/repo"]));
  expect(world.typed(session)).toBe("first prompt\r");
});

test("the terminal's thread name follows native renames without copying the directory or activity", async () => {
  const { world, phone, session, view } = await launch();
  const ready = JSON.parse(readFileSync(join(import.meta.dir, "screens/ready.json"), "utf8")) as ScreenSnapshot;
  const named = JSON.parse(readFileSync(join(import.meta.dir, "screens/rewound.json"), "utf8")) as ScreenSnapshot;
  const show = (title: string) => world.screen(session, { ...ready, title });
  await world.screen(session, ready);
  expect(view().session.title).toBeUndefined();
  await world.screen(session, named);
  expect(view().session).toMatchObject({ title: "Reply with exactly one", title_source: "agent" });
  for (const title of ["⠋ repo", "[ ! ] Action Required | repo", "[ . ] Action Required | repo", "repo", ""]) await show(title);
  expect(view().session.title).toBe("Reply with exactly one");
  await show("⠋ New thread name | repo");
  expect(view().session).toMatchObject({ title: "New thread name", title_source: "agent" });
  await show("[ ! ] Action Required | New thread name | repo");
  expect(view().session).toMatchObject({ title: "New thread name", title_source: "agent" });
  await phone.call("session/set_meta", { session, title: "Mine" });
  await show("Another name | repo");
  expect(view().session).toMatchObject({ title: "Mine", title_source: "user" });
});

test("reattaching to a working agent with a queued prompt skips the startup wait", async () => {
  const { world, session, recover } = await launch();
  await world.output(session, "\x1b]7501;state=working:app=codex\x1b\\");
  const { next, snapshot, status } = await recover();
  expect(status()?.awaiting_prompt).toBeUndefined();
  expect(snapshot().session.state.activity).toBe("working");
  expect(snapshot().session.queue_paused).toBeUndefined();
  await next.advance(timeout * 2);
  expect(snapshot().session.state.startup_blocked).toBeUndefined();
  expect(snapshot().inputs).toMatchObject([{ id: "first", state: "queued" }]);
  expect(next.typed(session)).toBe("");
});

test("reattaching restarts an unexplained startup wait until the agent reports work", async () => {
  const { world, session, screen, recover } = await launch();
  await screen(["Unrecognized startup menu"]);
  await world.advance(timeout - 1);
  const { next, snapshot, status } = await recover();
  expect(status()?.awaiting_prompt).toBe(true);
  await next.advance(timeout - 1);
  expect(snapshot().session.state.startup_blocked).toBeUndefined();
  await next.advance(1);
  expect(snapshot().session.state.startup_blocked).toBe(true);
  await next.output(session, "\x1b]7501;state=working:app=codex\x1b\\");
  expect(snapshot().session.state.activity).toBe("working");
  expect(status()?.awaiting_prompt).toBeUndefined();
  expect(snapshot().session.state.startup_blocked).toBeUndefined();
  await next.output(session, "\x1b]7501;state=idle:app=codex\x1b\\");
  await next.advance(timeout);
  expect(snapshot().session.state.startup_blocked).toBeUndefined();
  expect(next.typed(session)).toBe("first prompt\r");
});

test("an unknown startup screen holds every prompt even if a status report says idle", async () => {
  const { world, phone, session, screen, view } = await launch();
  expect(view().session.state.presence).toBe("live");
  expect(phone.engine.status(session)?.awaiting_prompt).toBe(true);
  await screen(["Unrecognized startup menu"]);
  await world.output(session, "\x1b]7501;state=idle:app=codex\x1b\\");
  await world.advance(timeout - 1);
  expect(view().session.state.startup_blocked).toBeUndefined();
  await world.advance(1);
  expect(view().session.state.startup_blocked).toBe(true);
  expect(await phone.call("session/prompt", { session, input_id: "second", parts: [{ type: "text", text: "next" }] })).toMatchObject({ state: "queued" });
  await world.advance(20_000);
  expect(phone.engine.status(session)?.awaiting_prompt).toBe(true);
  expect(view().inputs.map((input) => input.state)).toEqual(["queued", "queued"]);
  expect(world.typed(session)).toBe("");
  await world.screen(session, JSON.parse(readFileSync(join(import.meta.dir, "screens/ready.json"), "utf8")) as ScreenSnapshot);
  expect(view().session.state.startup_blocked).toBeUndefined();
  expect(phone.engine.status(session)?.awaiting_prompt).toBeUndefined();
  expect(world.typed(session)).toContain("first prompt");
  expect(world.typed(session)).not.toContain("next");
});

test("a native trust interaction supersedes the warning and a local answer still waits for the prompt", async () => {
  const { world, phone, session, screen, view } = await launch();
  await world.advance(timeout);
  expect(view().session.state.startup_blocked).toBe(true);
  await screen([
    "  Hooks need review",
    "  2 hooks are new or changed.",
    "› 1. Review hooks",
    "  2. Trust all and continue",
    "  3. Continue without trusting (hooks won't run)",
    "  enter confirm · esc skip",
  ]);
  await world.advance(timeout * 2);
  expect(view().session.state.startup_blocked).toBeUndefined();
  expect(view().interactions.length).toBe(1);
  expect(world.typed(session)).toBe("");
  await screen([""]);
  await world.output(session, "\x1b]7501;state=idle:app=codex\x1b\\");
  expect(phone.engine.status(session)?.awaiting_prompt).toBe(true);
  expect(view().inputs).toMatchObject([{ id: "first", state: "queued" }]);
  expect(world.typed(session)).toBe("");
  await world.screen(session, JSON.parse(readFileSync(join(import.meta.dir, "screens/ready.json"), "utf8")) as ScreenSnapshot);
  expect(world.typed(session)).toBe("first prompt\r");
});

test("a command may run for hours: the session is working for as long as the screen shows it", async () => {
  const { world, session, view } = await launch({ version: fixtureVersion, wait: false });
  const recorded = JSON.parse(readFileSync(join(import.meta.dir, "../../../fixtures/codex", fixtureVersion, "queue-recalled/screens/001-queued.json"), "utf8")) as ScreenSnapshot;
  await world.output(session, "\x1b]7501;state=working:app=codex\x1b\\");
  await world.screen(session, recorded);
  for (let i = 0; i < 4; i++) {
    await world.advance(31 * 60_000);
    expect(view().session.state).toMatchObject({ presence: "live", activity: "working", fresh: true });
  }
  // Nothing shows it any more and nothing said that it ended.
  await world.screen(session, { ...recorded, lines: recorded.lines.map((line) => (/Working \(/.test(line) ? "" : line)) });
  await world.advance(31 * 60_000);
  expect(view().session.state).toMatchObject({ activity: "unknown", fresh: false });
});
