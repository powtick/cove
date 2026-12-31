import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { recordObject } from "@agent-bridge/adapter";
import { World } from "@agent-bridge/conformance";
import type { ScreenSnapshot } from "@agent-bridge/term";
import { agy, parseScreen, transcriptPath } from "../src/index.js";

// Local 1.6.6 PTY, 385 synthetic conversations. /resume took the paste as a search
// while leaving the empty composer in view. The last two frames are after it closed.
const screen = (name: string): ScreenSnapshot => JSON.parse(readFileSync(join(import.meta.dir, "screens", `${name}.json`), "utf8"));
const loading = screen("history-loading");
const ready = screen("startup-ready");
const pasted = screen("startup-pasted");
const draft = (text: string) => ({ ...pasted, lines: pasted.lines.map((line) => line.replace("startup probe", text)) });
const first = "startup probe";
const prompt = (id: string, text = id) => ({ input_id: id, parts: [{ type: "text" as const, text }] });
const paste = "\x1b[200~startup probe\x1b[201~";

async function launch() {
  const world = new World({
    adapters: [agy],
    config: { allow_untested_writes: true, startup_timeout_ms: 10000, lifecycle: { agents: [{ id: "agy", version: "1.6.6" }] } },
    launch: () => ({ ok: true, run: "one", terminal: { writable: true, cols: 100, rows: 30, screen: true } }),
  });
  const phone = await world.connect("phone");
  const created = (await phone.call("session/create", { agent: "agy", idempotency_key: "new", first_input: prompt("first", first) })) as { session: { id: string } };
  const session = created.session.id;
  await phone.subscribe(session);
  await world.output(session, "\x1b[?2004h\x1b]7501;state=idle:app=antigravity\x07");
  return {
    world,
    session,
    view: () => phone.snapshot(session),
    show: (s: ScreenSnapshot) => world.screen(session, s),
    typed: () => world.typed(session),
    send: (id: string, text = id) => phone.call("session/prompt", { session, ...prompt(id, text) }),
  };
}

test("conversation loading blocks the first input through early idle, search and the loaded picker", async () => {
  const { show, world, typed, view } = await launch();
  expect(parseScreen(loading)).toMatchObject({ input: { ready: false }, blocker: { kind: "loading" } });
  await show(loading);
  await show(screen("history-search"));
  await world.advance(16000);
  expect(view().inputs[0]?.state).toBe("queued");
  expect(typed()).toBe("");
  await show(screen("history-picker"));
  expect(typed()).toBe("");
  await show(screen("ready"));
  expect(typed()).toBe(paste);
  await show(pasted);
  expect(typed()).toBe(`${paste}\r`);
});

test("history text in a draft or transcript is not a loading screen", () => {
  expect(parseScreen(draft("Loading conversations...")).input?.ready).toBe(true);
  expect(parseScreen({ ...ready, lines: ["  Conversations", "  Loading conversations...", ...ready.lines] }).input?.ready).toBe(true);
});

test("history opening during sign-in returns the untouched first prompt to the front of the queue", async () => {
  const { show, world, send, view, typed } = await launch();
  await show(ready);
  await send("next");
  await show(loading);
  await world.advance(16000);
  expect(typed()).toBe("");
  expect(view().inputs).toMatchObject([
    { id: "first", state: "queued", position: 1 },
    { id: "next", state: "queued", position: 2 },
  ]);
  expect(view().session.queue_paused).toBeUndefined();
  await show(screen("ready"));
  await show(pasted);
  expect(typed()).toBe(`${paste}\r`);
});

test("without a banner or model, a missing paste is cleared and retried before a single Enter", async () => {
  const { world, session, typed, show } = await launch();
  await show(ready);
  await world.advance(15000);
  expect(typed()).toBe(paste);
  await world.advance(3000);
  expect(typed()).toBe(`${paste}\x15${paste}`);
  await show(pasted);
  await show(pasted);
  expect(typed()).toBe(`${paste}\x15${paste}\r`);
  expect((await world.store.readRaw(session)).filter((r) => r.channel === "input" && recordObject(r)?.text === first)).toHaveLength(1);
});

