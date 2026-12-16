import { expect, test } from "bun:test";
import { recordObject } from "@agent-bridge/adapter";
import echo from "@agent-bridge/adapter-echo";
import { TAKEN_TIMEOUT_MS } from "@agent-bridge/bridge";
import { knownEvent } from "@agent-bridge/protocol";

import { echoScript, World } from "../src/index.js";

async function connected(config: { delivery_timeout_ms?: number } = {}) {
  const world = new World({ adapters: [echo], config });
  const session = await echoScript.start(world);
  const phone = await world.connect("phone");
  const desk = await world.connect("desk");
  await phone.subscribe(session);
  await desk.subscribe(session);
  const prompt = (id: string) => ({ session, input_id: id, parts: [{ type: "text" as const, text: id }] });
  const input = (id: string) => phone.snapshot(session).inputs.find((i) => i.id === id)!;
  return { world, session, phone, desk, prompt, input };
}

test("a failed prompt stays visible, retries at the front once, and cannot be retried with an earlier revision", async () => {
  const { world, session, phone, desk, prompt, input } = await connected();
  world.unstageable.add("file");
  const first = { ...prompt("first"), parts: [...prompt("first").parts, { type: "attachment" as const, name: "notes.txt", ref: "file" }] };
  await phone.call("session/prompt", first);
  const view = await desk.subscribe(session);
  expect(view.session.queue_paused).toEqual({ reason: "send_failed", input_id: "first" });
  expect(view.inputs[0]).toMatchObject({ state: "failed", retryable: true, error: { name: "attachment_unavailable" } });
  expect(await desk.call("session/prompt", prompt("second"))).toMatchObject({ state: "queued" });
  expect(await phone.call("session/prompt", first)).toMatchObject({ state: "failed", replayed: true });
  expect(await desk.fails("session/prompt", prompt("first"))).toBe("idempotency_mismatch");
  expect(await desk.fails("input/send_now", { session, input_id: "second" })).toBe("not_idle");
  const args = () => ({ session, retry: { input_id: "first", expected_rev: input("first").rev } });
  const retry = args();
  await phone.call("input/resume", retry);
  expect(await desk.fails("input/resume", retry)).toBe("stale_request");
  expect(world.typed(session)).toBe("");
  expect(world.staged).toEqual(["file", "file"]);
  world.unstageable.clear();
  const next = args();
  await desk.call("input/resume", next);
  expect(await phone.fails("input/resume", next)).toBe("stale_request");
  expect(world.typed(session).match(/first/g)).toHaveLength(1);
  expect(input("first").state).toBe("sending");
  expect(world.typed(session)).not.toContain("second");
  await echoScript.deliver!(world, session);
  await echoScript.endTurn!(world, session);
  expect(world.typed(session).match(/second/g)).toHaveLength(1);
});

test("a retry after uncertain delivery reuses the receipt and resumes only the waiting inputs", async () => {
  const { world, session, phone, desk, prompt, input } = await connected();
  await phone.call("session/prompt", prompt("once"));
  await world.advance(16_000);
  expect(input("once")).toMatchObject({ state: "unknown", error: { name: "timed_out" } });
  expect(await desk.call("session/prompt", prompt("once"))).toMatchObject({ replayed: true, state: "unknown" });
  expect(await desk.fails("session/prompt", { ...prompt("reject"), when_busy: "reject" })).toBe("not_idle");
  await desk.call("session/prompt", prompt("after"));
  expect(world.typed(session)).not.toContain("after");
  const args = { session, retry: { input_id: "once", expected_rev: input("once").rev } };
  await phone.call("input/resume", args);
  expect(world.typed(session).match(/once/g)).toHaveLength(1);
  expect(world.typed(session).match(/after/g)).toHaveLength(1);
  expect(input("once").state).toBe("unknown");
  await world.advance(16_000);
  expect(await desk.fails("input/resume", args)).toBe("stale_request");
  expect(phone.snapshot(session).session.queue_paused?.input_id).toBe("after");
});

test("late confirmation unblocks the queue, including after a retry request was lost", async () => {
  const { world, session, phone, desk, prompt, input } = await connected();
  await phone.call("session/prompt", prompt("slow"));
  await desk.call("session/prompt", prompt("later"));
  await world.advance(16_000);
  const retry = { input_id: "slow", expected_rev: input("slow").rev };
  await echoScript.deliver!(world, session, "slow");
  await echoScript.endTurn!(world, session);
  expect(await phone.fails("input/resume", { session, retry })).toBe("stale_request");
  expect(await desk.call("session/prompt", prompt("slow"))).toMatchObject({ replayed: true, state: "delivered" });
  expect(world.typed(session).match(/slow/g)).toHaveLength(1);
  expect(world.typed(session)).toContain("later");
});

