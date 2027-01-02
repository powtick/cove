import { describe, expect, test } from "bun:test";

import { defineAgent, resolveProfile } from "@agent-bridge/adapter";
import { screenFromText } from "@agent-bridge/term";
import { capabilityCases, echoScript, World } from "../src/index.js";

describe("capability suites on echo", () => {
  for (const c of capabilityCases(echoScript)) {
    if (c.skip !== undefined) {
      test.skip(`${c.card}: ${c.title} (${c.skip})`, () => undefined);
      continue;
    }
    test(`${c.card}: ${c.title}`, async () => {
      await c.run();
      expect(true).toBe(true);
    });
  }
});

test("a tested release can fall outside one card's version range", () => {
  const agent = defineAgent({
    ...echoScript.agent,
    manifest: { supported: { min: "1.0.0", below: "2.0.0" }, tested: ["1.0.0", "1.1.0"] },
    capabilities: { ...echoScript.agent.capabilities, "session.prompt@1": { requires: ["terminal.write"], versions: { below: "1.1.0" } } },
  });
  const prompt = (version: string) => capabilityCases({ ...echoScript, agent, version }).find((c) => c.card === "session.prompt@1")!;
  expect(prompt("1.0.0").skip).toBeUndefined();
  expect(prompt("1.1.0").skip).toContain("1.1.0");
  const profile = resolveProfile(agent, { form: "terminal", terminal_readable: true, terminal_writable: true, agent_version: "1.1.0" });
  expect(profile.status).toBe("supported");
  expect(profile.withheld.find((w) => w.capability === "session.prompt@1")?.reasons).toEqual(["untested_version"]);
});

function nativeWorld(): World {
  const agent = defineAgent({
    ...echoScript.agent,
    capabilities: { ...echoScript.agent.capabilities, "session.queue@1": { requires: ["terminal.write"], params: { recall: "all", interrupt: "return", joins: "next_turn" } } },
  });
  return new World({ adapters: [agent] });
}

async function nativeSession() {
  const world = nativeWorld();
  const session = await echoScript.start(world);
  const phone = await world.connect("phone");
  await phone.subscribe(session);
  const screen = (text: string) => world.screen(session, screenFromText(80, 24, text));
  const prompt = (id: string) => phone.call("session/prompt", { session, input_id: id, parts: [{ type: "text", text: id }] });
  await echoScript.deliver!(world, session, "first");
  await screen("> draft");
  await prompt("A");
  await prompt("B");
  expect(world.typed(session)).toBe("");
  await screen(">");
  expect(world.typed(session)).toBe("A\t");
  await screen("queued: A\n>");
  expect(world.typed(session)).toBe("A\tB\t");
  await screen("queued: A\nqueued: B\n>");
  return { world, session, phone, screen, prompt };
}

test("native queue survives a long tool and reattachment without a second write", async () => {
  const { world, session, phone } = await nativeSession();
  await world.advance(700_000);
  const run = phone.snapshot(session).session.run!.id;
  const second = world.restart();
  await second.open({ ...world.specs.get(session)!, reattach: { run } });
  await second.screen(session, screenFromText(80, 24, "queued: A\nqueued: B\n>"));
  const desk = await second.connect("desk");
  const state = await desk.subscribe(session);
  expect(state.inputs).toMatchObject([
    { id: "A", native: true, state: "queued" },
    { id: "B", native: true, state: "queued" },
  ]);
  expect(state.session.queue_paused).toBeUndefined();
  expect(second.typed(session)).toBe("");
  await echoScript.deliver!(second, session, "A");
  expect(desk.snapshot(session).inputs.map((i) => i.id)).toEqual(["B"]);
});

