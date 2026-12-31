import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { recordObject } from "@agent-bridge/adapter";
import { loadFixture, replayBridge, replaySettingsOf, scriptKit, World } from "@agent-bridge/conformance";
import { knownEvent } from "@agent-bridge/protocol";
import type { ScreenSnapshot } from "@agent-bridge/term";

import { nodeFs, ROOT } from "../../../tools/fixtures/node-fs.js";
import { claudeCode } from "../src/index.js";
import { composer, wrappedChinese } from "./recall.js";

const ready: ScreenSnapshot = JSON.parse(readFileSync(join(import.meta.dir, "screens", "ready.json"), "utf8"));

test("the recorded client image steer stays in the running turn and leaves the queue", () => {
  const root = join(ROOT, "fixtures", claudeCode.id);
  const loaded = loadFixture(nodeFs, join(root, readdirSync(root).sort().at(-1)!, "steer-with-image"));
  if (!loaded.ok) throw new Error(loaded.error);
  const state = replayBridge(claudeCode, loaded.value.bridge!, replaySettingsOf(loaded.value)).state!;
  expect(state.turns).toHaveLength(1);
  expect(state.inputs).toEqual([]);
  expect(state.items.filter((i) => i.body.type === "user_message")).toMatchObject([
    { turn: state.turns[0]!.id, body: { delivery: "prompt" } },
    {
      turn: state.turns[0]!.id,
      body: {
        origin: "client",
        input_id: "steer-image",
        delivery: "steer",
        text: "Also add the word PIXEL after the output. [Image #1]",
        attachments: [{ kind: "image", ref: "pixel-1", mime: "image/png" }],
      },
    },
  ]);
});

async function workingSession(version: string) {
  const session = "00000000-0000-4000-8000-000000000001";
  const path = `/path/to/user/.claude/projects/-path-to-repo/${session}.jsonl`;
  const world = new World({ adapters: [claudeCode], config: { allow_untested_writes: true } });
  await world.open({ id: session, agent: claudeCode.id, native_id: session, agent_version: version, terminal: { writable: true, cols: 100, rows: 30, screen: true } });
  const hook = { session_id: session, transcript_path: path };
  await world.hook(claudeCode.id, { ...hook, hook_event_name: "SessionStart" }, session);
  await world.screen(session, ready);
  const client = await world.connect("phone");
  await client.subscribe(session);
  await world.append(path, { type: "user", uuid: "start", promptId: "turn", message: { role: "user", content: "Start work" } });
  await world.output(session, "\x1b]7501;state=working:app=claude-code\x07");
  return { world, client, session, path, hook };
}

// Claude Code 2.1.357 shows the queued rows and chord immediately above the composer.
function queuedScreen(...rows: string[]): ScreenSnapshot {
  const lines = [...ready.lines];
  const top = lines.findIndex((line) => line.startsWith("─"));
  lines.splice(top - rows.length - 1, rows.length + 1, ...rows.map((row) => "❯ " + row), "  ⎿  Queued · ctrl+x ctrl+s to send now");
  return { ...ready, lines };
}

test("two native prompts wait across a long tool, cancel is fenced and promotion sends the chord once", async () => {
  const { world, client, session } = await workingSession("2.1.353");
  for (const id of ["A", "B"]) await client.call("session/prompt", { session, input_id: id, parts: [{ type: "text", text: id }] });
  expect(world.typed(session)).toBe("A\r");
  await world.screen(session, queuedScreen("A"));
  expect(world.typed(session)).toBe("A\rB\r");
  await world.screen(session, queuedScreen("A", "B"));
  await world.advance(700_000);
  expect(client.snapshot(session).inputs).toMatchObject([
    { native: true, state: "queued", position: 1 },
    { native: true, state: "queued", position: 2 },
  ]);
  expect(await client.fails("input/cancel", { session, input_id: "B" })).toBe("input_not_editable");
  await client.call("input/send_now", { session, input_id: "B" });
  expect(world.typed(session)).toBe("A\rB\r\x18\x13");
  await world.screen(session, queuedScreen("A"));
  await world.screen(session, queuedScreen("A", "B"));
  expect(client.snapshot(session).inputs.map((i) => i.state)).toEqual(["sending", "sending"]);
});

