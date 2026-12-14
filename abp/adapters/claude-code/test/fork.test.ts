import { expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { World, type WorldClient } from "@agent-bridge/conformance";
import { knownItemBody, type Session, type SessionSnapshot } from "@agent-bridge/protocol";
import type { ScreenSnapshot } from "@agent-bridge/term";
import { claudeCode, TESTED_VERSIONS } from "../src/index.js";

const version = TESTED_VERSIONS[0]!;
const ready = JSON.parse(readFileSync(join(import.meta.dir, "screens/ready.json"), "utf8")) as ScreenSnapshot;
const path = (id: string) => `/path/to/user/.claude/projects/-path-to-repo/${id}.jsonl`;
const parent = "00000000-0000-7000-8000-000000000001";
const parts = (text: string) => [{ type: "text" as const, text }];
const phoneStamp = { _app: { from: "phone" } };
const deskStamp = { _app: { from: "desktop" } };
const messages = (s: SessionSnapshot) =>
  s.items.flatMap((i) => {
    const body = knownItemBody(i.body);
    return body?.type === "user_message" ? [[i.id, body.origin, i.ext]] : [];
  });
const user = (id: string, parentUuid: string | null) => ({ type: "user", uuid: id, parentUuid, promptId: `prompt-${id}`, message: { role: "user", content: "again" } });
const assistant = (id: string, parentUuid: string) => ({ type: "assistant", uuid: id, parentUuid, message: { role: "assistant", content: [{ type: "text", text: "ok" }], stop_reason: "end_turn" } });
const hook = (world: World, session: string, event: string, data: Record<string, unknown> = {}) =>
  world.hook("claude-code", { session_id: session, transcript_path: path(session), cwd: "/path/to/repo", hook_event_name: event, ...data }, session);

async function conversation() {
  const world = new World({ adapters: [claudeCode], config: { history_page: 1, lifecycle: { agents: [{ id: "claude-code", version }] } } });
  await world.open({ id: parent, agent: "claude-code", agent_version: version, native_id: parent, terminal: { writable: true, cols: 100, rows: 30, screen: true } });
  const phone = await world.connect("phone");
  await phone.subscribe(parent);
  await hook(world, parent, "SessionStart");
  await world.screen(parent, ready);
  const first = user("user-1", null);
  const second = user("user-2", "reply-1");
  await phone.call("session/prompt", { session: parent, input_id: "parent-input", parts: parts("again"), ext: phoneStamp });
  const history = [first, assistant("reply-1", first.uuid), second, assistant("reply-2", second.uuid)];
  for (const [i, prompt] of [first, second].entries()) {
    await hook(world, parent, "UserPromptSubmit", { prompt_id: prompt.promptId, prompt: "again" });
    await world.append(path(parent), ...history.slice(i * 2, i * 2 + 2));
    await hook(world, parent, "Stop");
  }
  expect(messages(phone.snapshot(parent))).toEqual([
    ["user-1", "client", phoneStamp],
    ["user-2", "terminal", undefined],
  ]);
  return { world, phone, history };
}

async function forkLatest(client: WorldClient, from: string): Promise<string> {
  const preview = (await client.call("session/fork", { session: from, preview: true })) as { token: string };
  const fork = (await client.call("session/fork", { session: from, token: preview.token, idempotency_key: `fork-${from}` })) as { session: Session };
  return fork.session.id;
}

test.each([true, false])("fork at the latest turn (%s) has its exact history before the child writes a file", async (latest) => {
  const { phone } = await conversation();
  const preview = (await phone.call("session/fork", { session: parent, preview: true, ...(latest ? {} : { at: "prompt-user-1" }) })) as { token: string };
  const { session } = (await phone.call("session/fork", { session: parent, token: preview.token, idempotency_key: "fork" })) as { session: Session };
  const child = await phone.subscribe(session.id);
  expect(child.session.origin).toEqual({ kind: "fork", from_session: parent, from_item: latest ? "reply-2" : "reply-1" });
  expect(child.turns.map((t) => t.id)).toEqual(latest ? ["prompt-user-1", "prompt-user-2"] : ["prompt-user-1"]);
  expect(messages(child)).toEqual(messages(phone.snapshot(parent)).slice(0, latest ? 2 : 1));
  expect(phone.snapshot(parent).turns[0]?.input).toBe("parent-input");
  expect(phone.snapshot(parent).items[0]?.body).toMatchObject({ input_id: "parent-input" });
  expect(child.turns[0]).not.toHaveProperty("input");
  expect(child.items[0]?.body).not.toHaveProperty("input_id");
  expect(child.items.filter((i) => i.body.type === "agent_message").map((i) => i.id)).toEqual(latest ? ["reply-1", "reply-2"] : ["reply-1"]);
  expect(child.inputs).toEqual([]);
});

test("the first fork input matches its own UUID when copied prompts have the same text and rewritten prompt ids", async () => {
  const { world, phone, history } = await conversation();
  const preview = (await phone.call("session/fork", { session: parent, preview: true })) as { token: string };
  const { session } = (await phone.call("session/fork", { session: parent, token: preview.token, idempotency_key: "fork" })) as { session: Session };
  const id = session.id;
  await phone.subscribe(id);
  await hook(world, id, "SessionStart", { source: "resume" });
  await world.screen(id, ready);
  // Input ids are scoped to a session. This one also exists in the parent.
  const input = { session: id, input_id: "parent-input", parts: parts("again"), ext: deskStamp };
  await phone.call("session/prompt", input);
  expect(world.typed(id)).toContain("again");
  const next = user("child-user", "reply-2");
  await hook(world, id, "UserPromptSubmit", { prompt_id: next.promptId, prompt: "again" });
  await world.append(path(id), ...history.map((line) => ({ ...line, ...("promptId" in line ? { promptId: `copy-${line.uuid}` } : {}) })), next, assistant("child-reply", next.uuid));
  await hook(world, id, "Stop");
  await world.advance(16_000);
  const result = phone.snapshot(id);
  expect(await phone.call("session/prompt", input)).toMatchObject({ state: "delivered", item: "child-user" });
  expect(result.session.queue_paused).toBeUndefined();
  expect(messages(result)).toEqual([...messages(phone.snapshot(parent)), ["child-user", "client", deskStamp]]);
  expect(result.turns.map((t) => t.id)).toEqual(["prompt-user-1", "prompt-user-2", next.promptId]);
  expect(result.turns.at(-1)?.input).toBe(input.input_id);
  expect(result.items.find((item) => item.id === next.uuid)?.body).toMatchObject({ input_id: input.input_id });
  expect(result.items.filter((i) => i.body.type === "agent_message")).toHaveLength(3);
  const grandchild = await phone.subscribe(await forkLatest(phone, id));
  expect(messages(grandchild)).toEqual(messages(result));
  expect(grandchild.turns.every((turn) => turn.input === undefined)).toBe(true);
  expect(grandchild.items.every((item) => !("input_id" in item.body))).toBe(true);
});

test("a fork freezes an unfinished tool call while the parent keeps running", async () => {
  const { world, phone } = await conversation();
  const prompt = user("using-tool", "reply-2");
  const tool = { type: "tool_use", id: "read-file", name: "Read", input: { file_path: "/path/to/repo/notes" } };
  const call = { type: "assistant", uuid: "assistant-tool", parentUuid: prompt.uuid, message: { role: "assistant", content: [tool], stop_reason: "tool_use" } };
  await hook(world, parent, "UserPromptSubmit", { prompt: prompt.message.content, prompt_id: prompt.promptId });
  await world.append(path(parent), prompt, call);
  const parentTool = phone.snapshot(parent).items.find((item) => item.id === tool.id);
  expect(parentTool).toMatchObject({ final: false, body: { status: "running" } });

  const child = await phone.subscribe(await forkLatest(phone, parent));
  expect(child.turns.at(-1)).toMatchObject({ id: prompt.promptId, status: "unknown" });
  expect(child.items.find((item) => item.id === tool.id)).toMatchObject({ final: true, body: { type: "tool_call", status: "unknown", input: tool.input } });
  expect(phone.snapshot(parent).items.find((item) => item.id === tool.id)).toEqual(parentTool);
});

test.each([
  { source: "fork", rewound: true },
  { source: "clear", rewound: false },
])("a root prompt after $source only removes turns belonging to its transcript", async ({ source, rewound }) => {
  const { world, phone } = await conversation();
  const child = await forkLatest(phone, parent);
  await hook(world, child, "SessionStart", { source: "fork" });
  const before = await phone.subscribe(child);
  const native = source === "clear" ? "00000000-0000-7000-8000-000000000099" : child;
  if (source === "clear") await hook(world, child, "SessionStart", { source, session_id: native, transcript_path: path(native) });
  const root = user("new-root", null);
  await world.append(path(native), root, assistant("new-reply", root.uuid));
  const after = await phone.subscribe(child);
  expect(after.cursor.epoch).toBe(rewound ? before.cursor.epoch + 1 : before.cursor.epoch);
  expect(messages(after).map(([id]) => id)).toEqual(rewound ? [root.uuid] : ["user-1", "user-2", root.uuid]);
  if (rewound) expect(after.turns.map((turn) => turn.id)).toEqual([root.promptId]);
  expect(messages(phone.snapshot(parent)).map(([id]) => id)).toEqual(["user-1", "user-2"]);
});

test("an inherited native image resolves inside the child after a restart and a second fork", async () => {
  const { world, phone } = await conversation();
  const image = { type: "image", source: { type: "base64", media_type: "image/png", data: "QUJD" } };
  const prompt = { ...user("photo", "reply-2"), message: { role: "user", content: [{ type: "text", text: "photo" }, image] } };
  await hook(world, parent, "UserPromptSubmit", { prompt: "photo", prompt_id: prompt.promptId });
  await world.append(path(parent), prompt, assistant("photo-reply", prompt.uuid));
  await hook(world, parent, "Stop");
  const checkImage = async (w: World, view: SessionSnapshot) => {
    const body = knownItemBody(view.items.find((item) => item.id === prompt.uuid)!.body);
    const ref = body?.type === "user_message" ? body.attachments?.[0]?.ref : undefined;
    expect(ref).toMatch(/^raw:\d+:0$/);
    const seq = Number(ref!.split(":")[1]);
    const [record] = await w.store.readRaw(view.session.id, { from: seq, to: seq });
    expect(record!.data).toEqual({ text: JSON.stringify(prompt) });
  };
  await checkImage(world, phone.snapshot(parent));
  const child = await forkLatest(phone, parent);
  const original = await phone.subscribe(child);
  await checkImage(world, original);
  await hook(world, child, "SessionStart", { source: "resume" });
  const next = world.restart();
  await next.open({
    id: child,
    agent: claudeCode.id,
    agent_version: version,
    native_id: child,
    terminal: { writable: true, cols: 100, rows: 30, screen: true },
    reattach: { run: original.session.run!.id },
  });
  const tablet = await next.connect("tablet");
  const reopened = await tablet.subscribe(child);
  expect(reopened.session.origin).toEqual(original.session.origin);
  await checkImage(next, reopened);
  const grandchild = await forkLatest(tablet, child);
  const view = await tablet.subscribe(grandchild);
  expect(view.session.origin?.from_session).toBe(child);
  await checkImage(next, view);
});

test("an earlier fork lets a client answer the startup trust card before its queued rewind", async () => {
  const { world, phone } = await conversation();
  const preview = (await phone.call("session/fork", { session: parent, at: "prompt-user-1", preview: true })) as { token: string };
  const { session } = (await phone.call("session/fork", { session: parent, token: preview.token, idempotency_key: "fork-from-first" })) as { session: Session };
  const id = session.id;
  const trust = JSON.parse(readFileSync(join(import.meta.dir, "screens/add-directory.json"), "utf8")) as ScreenSnapshot;
  await hook(world, id, "SessionStart", { source: "resume" });
  await world.screen(id, trust);
  const card = (await phone.subscribe(id)).interactions.find((c) => c.kind === "dialog")!;
  const response = phone.send({ method: "interaction/respond", params: { session: id, interaction: card.id, occurrence: card.occurrence, option: "yes_add_it" } });
  await world.settle();
  expect(world.typed(id)).toContain("\x1b[B");
  expect(world.typed(id)).not.toContain("/rewind");
  await world.screen(id, ready);
  expect(phone.answers.get(response)?.ok).toBe(true);
  expect(world.typed(id)).toContain("/rewind");
});

test("a failed parent read leaves the confirmation retryable and launches only once", async () => {
  const { world, phone } = await conversation();
  const preview = (await phone.call("session/fork", { session: parent, preview: true })) as { token: string };
  const params = { session: parent, token: preview.token, idempotency_key: "read-retry" };
  const read = spyOn(world.store, "readTurns").mockRejectedValueOnce(new Error("store offline"));
  try {
    expect(await phone.fails("session/fork", params)).toBe("store_failed");
    expect(world.launches).toHaveLength(0);
    const confirmed = (await phone.call("session/fork", params)) as { session: Session };
    expect((await phone.subscribe(confirmed.session.id)).turns).toHaveLength(2);
    expect(await phone.call("session/fork", params)).toMatchObject({ session: { id: confirmed.session.id } });
    expect(world.launches).toHaveLength(1);
  } finally {
    read.mockRestore();
  }
});

test("a fork waits for the child's stored history before launching or confirming", async () => {
  const { world, phone } = await conversation();
  const preview = (await phone.call("session/fork", { session: parent, preview: true })) as { token: string };
  const params = { session: parent, token: preview.token, idempotency_key: "stored-child" };
  const first = Promise.withResolvers<"storage" | "launch">();
  const release = Promise.withResolvers<void>();
  const readEvents = world.store.readEvents.bind(world.store);
  const hold = spyOn(world.store, "readEvents").mockImplementation(async (session, epoch, range) => {
    if (session !== parent) {
      first.resolve("storage");
      await release.promise;
    }
    return readEvents(session, epoch, range);
  });
  const off = world.bridge.onOutput((output) => {
    if (output.type === "launch") first.resolve("launch");
  });
  const request = phone.send({ method: "session/fork", params });
  try {
    expect(await first.promise).toBe("storage");
    expect(world.launches).toHaveLength(0);
    expect(phone.answers.has(request)).toBe(false);
  } finally {
    release.resolve();
    off();
    await world.settle();
    hold.mockRestore();
  }
  expect(phone.answers.get(request)?.ok).toBe(true);
  const child = world.launches[0]!.session;
  expect((await phone.subscribe(child)).items.map((item) => item.id)).toEqual(["user-1", "reply-1", "user-2", "reply-2"]);
});

test.each(["missing", "unavailable"])("a %s child history fails the fork before launch and the same confirmation can be retried", async (failure) => {
  const { world, phone } = await conversation();
  const preview = (await phone.call("session/fork", { session: parent, preview: true })) as { token: string };
  const params = { session: parent, token: preview.token, idempotency_key: "missing-child-history" };
  const read = spyOn(world.store, "readEvents");
  if (failure === "missing") read.mockResolvedValueOnce([]);
  else read.mockRejectedValueOnce(new Error("store unavailable"));
  try {
    expect(await phone.fails("session/fork", params)).toBe("store_failed");
    expect(world.launches).toHaveLength(0);
    const confirmed = (await phone.call("session/fork", params)) as { session: Session };
    expect(await phone.call("session/fork", params)).toMatchObject({ session: { id: confirmed.session.id } });
    expect(world.launches).toHaveLength(1);
  } finally {
    read.mockRestore();
  }
});

test("upgrading a stored fork retains the parent and fork point recorded in its first epoch", async () => {
  const world = new World({ adapters: [claudeCode] });
  const child = "existing-fork";
  const origin = { kind: "fork", from_session: parent, from_item: "parent-item" };
  await world.store.beginEpoch(child, 1, "claude-code/terminal@1.1.0");
  await world.store.appendEvent(child, { session: child, epoch: 1, seq: 1, event: { type: "session_updated", patch: { origin } } });
  await world.store.appendRaw(child, { seq: 1, channel: "transcript", data: { text: JSON.stringify(user("existing-message", null)) } });
  await world.open({ id: child, agent: claudeCode.id, agent_version: version });
  const phone = await world.connect("phone");
  const snapshot = await phone.subscribe(child);
  expect(snapshot.cursor.epoch).toBe(2);
  expect(snapshot.session.origin).toEqual(origin);
  expect(snapshot.items.map((item) => item.id)).toEqual(["existing-message"]);
});