// What a bridge before the agents' own queues stored: it held every message itself, and paused with reasons no longer given.
test.each([undefined, "interrupted", "restarted", "exited"])("an upgrade sends each message an earlier version held once, after a resume when it was paused (%s)", async (reason) => {
  const world = nativeWorld();
  const session = await echoScript.start(world);
  const phone = await world.connect("phone");
  await phone.subscribe(session);
  await echoScript.deliver!(world, session, "first");
  await world.screen(session, screenFromText(80, 24, "> draft"));
  for (const id of ["A", "B", "C"]) await phone.call("session/prompt", { session, input_id: id, parts: [{ type: "text", text: id }] });
  expect(phone.snapshot(session).inputs.map((i) => [i.id, i.state, !!i.native])).toEqual(["A", "B", "C"].map((id) => [id, "queued", false]));

  const next = world.restart();
  const head = next.store.head.bind(next.store);
  next.store.head = async (id) => ({ ...(await head(id)), decoder: "echo/terminal@0" });
  const read = next.store.readEvents.bind(next.store);
  next.store.readEvents = async (...args) => {
    const events = structuredClone(await read(...args));
    const last = events.filter((e) => e.event.type === "session_updated").at(-1);
    if (last && reason) last.event = { type: "session_updated", patch: { queue_paused: { reason } } };
    return events;
  };
  await next.open({ ...world.specs.get(session)!, reattach: { run: phone.snapshot(session).session.run!.id } });
  const client = await next.connect("upgraded");
  await client.subscribe(session);
  const screen = (text: string) => next.screen(session, screenFromText(80, 24, text));
  await screen(">");
  if (reason) {
    expect(client.snapshot(session).session.queue_paused).toEqual({ reason });
    expect(next.typed(session)).toBe("");
    await client.call("input/resume", { session });
  }
  expect(next.typed(session)).toBe("A\t");
  await screen("queued: A\n>");
  expect(next.typed(session)).toBe("A\tB\t");
  await screen("queued: A\nqueued: B\n>");
  await screen("queued: A\nqueued: B\nqueued: C\n>");
  for (const id of ["A", "B", "C"]) await echoScript.deliver!(next, session, id);
  await screen(">");
  expect(client.snapshot(session).session.queue_paused).toBeUndefined();
  expect(client.snapshot(session).inputs).toEqual([]);
  expect(next.typed(session)).toBe("A\tB\tC\t");
});

test.each(["live", "exited"])("a decoder upgrade preserves native and held inputs (%s)", async (presence) => {
  const live = presence === "live";
  const { world, session, phone, screen, prompt } = await nativeSession();
  await screen("queued: A\nqueued: B\n> draft");
  await prompt("C");
  const run = phone.snapshot(session).session.run!.id;
  const next = world.restart({ config: { history_page: 2 } });
  const head = next.store.head.bind(next.store);
  next.store.head = async (id) => ({ ...(await head(id)), decoder: "echo/terminal@0" });
  await next.open(live ? { ...world.specs.get(session)!, reattach: { run } } : { id: session, agent: "echo" });
  const client = await next.connect("upgraded");
  const state = await client.subscribe(session);
  expect(state.cursor.epoch).toBe(2);
  expect([...state.inputs].sort((a, b) => a.position! - b.position!).map((i) => [i.id, i.state, !!i.native])).toEqual([
    ["A", "queued", live],
    ["B", "queued", live],
    ["C", "queued", false],
  ]);
  expect(state.session.queue_paused?.reason).toBe(live ? undefined : "exited");
  expect(next.typed(session)).toBe("");
  if (live) {
    await next.screen(session, screenFromText(80, 24, "queued: A\nqueued: B\n>"));
    expect(next.typed(session)).toBe("C\t");
    await echoScript.deliver!(next, session, "A");
    expect(client.snapshot(session).inputs.map((i) => i.id)).toEqual(["B", "C"]);
  }
});

