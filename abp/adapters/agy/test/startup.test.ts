import { expect, test } from "bun:test";
import { recordObject } from "@agent-bridge/adapter";
import { parseScreen, transcriptPath } from "../src/index.js";
import { draft, first, launch, paste, pasted, ready, screen } from "./startup-world.js";

const loading = screen("history-loading");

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

test.each(["local", "remote"])("%s typing interrupts a pasted draft and invalidates the empty screen for the follower", async (source) => {
  const { world, session, phone, show, send, typed, view } = await launch();
  const { channel } = (await phone.call("terminal/attach", { session })) as { channel: number };
  await show(screen("ready"));
  await send("next");
  if (source === "remote") phone.type(channel, "q");
  else await world.bridge.onLocalInput(session);
  await world.settle();
  const before = source === "remote" ? `${paste}q` : paste;
  expect(typed()).toBe(before);
  await world.advance(4000);
  expect(typed()).toBe(before);
  expect(view().inputs).toMatchObject([
    { id: "first", state: "unknown", error: { name: "local_input" } },
    { id: "next", state: "queued" },
  ]);
  await show(draft("q"));
  expect(typed()).toBe(before);
  await show(screen("ready"));
  expect(typed()).toBe(`${before}\x1b[200~next\x1b[201~`);
});

test.each(["personal", "trust"])("typing just before the sign-in deadline protects %s through the input hold", async (change) => {
  const { show, world, session, typed, send, view } = await launch();
  await show(ready);
  await send("next");
  await world.advance(14900);
  await world.bridge.onLocalInput(session);
  await world.advance(100);
  await show(change === "personal" ? draft("personal") : screen("trust"));
  await world.advance(1600);
  expect(typed()).toBe("");
  expect(view().session.queue_paused).toBeUndefined();
  expect(view().inputs).toMatchObject([
    { id: "first", state: "queued" },
    { id: "next", state: "queued" },
  ]);
  if (change === "personal") {
    await show(screen("ready"));
    expect(typed()).toBe(paste);
  }
});

test("losing the screen during sign-in defers the untouched prompt until a fresh empty frame", async () => {
  const { show, world, send, typed, view } = await launch();
  await show(ready);
  await send("next");
  await show({ ...ready, lines: ready.lines.map(() => "") });
  await world.advance(3500);
  expect(view().session.queue_paused).toBeUndefined();
  expect(view().inputs).toMatchObject([
    { id: "first", state: "queued" },
    { id: "next", state: "queued" },
  ]);
  expect(typed()).toBe("");
  await show(screen("ready"));
  expect(typed()).toBe(paste);
  await show(pasted);
  expect(typed()).toBe(`${paste}\r`);
});

test("a genuine staging failure still pauses before the verified draft starts", async () => {
  const { show, phone, session, world, view, typed } = await launch();
  world.unstageable.add("notes");
  await show(screen("ready"));
  await show(pasted);
  await show(screen("ready"));
  await phone.call("session/prompt", { session, input_id: "notes", parts: [{ type: "attachment", name: "notes.txt", ref: "notes" }] });
  await world.advance(15000);
  expect(typed()).toBe(`${paste}\r`);
  expect(view().session.queue_paused).toEqual({ reason: "send_failed", input_id: "notes" });
  expect(view().inputs.find((i) => i.id === "notes")).toMatchObject({ state: "failed", retryable: true, error: { name: "attachment_unavailable" } });
});