test("send_now delivers a framed steer three and a half minutes after enqueue without pausing the queue", async () => {
  const { world, client, session, path, hook } = await workingSession("2.1.353");
  const text = '<atrium from="phone">Include the final result.</atrium>';
  const input = { session, input_id: "note", parts: [{ type: "text" as const, text }] };
  expect(await client.call("session/prompt", input)).toMatchObject({ state: "queued" });
  await world.screen(session, queuedScreen(text));
  await client.call("input/send_now", { session, input_id: input.input_id });
  expect(world.typed(session)).toEndWith(`${text}\r\x18\x13`);
  const content = `<pasted_content id="6fde">\n${text}\n</pasted_content id="6fde">`;
  await world.hook(claudeCode.id, { ...hook, hook_event_name: "UserPromptSubmit", prompt_id: "turn", prompt: content }, session);
  await world.advance(2_000);
  await world.append(path, { type: "queue-operation", operation: "enqueue", content });
  await world.advance(210_000);
  expect(client.snapshot(session).inputs).toMatchObject([{ id: input.input_id, state: "sending" }]);
  expect(client.snapshot(session).session.queue_paused).toBeUndefined();
  await world.append(
    path,
    { type: "queue-operation", operation: "remove", content, reason: "absorbed_mid_turn" },
    { type: "attachment", parentUuid: "start", uuid: "line", attachment: { type: "queued_command", prompt: content, source_uuid: "message", origin: { kind: "human" } } },
  );
  expect(await client.call("session/prompt", input)).toMatchObject({ state: "delivered", item: "message" });
  expect(client.snapshot(session).inputs).toEqual([]);
  expect(client.snapshot(session).session.queue_paused).toBeUndefined();
});

test.each(["observed", "missed"])("the native queue delivers an image at a tool boundary and releases the queue with enqueue %s", async (enqueue) => {
  const { world, client, session, path, hook } = await workingSession("2.1.346");
  const text = "这个 agent 的消息为什么一直在排队";
  const image = { type: "image" as const, ref: "screen.png", mime: "image/png" };
  const input = { session, input_id: "photo", parts: [{ type: "text" as const, text }, image] };
  expect(await client.call("session/prompt", input)).toMatchObject({ state: "queued" });
  expect(world.typed(session)).toContain(`${world.stagingDir}/${image.ref}`);
  const content = `${text} [Image #4]`;
  await world.screen(session, { ...ready, lines: ready.lines.map((line) => (line.startsWith("❯") ? `❯ ${content}` : line)) });
  expect(world.typed(session)).toEndWith("\r");
  await world.screen(session, ready);
  if (enqueue === "observed") await world.append(path, { type: "queue-operation", operation: "enqueue", content });
  else await world.screen(session, queuedScreen(content));
  await world.advance(210_000);
  expect(client.snapshot(session).inputs).toMatchObject([{ id: "photo", state: "queued", native: true }]);
  expect(client.snapshot(session).session.queue_paused).toBeUndefined();
  await client.call("session/prompt", { session, input_id: "next", parts: [{ type: "text", text: "Continue" }] });
  expect(world.typed(session)).toContain("Continue");

  const prompt = [
    { type: "text", text: content },
    { type: "image", source: { type: "base64", media_type: image.mime, data: "QUJD" } },
  ];
  await world.append(
    path,
    { type: "queue-operation", operation: "remove", content, reason: "absorbed_mid_turn" },
    { type: "attachment", parentUuid: "start", uuid: "line", attachment: { type: "queued_command", prompt, source_uuid: "message", origin: { kind: "human" } } },
  );
  expect(client.snapshot(session).items.at(-1)).toMatchObject({
    id: "message",
    turn: "turn",
    body: { type: "user_message", input_id: "photo", delivery: "steer", origin: "client", text: content, attachments: [{ kind: "image", ref: image.ref, mime: image.mime }] },
  });
  expect(await client.call("session/prompt", input)).toMatchObject({ state: "delivered", item: "message" });
  expect(client.snapshot(session).session.queue_paused).toBeUndefined();
  await world.hook(claudeCode.id, { ...hook, hook_event_name: "Stop", prompt_id: "turn" }, session);
  expect(world.typed(session)).toContain("Continue");
});