test("group edit needs explicit consent and a verified draft", async () => {
  const { world, session, phone, screen } = await nativeSession();
  const params = { session, input_id: "B" };
  expect(await phone.fails("input/cancel", params)).toBe("input_not_editable");
  expect(world.typed(session)).toEndWith("B\t");
  const request = phone.send({ method: "input/cancel", params: { ...params, all: true } });
  await world.settle();
  expect(world.typed(session)).toEndWith("\x1b[A");
  await screen("> A B");
  expect(world.typed(session)).toEndWith("\x15");
  await screen(">");
  expect(phone.answers.get(request)).toMatchObject({ ok: true, value: { returned: [{ id: "A" }, { id: "B" }] } });
  expect(phone.snapshot(session).inputs).toEqual([]);
});

test("an interrupt returns only the verified batch to its caller", async () => {
  const { world, session, screen, phone } = await nativeSession();
  await world.output(session, "\x1b]7501;state=working\x07");
  const request = phone.send({ method: "session/interrupt", params: { session, idempotency_key: "stop" } });
  await world.settle();
  expect(world.typed(session)).toEndWith("\x1b");
  await screen("> A B");
  expect(world.typed(session)).toEndWith("\x15");
  await screen(">");
  expect(phone.answers.get(request)).toMatchObject({
    ok: true,
    value: {
      returned: [
        { id: "A", returned: true },
        { id: "B", returned: true },
      ],
    },
  });
  expect(phone.snapshot(session).session.queue_paused).toBeUndefined();
  expect(phone.snapshot(session).inputs).toEqual([]);
});

test("an agent delivery racing recall never clears or submits a history draft", async () => {
  const { world, session, screen, phone } = await nativeSession();
  const request = phone.send({ method: "input/send_now", params: { session, input_id: "B" } });
  await world.settle();
  await echoScript.deliver!(world, session, "A");
  await echoScript.deliver!(world, session, "B");
  await screen("> A B");
  expect(world.typed(session)).toEndWith("\x1b[A");
  expect(phone.answers.get(request)).toMatchObject({ ok: false });
  expect(phone.snapshot(session).inputs).toEqual([]);
});

test("a local addition and recall change the queue without typing, and preserve terminal origin", async () => {
  const { world, session, screen, phone } = await nativeSession();
  await world.bridge.onLocalInput(session);
  await screen("queued: A\nqueued: B\nqueued: C\n>");
  const local = phone.snapshot(session).inputs.at(-1)!;
  expect(local).toMatchObject({ native: true, position: 3 });
  await echoScript.deliver!(world, session, "C");
  expect(phone.snapshot(session).items.at(-1)?.body).toMatchObject({ type: "user_message", input_id: local.id, origin: "terminal" });
  await screen("> A B");
  expect(phone.snapshot(session).inputs).toEqual([]);
  expect(world.typed(session)).toBe("A\tB\t");
});

test("a card holds a prompt until the answer and hands it off during the same turn", async () => {
  const { world, phone, session } = await nativeSession();
  const id = await echoScript.question!(world, session, "question");
  const result = await phone.call("session/prompt", { session, input_id: "C", parts: [{ type: "text", text: "C" }], when_busy: "steer" });
  expect(result).toMatchObject({ state: "queued", now_refused: { name: "not_idle" } });
  expect(world.typed(session)).toBe("A\tB\t");
  await echoScript.answerAtTerminal!(world, session, id, "a");
  expect(world.typed(session)).toBe("A\tB\tC\t");
  await world.screen(session, screenFromText(80, 24, "queued: A\nqueued: B\nqueued: C\n>"));
  expect(phone.snapshot(session).inputs.at(-1)).toMatchObject({ native: true, state: "queued", position: 3 });
});

test("process exit releases the native queue behind an explicit resume", async () => {
  const { world, phone, session } = await nativeSession();
  await world.bridge.closeSession(session, "exit");
  await world.settle();
  const snapshot = phone.snapshot(session);
  expect(snapshot.session.queue_paused?.reason).toBe("exited");
  expect(snapshot.inputs.map((i) => [i.id, i.state, i.native])).toEqual([
    ["A", "queued", undefined],
    ["B", "queued", undefined],
  ]);
  expect(world.typed(session)).toBe("A\tB\t");
});