test("a user message four minutes after the write clears the timeout and releases the next prompt", async () => {
  const { world, session, phone, desk, prompt, input } = await connected();
  await phone.call("session/prompt", prompt("first"));
  await world.advance(16_000);
  expect(input("first")).toMatchObject({ state: "unknown", error: { name: "timed_out" } });
  expect(phone.snapshot(session).session.queue_paused).toEqual({ reason: "delivery_unknown", input_id: "first" });
  expect(await desk.call("session/prompt", prompt("second"))).toMatchObject({ state: "queued" });

  await world.advance(4 * 60_000 - 16_000);
  expect(world.typed(session)).toBe("first\r");
  await echoScript.deliver!(world, session, "first");
  expect(phone.snapshot(session).items[0]?.body).toMatchObject({ origin: "client", input_id: "first" });
  expect(phone.snapshot(session).session.queue_paused).toBeUndefined();
  expect(input("second").state).toBe("queued");
  await echoScript.endTurn!(world, session);
  expect(input("second").state).toBe("sending");
  expect(world.typed(session)).toBe("first\rsecond\r");
  expect(await desk.call("session/prompt", prompt("first"))).toMatchObject({ replayed: true, state: "delivered" });
});

test.each(["resume", "cancel"])("after %s an uncertain input cannot claim its follower's identical text", async (action) => {
  const { world, session, phone, prompt, input } = await connected();
  await phone.call("session/prompt", prompt("first"));
  await world.advance(16_000);
  await phone.call("session/prompt", { ...prompt("first"), input_id: "second" });
  if (action === "resume") await phone.call("input/resume", { session, retry: { input_id: "first", expected_rev: input("first").rev } });
  else await phone.call("input/cancel", { session, input_id: "first" });
  await world.advance(1_000);
  expect(input("second").state).toBe("sending");
  await echoScript.deliver!(world, session, "first");
  expect(phone.snapshot(session).items.map((i) => i.body)).toMatchObject([{ input_id: "second", origin: "client" }]);
  expect(input("second")).toBeUndefined();
  if (action === "resume") expect(input("first").state).toBe("unknown");
});

test("a taken input without a user message releases its follower at the deadline and is never retyped", async () => {
  const { world, session, phone, desk, prompt, input } = await connected();
  await phone.call("session/prompt", prompt("lost"));
  await world.advance(10_000);
  await echoScript.take!(world, session);
  await desk.call("session/prompt", prompt("after"));
  await world.advance(TAKEN_TIMEOUT_MS - 1);
  expect(input("lost").state).toBe("sending");
  expect(input("after").state).toBe("queued");
  await world.advance(1);
  expect(input("lost")).toMatchObject({ state: "unknown", error: { name: "taken_unmatched" } });
  expect(phone.snapshot(session).session.queue_paused).toBeUndefined();
  expect(input("after").state).toBe("sending");
  expect((await world.store.readRaw(session)).filter((r) => r.label === "delivery").map(recordObject)).toEqual([{ kind: "delivery", input_id: "lost", action: "unknown" }]);
  await echoScript.deliver!(world, session, "after");
  await echoScript.endTurn!(world, session);
  await echoScript.deliver!(world, session, "lost");
  expect(phone.snapshot(session).items.map((i) => i.body)).toMatchObject([{ input_id: "after", origin: "client" }, { origin: "terminal" }]);
  expect(await desk.call("session/prompt", prompt("lost"))).toMatchObject({ replayed: true, state: "unknown" });
  expect(world.typed(session).match(/lost|after/g)).toEqual(["lost", "after"]);
});

test("a taken steer can match once in the next turn just before the deadline", async () => {
  const { world, session, phone, desk, prompt, input } = await connected();
  await echoScript.deliver!(world, session, "work");
  await phone.call("session/steer", prompt("late"));
  await echoScript.take!(world, session);
  await echoScript.endTurn!(world, session);
  await world.advance(TAKEN_TIMEOUT_MS - 1);
  expect(input("late").state).toBe("sending");
  await echoScript.deliver!(world, session, "late");
  await world.advance(1);
  expect(await desk.call("session/steer", prompt("late"))).toMatchObject({ replayed: true, state: "delivered" });
  expect(world.typed(session).match(/late/g)).toHaveLength(1);
  await echoScript.endTurn!(world, session);
  await echoScript.deliver!(world, session, "late");
  const view = phone.snapshot(session);
  expect(view.items.map((i) => i.body)).toMatchObject([{ origin: "terminal" }, { input_id: "late", origin: "client" }, { origin: "terminal" }]);
  const events = (await world.store.readEvents(session, view.cursor.epoch)).map(({ event }) => knownEvent(event));
  expect(events.filter((e) => e?.type === "input_updated").map((e) => e.input.state)).toEqual(["sending", "delivered"]);
});