test("a never-visible draft has a finite budget, stays visible as uncertain and releases the next prompt", async () => {
  const { show, world, typed, view, send } = await launch();
  await show(screen("ready"));
  await send("next");
  for (let i = 0; i < 3; i++) await world.advance(3000);
  expect(typed().split(paste)).toHaveLength(4);
  expect(typed()).not.toContain("\r");
  expect(typed()).toEndWith("\x1b[200~next\x1b[201~");
  expect(view().inputs).toMatchObject([
    { id: "first", state: "unknown", error: { name: "paste_unconfirmed" } },
    { id: "next", state: "sending" },
  ]);
  expect(view().session.queue_paused).toBeUndefined();
  await show(draft("next"));
  expect(typed()).toEndWith("next\x1b[201~\r");
});

test("a verified submission times out without blocking a follower or resending the first", async () => {
  const { show, world, typed, view, send } = await launch();
  await show(screen("ready"));
  await show(pasted);
  await send("next");
  await show(screen("ready"));
  await world.advance(14999);
  expect(typed()).toBe(`${paste}\r`);
  await world.advance(1);
  expect(view().inputs[0]).toMatchObject({ state: "unknown", error: { name: "timed_out" } });
  expect(view().session.queue_paused).toBeUndefined();
  expect(await send("first", first)).toMatchObject({ state: "unknown", replayed: true });
  expect(typed()).toBe(`${paste}\r\x1b[200~next\x1b[201~`);
});

test("slow delivery still confirms the original id while the follower is only a draft", async () => {
  const { show, world, session, typed, view, send } = await launch();
  await show(screen("ready"));
  await show(pasted);
  await send("next");
  await world.advance(60000);
  expect(view().inputs[0]?.state).toBe("unknown");
  expect(typed()).toBe(`${paste}\r`);
  await show(screen("ready"));
  const withNext = `${paste}\r\x1b[200~next\x1b[201~`;
  expect(typed()).toBe(withNext);
  const path = transcriptPath("/path/to/user", "conv");
  await world.hook("agy", { hookEventName: "SessionStart", conversationId: "conv", transcriptPath: path, lastUserInput: first }, session);
  await world.append(path, {
    step_index: 0,
    source: "USER_EXPLICIT",
    type: "USER_INPUT",
    status: "DONE",
    created_at: "2026-12-18T23:27:32Z",
    content: `<USER_REQUEST>\n${first}\n</USER_REQUEST>`,
  });
  expect(await send("first", first)).toMatchObject({ state: "delivered", replayed: true });
  expect(view().items.filter((i) => i.body.type === "user_message")).toMatchObject([{ body: { input_id: "first", origin: "client" } }]);
  expect(typed()).toBe(withNext);
  await show(draft("next"));
  expect(typed()).toBe(`${withNext}\r`);
});

test("a dialog, local typing, an unrelated draft or two copies never authorize Enter or a destructive retry", async () => {
  for (const change of ["dialog", "local", "different", "doubled"]) {
    const { show, world, session, typed } = await launch();
    await show(screen("ready"));
    if (change === "local") {
      await world.bridge.onLocalInput(session);
      await world.advance(4000);
    }
    await show(change === "dialog" ? screen("permission") : change === "local" ? pasted : draft(change === "different" ? "my local draft" : first + first));
    await world.advance(16000);
    expect(typed()).toBe(paste);
  }
});

test("an early model label does not authorize a partial paste, and retry waits for the cleared box", async () => {
  const { world, show, typed } = await launch();
  await show(screen("ready"));
  await show(draft("startup"));
  expect(typed()).toBe(paste);
  await world.advance(3000);
  expect(typed()).toBe(`${paste}\x15`);
  await show(ready);
  expect(typed()).toBe(`${paste}\x15${paste}`);
  await show(pasted);
  expect(typed()).toBe(`${paste}\x15${paste}\r`);
});

test("redraws cannot extend the paste budget", async () => {
  const { world, show, typed, view } = await launch();
  await show(screen("ready"));
  for (let t = 0; t < 9; t++) {
    await world.advance(1000);
    await show(ready);
  }
  expect(view().inputs[0]).toMatchObject({ state: "unknown", error: { name: "paste_unconfirmed" } });
  expect(typed()).not.toContain("\r");
});

test("history taking the paste into search does not submit it or clear the search", async () => {
  const { world, show, typed, view } = await launch();
  await show(screen("ready"));
  await show(screen("history-search"));
  await world.advance(15000);
  expect(typed()).toBe(paste);
  expect(view().inputs[0]).toMatchObject({ state: "unknown", error: { name: "paste_unconfirmed" } });
  expect(view().session.queue_paused).toBeUndefined();
});