test("a direct terminal steer stays distinct from an identical queued follow-up across redraws", async () => {
  const { world, session, phone, screen } = await nativeSession();
  await world.bridge.onLocalInput(session);
  const combined = "queued: A\nqueued: B\nsteering: A\n>";
  await screen(combined);
  const steer = phone.snapshot(session).inputs.find((i) => i.kind === "steer");
  expect(steer).toMatchObject({ state: "sending", native: true });
  await world.advance(700_000);
  await screen(combined);
  expect(phone.snapshot(session).inputs).toHaveLength(3);
  await echoScript.deliver!(world, session, "A");
  await screen(combined);
  expect(phone.snapshot(session).items.at(-1)?.body).toMatchObject({ type: "user_message", input_id: steer!.id, origin: "terminal" });
  expect(phone.snapshot(session).inputs.map((i) => i.id)).toEqual(["A", "B"]);
  expect(world.typed(session)).toBe("A\tB\t");
});

test("a terminal promotion during a restart keeps the queued IDs on the first redraw", async () => {
  const { world, session, phone } = await nativeSession();
  const run = phone.snapshot(session).session.run!.id;
  const next = world.restart();
  await next.open({ ...world.specs.get(session)!, reattach: { run } });
  await next.screen(session, screenFromText(80, 24, "steering: A\nsteering: B\n>"));
  await next.advance(700_000);
  const desk = await next.connect("desk");
  const state = await desk.subscribe(session);
  expect(state.inputs.map((i) => [i.id, i.state])).toEqual([
    ["A", "sending"],
    ["B", "sending"],
  ]);
  expect(next.typed(session)).toBe("");
});

test("a written follow-up without acknowledgement expires and holds the next write", async () => {
  const { world, phone, session, prompt, screen } = await nativeSession();
  await prompt("C");
  await prompt("D");
  await screen("queued: A\nqueued: B\n>");
  expect(world.typed(session)).toBe("A\tB\tC\t");
  await world.advance(15_001);
  const snap = phone.snapshot(session);
  expect(snap.inputs.find((i) => i.id === "C")).toMatchObject({ state: "unknown", error: { name: "timed_out" } });
  expect(snap.session.queue_paused?.reason).toBe("delivery_unknown");
  expect(world.typed(session)).toBe("A\tB\tC\t");
});

test("a redraw with an unfamiliar preview can only claim an outstanding bridge write", async () => {
  const { phone, session, prompt, screen } = await nativeSession();
  await prompt("C");
  await screen("queued: A\nqueued: B\nqueued: folded piece\nqueued: other\n>");
  expect(phone.snapshot(session).inputs.map((i) => i.id)).toEqual(["A", "B", "C"]);
});

test("a terminal-only preview is retired after idle without an uncertain delivery", async () => {
  const { world, session, phone, screen } = await nativeSession();
  await world.bridge.onLocalInput(session);
  await screen("queued: A\nqueued: B\nqueued: local\n>");
  await screen(">");
  await echoScript.endTurn!(world, session);
  await world.advance(700_000);
  expect(phone.snapshot(session).inputs.filter((i) => i.id.startsWith("terminal-"))).toEqual([]);
});

test("a steer arriving during a write waits for the preceding queue acknowledgement", async () => {
  const { world, session, phone, screen, prompt } = await nativeSession();
  await prompt("C");
  await phone.call("session/prompt", { session, input_id: "now", when_busy: "steer", parts: [{ type: "text", text: "now" }] });
  expect(world.typed(session)).toBe("A\tB\tC\t");
  await screen("queued: A\nqueued: B\nqueued: C\n>");
  expect(world.typed(session)).toEndWith("C\tnow\r");
});

