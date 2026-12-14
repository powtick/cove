import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { World } from "@agent-bridge/conformance";
import type { ScreenSnapshot } from "@agent-bridge/term";

import { codex } from "../src/index.js";

const timeout = 10_000;
const terminal = { writable: true, cols: 100, rows: 30, screen: true };

async function launch() {
  const world = new World({
    adapters: [codex],
    config: { status_min_interval_ms: 0, startup_timeout_ms: timeout, lifecycle: { agents: [{ id: "codex", version: "0.167.0" }] } },
    launch: () => ({ ok: true, run: "one", terminal }),
  });
  const phone = await world.connect("phone", { "session.status@1": {} });
  const created = (await phone.call("session/create", {
    agent: "codex",
    idempotency_key: "launch",
    first_input: { input_id: "first", parts: [{ type: "text", text: "first prompt" }] },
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
  expect(snapshot().session.queue_paused).toEqual({ reason: "restarted" });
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
  expect(next.typed(session)).toBe("");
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