test("only send_now steers the follower past a retry awaiting its transcript, and both deliver", async () => {
  const fixtures = join(ROOT, "fixtures", claudeCode.id);
  const version = readdirSync(fixtures).sort().at(-1)!;
  const loaded = loadFixture(nodeFs, join(fixtures, version, "prompt-and-steer"));
  if (!loaded.ok) throw new Error(loaded.error);
  const { raw } = loaded.value;
  const kit = scriptKit(claudeCode.id, version, [loaded.value]);
  const hook = recordObject(raw.find((r) => r.channel === "hook")!);
  const session = String(hook.session_id);
  const world = new World({ adapters: [claudeCode] });
  await world.open({ id: session, agent: claudeCode.id, native_id: session, agent_version: version, terminal: { writable: true, cols: 100, rows: 30, screen: true } });
  await world.hook(claudeCode.id, { session_id: session, transcript_path: hook.transcript_path, hook_event_name: "SessionStart" }, session);
  await world.output(session, "\x1b]7501;state=idle:app=claude-code\x07");
  await world.screen(session, { ...ready, lines: ["◯ main", ...ready.lines.slice(1)] });
  const client = await world.connect("phone");
  await client.subscribe(session);
  const view = () => client.snapshot(session);
  const prompt = async (id: string) => {
    const data = recordObject(raw.find((r) => r.channel === "input" && recordObject(r).input_id === id)!);
    return client.call("session/prompt", { session, input_id: id, parts: [{ type: "text", text: String(data.text) }] });
  };
  await prompt("first");
  const failed = view().inputs[0]!;
  expect(failed).toMatchObject({ state: "failed", retryable: true, error: { name: "unexpected" } });
  expect(world.typed(session)).toBe("");
  await world.screen(session, ready);
  expect(await prompt("second")).toMatchObject({ state: "queued" });
  await client.call("input/resume", { session, retry: { input_id: failed.id, expected_rev: failed.rev } });
  await world.output(session, "\x1b]7501;state=working:app=claude-code\x07");
  const transcript = raw.findIndex((r) => r.channel === "transcript" && recordObject(r).type === "user");
  const steer = raw.findIndex((r) => r.channel === "input" && r.label === "steer");
  expect(steer).toBeGreaterThan(0);
  expect(transcript).toBeGreaterThan(0);
  // The second write can precede the first user line. Hold both the retry's transcript and the
  // follower's enqueue until this client has sent the steer that the enqueue acknowledges.
  const pending = Math.min(transcript, steer);
  await kit.play(world, session, raw.slice(0, pending));
  expect(world.typed(session)).not.toContain("Add green.");
  await world.screen(session, ready);
  await client.call("input/send_now", { session, input_id: "second" });
  expect(view().inputs.map((i) => i.state)).toEqual(["sending", "sending"]);
  const writes = (await world.store.readRaw(session)).filter((r) => r.channel === "input" && recordObject(r).text !== undefined);
  expect(writes.map(recordObject)).toMatchObject([
    { kind: "prompt", input_id: "first" },
    { kind: "steer", input_id: "second" },
  ]);
  const dequeue = raw.findIndex((r) => recordObject(r).operation === "dequeue");
  await kit.play(world, session, raw.slice(pending, dequeue));
  await world.advance(210_000);
  expect(view().inputs).toMatchObject([{ id: "second", state: "sending" }]);
  expect(view().session.queue_paused).toBeUndefined();
  await kit.play(world, session, raw.slice(dequeue));
  await world.advance(16_000);
  expect(view().inputs).toEqual([]);
  expect(view().session.queue_paused).toBeUndefined();
  expect(await prompt("second")).toMatchObject({ replayed: true, state: "delivered" });
  expect(view().items.map((i) => i.body)).toMatchObject([
    { input_id: "first", delivery: "prompt" },
    { input_id: "second", delivery: "queued" },
  ]);
});