test.each(["local", "remote"])("a %s stop merges the queue with the existing draft without claiming it", async (where) => {
  const { world, session, phone, screen } = await nativeSession();
  await world.output(session, "\x1b]7501;state=working\x07");
  await screen("queued: A\nqueued: B\n> my draft");
  if (where === "remote") expect(await phone.call("session/interrupt", { session, idempotency_key: "stop" })).toEqual({});
  else await world.bridge.onLocalInput(session);
  await screen("> A B my draft");
  expect(phone.snapshot(session).inputs).toEqual([]);
  expect(world.typed(session)).not.toContain("\x15");
  // Sent from the composer, a message still says which input it was.
  await echoScript.deliver!(world, session, "A");
  expect(phone.snapshot(session).items.at(-1)?.body).toMatchObject({ type: "user_message", text: "A", input_id: "A" });
  expect(await phone.call("session/prompt", { session, input_id: "A", parts: [{ type: "text", text: "A" }] })).toMatchObject({ replayed: true, state: "cancelled" });
});

test("a successful stop is acknowledged even when the restored content cannot be cleared", async () => {
  const { world, session, phone, screen } = await nativeSession();
  await world.output(session, "\x1b]7501;state=working\x07");
  const id = phone.send({ method: "session/interrupt", params: { session, idempotency_key: "stop" } });
  await world.settle();
  await screen("> unrelated");
  await world.advance(2500);
  expect(phone.answers.get(id)).toEqual({ ok: true, value: {} });
  expect(phone.snapshot(session).inputs).toEqual([]);
  expect(world.typed(session)).toEndWith("\x1b");
});

test("a disappearing terminal never puts already promoted writes back in the queue", async () => {
  const { world, session, phone, screen } = await nativeSession();
  await screen("queued: A\nsteering: B\n>");
  await world.bridge.closeSession(session, "exit");
  await world.settle();
  const snapshot = phone.snapshot(session);
  expect(snapshot.inputs.find((i) => i.id === "B")).toMatchObject({ state: "unknown", error: { name: "agent_unreachable" } });
  expect(snapshot.inputs.find((i) => i.id === "A")?.state).toBe("queued");
  expect(snapshot.session.queue_paused?.reason).toBe("exited");
});

test("send_now runs a held command once the native terminal is idle", async () => {
  const { world, session, phone } = await nativeSession();
  await phone.call("session/command", { session, input_id: "cmd", name: "compact" });
  await world.bridge.closeSession(session, "exit");
  await world.settle();
  const next = world.restart();
  await next.open({ ...world.specs.get(session)!, reattach: { run: "next" } });
  const client = await next.connect("desktop");
  await client.subscribe(session);
  await next.screen(session, screenFromText(80, 24, ">"));
  await echoScript.endTurn!(next, session);
  for (const input_id of ["A", "B"]) await client.call("input/cancel", { session, input_id });
  await client.call("input/send_now", { session, input_id: "cmd" });
  expect(next.typed(session)).toBe("/compact\r");
});

test("failed group recall cancels only the missing rows and leaves an unrecognized draft alone", async () => {
  const { world, phone, session, screen, prompt } = await nativeSession();
  const id = phone.send({ method: "input/cancel", params: { session, input_id: "B", all: true } });
  await world.settle();
  await screen("> - MSG16 item 9: keep this exac[...Truncated text #3 +198 lines...]ep this exact text, it is");
  expect(phone.answers.get(id)).toMatchObject({ ok: false });
  expect(await prompt("A")).toMatchObject({ replayed: true, state: "cancelled" });
  expect(await prompt("B")).toMatchObject({ replayed: true, state: "cancelled" });
  expect(world.typed(session)).toEndWith("\x1b[A");
});

test("an unrecognized draft alone cannot withdraw rows without a recall key", async () => {
  const { phone, session, screen } = await nativeSession();
  await screen("> unrelated");
  expect(phone.snapshot(session).inputs.map((i) => i.state)).toEqual(["sending", "sending"]);
});