test("a taken input respects a longer delivery timeout and leaves another input's hold in place", async () => {
  const { world, session, phone, prompt, input } = await connected({ delivery_timeout_ms: TAKEN_TIMEOUT_MS + 60_000 });
  await echoScript.deliver!(world, session, "work");
  await phone.call("session/steer", prompt("unconfirmed"));
  await world.advance(1_000);
  await phone.call("session/steer", prompt("taken"));
  await echoScript.take!(world, session, "taken");
  await world.advance(TAKEN_TIMEOUT_MS + 59_000);
  expect(input("taken").state).toBe("sending");
  expect(input("unconfirmed")).toMatchObject({ state: "unknown", error: { name: "timed_out" } });
  await world.advance(1_000);
  expect(input("taken")).toMatchObject({ state: "unknown", error: { name: "taken_unmatched" } });
  expect(phone.snapshot(session).session.queue_paused).toEqual({ reason: "delivery_unknown", input_id: "unconfirmed" });
});

test.each(["local typing", "a mismatch"])("%s immediately invalidates a taken input without pausing the queue", async (cause) => {
  const { world, session, phone, prompt, input } = await connected();
  await phone.call("session/prompt", prompt("queued"));
  await echoScript.take!(world, session);
  await phone.call("session/prompt", prompt("later"));
  await world.advance(90_000);
  expect(input("queued").state).toBe("sending");
  if (cause === "local typing") await world.bridge.onLocalInput(session);
  else await echoScript.deliver!(world, session, "different");
  await world.settle();
  expect(input("queued")).toMatchObject({ state: "unknown", error: { name: "taken_unmatched" } });
  expect(phone.snapshot(session).session.queue_paused).toBeUndefined();
  expect(input("later").state).toBe("queued");
  await echoScript.deliver!(world, session, "queued");
  expect(input("queued").state).toBe("unknown");
  expect(phone.snapshot(session).items.at(-1)?.body).toMatchObject({ origin: "terminal" });
  await echoScript.endTurn!(world, session);
  await world.advance(2_000);
  expect(input("later").state).toBe("sending");
});

test("a late identical message after the match window cannot clear an uncertain input", async () => {
  const { world, session, phone, prompt, input } = await connected();
  await phone.call("session/prompt", prompt("old"));
  await world.advance(15_000);
  expect(input("old")).toMatchObject({ state: "unknown", error: { name: "timed_out" } });
  await phone.call("session/prompt", prompt("next"));
  await world.advance(TAKEN_TIMEOUT_MS);
  await echoScript.deliver!(world, session, "old");
  await echoScript.endTurn!(world, session);
  expect(input("old").state).toBe("unknown");
  expect(phone.snapshot(session).items[0]?.body).toMatchObject({ origin: "terminal" });
  expect(phone.snapshot(session).session.queue_paused).toEqual({ reason: "delivery_unknown", input_id: "old" });
  expect(input("next").state).toBe("queued");
  expect(world.typed(session)).toBe("old\r");
});

test("late confirmation gets the full configured timeout from the unknown record when longer than the taken wait", async () => {
  const timeout = TAKEN_TIMEOUT_MS + 60_000;
  const { world, session, phone, prompt, input } = await connected({ delivery_timeout_ms: timeout });
  await phone.call("session/prompt", prompt("slow"));
  await world.advance(timeout);
  expect(input("slow")).toMatchObject({ state: "unknown", error: { name: "timed_out" } });
  await world.advance(timeout - 1);
  await echoScript.deliver!(world, session, "slow");
  expect(phone.snapshot(session).items[0]?.body).toMatchObject({ origin: "client", input_id: "slow" });
  expect(phone.snapshot(session).session.queue_paused).toBeUndefined();
});

test("the match window covers a longer delivery timeout configured by the product", async () => {
  const { world, session, phone, prompt } = await connected({ delivery_timeout_ms: 120_000 });
  await phone.call("session/prompt", prompt("slow"));
  await world.advance(90_000);
  await echoScript.deliver!(world, session, "slow");
  expect(phone.snapshot(session).items[0]?.body).toMatchObject({ origin: "client", input_id: "slow" });
  expect(phone.snapshot(session).inputs).toEqual([]);
});

test("the failed head and the original sender survive a restart with queued followers", async () => {
  const { world, phone, session, prompt } = await connected();
  world.unstageable.add("missing");
  const ext = { _app: { from: "phone" } };
  await phone.call("session/prompt", { ...prompt("head"), parts: [...prompt("head").parts, { type: "attachment", name: "path", ref: "missing" }], ext });
  await phone.call("session/prompt", prompt("follower"));
  const next = world.restart();
  await next.open({ ...world.specs.get(session)!, reattach: { run: phone.snapshot(session).session.run!.id } });
  const tablet = await next.connect("tablet");
  const snapshot = await tablet.subscribe(session);
  expect(snapshot.session.queue_paused).toEqual({ reason: "send_failed", input_id: "head" });
  const failed = snapshot.inputs.find((i) => i.id === "head")!;
  expect(failed).toMatchObject({ retryable: true, ext });
  await echoScript.ready!(next, session);
  await tablet.call("input/resume", { session, retry: { input_id: failed.id, expected_rev: failed.rev } });
  expect(next.typed(session)).toContain("head");
  expect(next.typed(session)).not.toContain("follower");
  expect(tablet.snapshot(session).inputs.find((i) => i.id === "head")?.ext).toEqual(ext);
});