test("a new steer promotes the entire visible group exactly once even during further redraws", async () => {
  const { world, client, session } = await workingSession("2.1.353");
  await client.call("session/prompt", { session, input_id: "first", parts: [{ type: "text", text: "A" }] });
  await world.screen(session, queuedScreen("A"));
  expect(await client.call("session/prompt", { session, input_id: "second", parts: [{ type: "text", text: "B" }], when_busy: "steer" })).toMatchObject({ state: "sending" });
  expect(world.typed(session)).toBe("A\rB\r");
  await world.screen(session, queuedScreen("A", "B"));
  await world.screen(session, queuedScreen("A", "B"));
  expect(world.typed(session)).toBe("A\rB\r\x18\x13");
  expect(client.snapshot(session).inputs.map((i) => i.state)).toEqual(["sending", "sending"]);
});

test.each(["send_now", "steer"])("a group promotion confirms a previously missing row despite lingering previews (%s)", async (action) => {
  const { world, client, session } = await workingSession("2.1.353");
  for (const id of ["A", "B"]) await client.call("session/prompt", { session, input_id: id, parts: [{ type: "text", text: id }] });
  await world.screen(session, queuedScreen("A"));
  await world.screen(session, queuedScreen("A", "B"));
  const rows = ["A", "B"];
  if (action === "steer") {
    await client.call("session/prompt", { session, input_id: "C", parts: [{ type: "text", text: "C" }], when_busy: "steer" });
    rows.push("C");
  }
  await world.screen(session, queuedScreen("B"));
  expect(client.snapshot(session).inputs[0]).toMatchObject({ id: "A", state: "sending", native: true });
  if (action === "send_now") await client.call("input/send_now", { session, input_id: "B" });
  else await world.screen(session, queuedScreen(...rows));
  await world.screen(session, queuedScreen(...rows));
  expect(world.typed(session)).toBe(`${rows.join("\r")}\r\x18\x13`);
  expect(client.snapshot(session).inputs.map((i) => [i.id, i.state])).toEqual(rows.map((id) => [id, "sending"]));
});

test("a queued row without a promotion hint never sends an empty Enter", async () => {
  const { world, session, client } = await workingSession("2.1.353");
  await client.call("session/prompt", { session, input_id: "q", parts: [{ type: "text", text: "hold" }] });
  const snapshot = queuedScreen("hold");
  await world.screen(session, { ...snapshot, lines: snapshot.lines.map((l) => l.replace(" · ctrl+x ctrl+s to send now", "")) });
  expect(await client.fails("input/send_now", { session, input_id: "q" })).toBe("input_not_editable");
  expect(world.typed(session)).toBe("hold\r");
});

// 2.1.357, coord-zh at 41.36s. A reader can miss the full repaint and only see the residual first row.
test.each(["partial", "stalled"])("a vanished queue row left in a %s draft is cancelled without being returned", async (mode) => {
  const { world, client, session } = await workingSession("2.1.357");
  const text = wrappedChinese.join("");
  const prompt = { session, input_id: "zh1", parts: [{ type: "text" as const, text }] };
  await client.call("session/prompt", prompt);
  await world.screen(session, queuedScreen(text));
  const request = client.send({ method: "input/cancel", params: { session, input_id: prompt.input_id } });
  await world.settle();
  expect(world.typed(session)).toEndWith("\x1b[A");
  if (mode === "stalled") {
    for (const n of [3, 2]) await world.screen(session, composer(wrappedChinese.slice(0, n)));
  }
  await world.screen(session, composer(wrappedChinese.slice(0, 1)));
  if (mode === "stalled") await world.advance(2001);
  const keys = mode === "stalled" ? "\x1b[A\x15\x15\x15" : "\x1b[A";
  expect(world.typed(session)).toEndWith(keys);
  expect(client.answers.get(request)).toMatchObject({ ok: false, error: { data: { name: "input_not_editable" } } });
  const events = (await world.store.readEvents(session, client.snapshot(session).cursor.epoch)).map(({ event }) => knownEvent(event));
  const latest = events.filter((e) => e?.type === "input_updated").at(-1)?.input;
  expect(latest).toMatchObject({ id: "zh1", state: "cancelled" });
  expect(latest?.returned).toBeUndefined();
  expect(client.snapshot(session).inputs).toEqual([]);
  expect(await client.call("session/prompt", prompt)).toMatchObject({ replayed: true, state: "cancelled" });
  await client.call("session/prompt", { ...prompt, input_id: "zh2" });
  expect(world.typed(session)).toEndWith(keys);
});