test("an empty composer after a recall attempt is not evidence of a draft", async () => {
  const { world, phone, session, screen } = await nativeSession();
  const id = phone.send({ method: "input/cancel", params: { session, input_id: "B", all: true } });
  await world.settle();
  await screen(">");
  await world.advance(2500);
  expect(phone.answers.get(id)).toMatchObject({ ok: false });
  expect(phone.snapshot(session).inputs.map((i) => i.state)).toEqual(["sending", "sending"]);
});

test("a delivery that raced a group recall wins over a newly visible draft", async () => {
  const { world, phone, session, screen, prompt } = await nativeSession();
  const id = phone.send({ method: "input/cancel", params: { session, input_id: "B", all: true } });
  await world.settle();
  await echoScript.deliver!(world, session, "A");
  await screen("> unrelated");
  expect(phone.answers.get(id)).toMatchObject({ ok: false });
  expect(await prompt("A")).toMatchObject({ replayed: true, state: "delivered" });
  expect(await prompt("B")).toMatchObject({ replayed: true, state: "cancelled" });
  expect(world.typed(session)).toEndWith("\x1b[A");
});

test("a visible steer is not a recalled draft", async () => {
  const { world, phone, session, screen } = await nativeSession();
  phone.send({ method: "input/cancel", params: { session, input_id: "B", all: true } });
  await world.settle();
  await screen("steering: A\n> unrelated");
  expect(phone.snapshot(session).inputs).toMatchObject([{ id: "A", state: "sending", native: true }]);
  expect(world.typed(session)).toEndWith("\x1b[A");
});

test("a promotion that recalls the draft but cannot verify it never submits or tracks it as sending", async () => {
  const { world, phone, session, screen, prompt } = await nativeSession();
  const id = phone.send({ method: "input/send_now", params: { session, input_id: "B" } });
  await world.settle();
  await screen("> unrelated");
  expect(phone.answers.get(id)).toMatchObject({ ok: false });
  expect(world.typed(session)).toEndWith("\x1b[A");
  expect(await prompt("A")).toMatchObject({ replayed: true, state: "cancelled" });
  expect(await prompt("B")).toMatchObject({ replayed: true, state: "cancelled" });
});

test("a clipped first preview during the second write is corrected in screen order before interrupt", async () => {
  const world = nativeWorld();
  const session = await echoScript.start(world);
  const phone = await world.connect("phone");
  await phone.subscribe(session);
  const screen = (text: string) => world.screen(session, screenFromText(240, 24, text));
  const first = "从码头出发，沿河步行，经过一片开满鲜花的草地，再到山脚的车站集合。".repeat(3).slice(0, 77);
  const second = "请将今天中午的天气记录和傍晚的云层变化整理成两份简短的观察笔记。";
  await echoScript.deliver!(world, session, "start");
  await world.output(session, "\x1b]7501;state=working\x07");
  await screen(">");
  await phone.call("session/prompt", { session, input_id: "a", parts: [{ type: "text", text: first }] });
  await screen(`queued: ${first}\n>`);
  await phone.call("session/prompt", { session, input_id: "b", parts: [{ type: "text", text: second }] });
  await screen(`queued: ${first}\n> ${second}`);
  await screen(`queued: ${first.slice(0, 39)}\n> ${second}`);
  await screen(`queued: ${first.slice(0, 58)}\nqueued: ${first.slice(0, 39)}\n> ${second}`);
  await screen(`queued: ${first}\nqueued: ${second}\n>`);
  await world.advance(700_000);
  expect(phone.snapshot(session).inputs).toMatchObject([
    { id: "a", native: true, state: "queued", position: 1 },
    { id: "b", native: true, state: "queued", position: 2 },
  ]);
  expect(world.typed(session)).toBe(`${first}\t${second}\t`);
  const id = phone.send({ method: "session/interrupt", params: { session, idempotency_key: "stop" } });
  await world.settle();
  await screen(`> ${first} ${second}`);
  expect(world.typed(session)).toEndWith("\x15");
  await screen(">");
  expect(phone.answers.get(id)).toMatchObject({
    ok: true,
    value: {
      returned: [
        { id: "a", returned: true },
        { id: "b", returned: true },
      ],
    },
  });
  expect(phone.snapshot(session).inputs).toEqual([]);
});

test.each(["live", "restart"])("only a disappearance without promotion evidence can be reversed (%s)", async (mode) => {
  const { world, session, phone, screen } = await nativeSession();
  await screen(">");
  expect(phone.snapshot(session).inputs.map((i) => i.state)).toEqual(["sending", "sending"]);
  await screen("steering: B\n>");
  const current = mode === "live" ? world : world.restart();
  if (current !== world) await current.open({ ...world.specs.get(session)!, reattach: { run: phone.snapshot(session).session.run!.id } });
  const client = await current.connect("next");
  await client.subscribe(session);
  await current.screen(session, screenFromText(80, 24, "queued: A\nqueued: B\n>"));
  expect(client.snapshot(session).inputs).toMatchObject([
    { id: "A", state: "queued", native: true, position: 1 },
    { id: "B", state: "sending", native: true },
  ]);
  expect(current.typed(session)).toBe(current === world ? "A\tB\t" : "");
});

test("an inferred promotion returns to its screen position ahead of held inputs, including on replay", async () => {
  const { world, session, phone, screen, prompt } = await nativeSession();
  await screen("queued: B\n> draft");
  await prompt("C");
  await screen("queued: A\nqueued: B\n> draft");
  const next = world.restart();
  await next.open({ ...world.specs.get(session)!, reattach: { run: phone.snapshot(session).session.run!.id } });
  const desk = await next.connect("desk");
  await desk.subscribe(session);
  expect(desk.snapshot(session).inputs.map((i) => [i.id, i.state, i.position, !!i.native])).toEqual([
    ["A", "queued", 1, true],
    ["B", "queued", 2, true],
    ["C", "queued", 3, false],
  ]);
  expect(next.typed(session)).toBe("");
});

test("a lingering confirmed preview does not count towards a restored row's position", async () => {
  const { phone, screen, prompt, session } = await nativeSession();
  await prompt("C");
  await screen("queued: A\nqueued: B\nqueued: C\n>");
  await screen("queued: C\nsteering: A\n>");
  await screen("queued: A\nqueued: B\nqueued: C\n>");
  expect(phone.snapshot(session).inputs.map((i) => [i.id, i.state, i.position])).toEqual([
    ["A", "sending", undefined],
    ["B", "queued", 1],
    ["C", "queued", 2],
  ]);
});

test.each([
  ["B", "C"],
  ["C", "B"],
])("a new native row follows screen order even when an earlier row disappears (%s, %s)", async (first, second) => {
  const { world, phone, screen, prompt, session } = await nativeSession();
  const queued = () =>
    phone
      .snapshot(session)
      .inputs.filter((i) => i.state === "queued")
      .sort((a, b) => a.position! - b.position!)
      .map((i) => [i.id, i.position]);
  await prompt("C");
  const preview = `queued: ${first}\nqueued: ${second}\n>`;
  await screen(preview);
  expect(queued()).toEqual([
    [first, 1],
    [second, 2],
  ]);
  await screen(`queued: A\n${preview}`);
  expect(queued()).toEqual([
    ["A", 1],
    [first, 2],
    [second, 3],
  ]);
  await world.output(session, "\x1b]7501;state=working\x07");
  const stop = phone.send({ method: "session/interrupt", params: { session, idempotency_key: "stop" } });
  await world.settle();
  await screen(`> A ${first} ${second}`);
  await screen(">");
  expect(phone.answers.get(stop)).toMatchObject({ ok: true, value: { returned: [{ id: "A" }, { id: first }, { id: second }] } });
});

test("a user message delivers a restored native row without a second write", async () => {
  const { world, phone, screen, prompt, session } = await nativeSession();
  await screen("queued: B\n>");
  await screen("queued: A\nqueued: B\n>");
  expect(phone.snapshot(session).inputs[0]).toMatchObject({ id: "A", state: "queued", position: 1, native: true });
  await echoScript.deliver!(world, session, "A");
  expect(await prompt("A")).toMatchObject({ replayed: true, state: "delivered" });
  expect(phone.snapshot(session).inputs).toMatchObject([{ id: "B", state: "queued", position: 1 }]);
  expect(world.typed(session)).toBe("A\tB\t");
});

const states = (client: { snapshot(session: string): { inputs: readonly { id: string; state: string; position?: number | undefined; native?: boolean | undefined }[] } }, session: string) =>
  client.snapshot(session).inputs.map((i) => [i.id, i.state, i.position, !!i.native]);

test("rows the terminal has no room for stay queued, and count as taken only once the whole queue shows them gone", async () => {
  const { world, session, phone, screen } = await nativeSession();
  const queued = [
    ["A", "queued", 1, true],
    ["B", "queued", 2, true],
  ];
  await screen("queued: A\nqueue clipped\n> a tall draft");
  await world.advance(700_000);
  expect(states(phone, session)).toEqual(queued);
  await screen("queued: A\nqueued: B\n> draft");
  expect(states(phone, session)).toEqual(queued);
  await screen("queued: A\nqueue clipped\n> a tall draft");
  await screen("queued: A\n> draft");
  expect(states(phone, session).sort()).toEqual([
    ["A", "queued", 1, true],
    ["B", "sending", undefined, true],
  ]);
  expect(world.typed(session)).toBe("A\tB\t");
});

test("a prompt sent into a queue that has no room for it is not given up", async () => {
  const { world, session, phone, screen, prompt } = await nativeSession();
  await screen("queued: A\nqueue clipped\n>");
  await prompt("C");
  expect(world.typed(session)).toBe("A\tB\tC\t");
  await screen("queued: A\nqueue clipped\n> ");
  await world.advance(60_000);
  expect(states(phone, session).at(-1)).toEqual(["C", "queued", 3, true]);
  await screen("queued: A\nqueued: B\nqueued: C\n>");
  expect(states(phone, session).map(([id]) => id)).toEqual(["A", "B", "C"]);
});

test.each([false, true])("a row that comes back after the bridge stopped waiting for it is queued again (restarted: %s)", async (restarted) => {
  const first = await nativeSession();
  const { session } = first;
  await first.screen("queued: B\n>");
  await first.world.advance(700_000);
  expect(states(first.phone, session).find(([id]) => id === "A")).toEqual(["A", "unknown", undefined, false]);
  let world = first.world;
  let client = first.phone;
  if (restarted) {
    world = first.world.restart();
    await world.open({ ...first.world.specs.get(session)!, reattach: { run: first.phone.snapshot(session).session.run!.id } });
    client = await world.connect("desk");
    await client.subscribe(session);
  }
  await world.screen(session, screenFromText(80, 24, "queued: A\nqueued: B\n>"));
  expect(states(client, session).sort()).toEqual([
    ["A", "queued", 1, true],
    ["B", "queued", 2, true],
  ]);
  await echoScript.deliver!(world, session, "A");
  expect(states(client, session)).toEqual([["B", "queued", 1, true]]);
  expect(world.typed(session)).toBe(restarted ? "" : "A\tB\t");
});

test("a row typed at the terminal stays one row when more of it comes into view", async () => {
  const { world, session, phone, screen } = await nativeSession();
  for (const row of ["typed…\nqueue clipped", "typed here…", "typed here at the desk"]) {
    await world.bridge.onLocalInput(session);
    await screen(`queued: A\nqueued: B\nqueued: ${row}\n>`);
  }
  expect(states(phone, session).map(([id, state]) => [String(id).startsWith("terminal-") ? "terminal" : id, state])).toEqual([
    ["A", "queued"],
    ["B", "queued"],
    ["terminal", "queued"],
  ]);
});
