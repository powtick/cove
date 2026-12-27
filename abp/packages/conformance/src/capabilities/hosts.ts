/**
 * `bridge.hosts@1`: the aggregator, tested with several echo bridges in a
 * {@link Hub}. Each case starts a hub of its own.
 */
import type { Cursor, JsonObject, JsonValue, SessionSummary } from "@agent-bridge/protocol";
import { concatBytes, utf8Encode } from "@agent-bridge/protocol";
import { encodeFrame, FrameKind } from "@agent-bridge/wire";

import { Hub, type HubOptions } from "../hub.js";
import { MemoryStore } from "../memory-store.js";
import type { Answer, WorldClient, WorldStore } from "../world.js";
import { check, equal, shown, text } from "./case.js";
import { echoScript } from "./echo-script.js";

/** What an aggregator case gets: how to start its hub. */
export interface HubEnv {
  start(options: HubOptions): Promise<Hub>;
}

/** A case of the aggregator. */
export interface HubCase {
  readonly card: string;
  readonly title: string;
  run(env: HubEnv): Promise<void>;
}

const define = (title: string, run: (env: HubEnv) => Promise<void>): HubCase => ({ card: "bridge.hosts@1", title, run });

/** Sends any request (an extension method too) and returns its answer. */
async function ask(client: WorldClient, method: string, params: JsonObject): Promise<Answer> {
  return (client.request as (m: string, p: unknown) => Promise<Answer>)(method, params);
}

const errorName = (answer: Answer): string | undefined => (answer.ok ? undefined : answer.error.data?.name);

/** Every page of the list, following the tokens. */
async function allPages(client: WorldClient, params: JsonObject): Promise<{ pages: SessionSummary[][]; tokens: (string | undefined)[] }> {
  const pages: SessionSummary[][] = [];
  const tokens: (string | undefined)[] = [];
  let before: string | undefined;
  for (let i = 0; i < 50; i++) {
    const answer = await ask(client, "sessions/list", { ...params, ...(before === undefined ? {} : { before }) });
    check(answer.ok, `sessions/list failed: ${JSON.stringify(answer)}`);
    const value = answer.value as { sessions: SessionSummary[]; next?: string };
    pages.push(value.sessions);
    tokens.push(value.next);
    if (value.next === undefined) break;
    before = value.next;
  }
  return { pages, tokens };
}

/** The summary of a session in a client's list (as listed and pushed). */
const listed = (client: WorldClient, session: string) => client.engine.list().find((s) => s.id === session);

/** The numbered events a client got for a session, as `seq`s. */
const seqs = (client: WorldClient, session: string) => client.events.filter((e) => e.session === session).map((e) => `${e.epoch}.${e.seq}`);

/** Whether the seqs a client got go up by one, with no repeat. */
const consecutive = (list: readonly string[]) => list.every((s, i) => i === 0 || Number(s.split(".")[1]) === Number(list[i - 1]!.split(".")[1]) + 1);

export const hostsCases: readonly HubCase[] = [
  define("the list merges every host's sessions, newest activity first, in pages; `host` picks one host", async ({ start }) => {
    const hub = await start({ hosts: [{ id: "h1" }, { id: "h2" }] });
    const ids: string[] = [];
    for (let i = 0; i < 7; i++) {
      ids.push(await hub.start(i % 2 === 0 ? "h1" : "h2"));
      await hub.advance(1_000);
    }
    const c = await hub.connect("c1");
    const whole = await allPages(c, { limit: 500 });
    equal(
      whole.pages.flat().map((s) => s.id),
      [...ids].reverse(),
      "one page, newest first",
    );
    for (const s of whole.pages.flat()) equal(s.host?.id, ids.indexOf(s.id) % 2 === 0 ? "h1" : "h2", `host of ${s.id}`);
    const paged = await allPages(c, { limit: 2 });
    equal(
      paged.pages.map((p) => p.length),
      [2, 2, 2, 1],
      "pages of two",
    );
    equal(
      paged.pages.flat().map((s) => s.id),
      [...ids].reverse(),
      "the pages hold every session once, in order",
    );
    equal(paged.tokens.at(-1), undefined, "the last page has no token");
    const h2 = await allPages(c, { limit: 500, host: "h2" });
    equal(
      h2.pages.flat().map((s) => s.id),
      ids.filter((_, i) => i % 2 === 1).reverse(),
      "host h2 only",
    );
    equal(errorName(await ask(c, "sessions/list", { host: "nowhere" })), "invalid_params", "an unknown host");
    equal(errorName(await ask(c, "sessions/list", { before: "not a token" })), "invalid_params", "a bad token");
  }),

  define("watching: changes of every host are pushed with the aggregator's own consecutive cursor", async ({ start }) => {
    const hub = await start({ hosts: [{ id: "h1" }, { id: "h2" }] });
    const a = await hub.start("h1");
    const c = await hub.connect("c1");
    const list = (await c.call("sessions/list", {})) as { cursor: Cursor };
    const watch = (await c.call("sessions/watch", { watch: true, after: list.cursor })) as { reset: boolean };
    equal(watch.reset, false, "watching from the list's cursor");
    const b = await hub.start("h2");
    await hub.turn("h1", a, 1);
    await hub.turn("h2", b, 1);
    // A bridge pushes a session's summary at most every 250 ms.
    await hub.advance(1_000);
    const pushes = hub.notifications("c1", "sessions/changed");
    check(pushes.length >= 3, "changes of both hosts are pushed");
    const cursors = pushes.map((p) => p.cursor as unknown as Cursor);
    check(
      cursors.every((cur, i) => cur.epoch === list.cursor.epoch && cur.seq === list.cursor.seq + i + 1),
      `one stream, consecutive: ${JSON.stringify(cursors)}`,
    );
    equal(c.of("list_reset").length, 0, "the client never had to list again");
    equal(listed(c, b)?.host?.id, "h2", "a session of the other host came by push");
    equal(listed(c, a)?.last_turn?.reply, "answer 1", "the latest summary of h1's session");
  }),

  define("a host's list stream that starts over is listed again, and only the differences are pushed", async ({ start }) => {
    const hub = await start({ hosts: [{ id: "h1" }, { id: "h2" }] });
    const a = await hub.start("h1");
    const b = await hub.start("h2");
    const c = await hub.connect("c1");
    await c.call("sessions/list", {});
    await c.call("sessions/watch", { watch: true });
    await hub.advance(1_000);
    const before = hub.notifications("c1", "sessions/changed").length;
    // h1 says its list stream moved to another epoch, with a session that a full listing does not have.
    const ghost = { ...listed(c, a)!, id: "0000000f-0000-7000-8000-000000000001" };
    await hub.inject("h1", "sessions/changed", { cursor: { epoch: 999, seq: 1 }, upsert: [ghost as unknown as JsonObject] });
    const pushes = hub.notifications("c1", "sessions/changed").slice(before);
    equal(
      pushes.map((p) => [((p.upsert ?? []) as JsonValue[]).map((s) => (s as { id: string }).id), p.remove ?? []]),
      [
        [[ghost.id], []],
        [[], [ghost.id]],
      ],
      "the pushed session, then its removal once the host was listed again; nothing else",
    );
    check(listed(c, ghost.id) === undefined && listed(c, a) !== undefined && listed(c, b) !== undefined, "the list is the hosts' again");
    equal(c.of("list_reset").length, 0, "the aggregator's own stream went on");
  }),

  define("a host that comes back after changes while it was away is listed again: gone sessions are removed, new ones added", async ({ start }) => {
    const hub = await start({ hosts: [{ id: "h1" }, { id: "h2" }] });
    const a = await hub.start("h1");
    const gone = await hub.start("h1");
    const c = await hub.connect("c1");
    await c.call("sessions/list", {});
    await c.call("sessions/watch", { watch: true });
    await hub.down("h1");
    // The product of h1 deletes a session's data while the aggregator cannot see it.
    (hub.world("h1").store as MemoryStore).delete(gone);
    await hub.world("h1").bridge.forgetSession(gone);
    const fresh = await hub.start("h1");
    hub.up("h1");
    await hub.advance(5_000);
    check(listed(c, gone) === undefined, "the session the host deleted while away is removed");
    equal(listed(c, fresh)?.host?.id, "h1", "the session it started while away is added");
    equal(listed(c, a)?.state.presence, "live", "the others show their real state again");
    check(
      hub.notifications("c1", "sessions/changed").some((p) => ((p.remove ?? []) as JsonValue[]).includes(gone)),
      "the removal was pushed",
    );
  }),

  define("session methods go to the session's host; create and import go to the host they name", async ({ start }) => {
    const hub = await start({ hosts: [{ id: "h1" }, { id: "h2" }] });
    const a = await hub.start("h1");
    const b = await hub.start("h2");
    const c = await hub.connect("c1");
    await c.call("session/prompt", { session: b, input_id: "in-1", parts: text("for host two") });
    check(hub.world("h2").typed(b).includes("for host two"), "typed into h2's terminal");
    equal(hub.world("h1").typed(a), "", "nothing typed on h1");
    await c.call("session/set_meta", { session: a, title: "named on h1", idempotency_key: "k-1" });
    equal(hub.world("h1").bridge.engine.session(a)?.title, "named on h1", "h1 changed its session");
    const created = (await c.call("session/create", { agent: "echo", host: "h2", idempotency_key: "k-2" })) as { session: { id: string; host?: { id: string } } };
    equal(created.session.host?.id, "h2", "created on h2");
    equal([hub.world("h1").launches.length, hub.world("h2").launches.length], [0, 1], "only h2 launched");
    equal(hub.aggregator.engine.hostOf(created.session.id), "h2", "the new session is routed to h2 at once");
    await c.call("session/prompt", { session: created.session.id, input_id: "in-2", parts: text("first") });
    equal(errorName(await ask(c, "session/create", { agent: "echo", idempotency_key: "k-3" })), "invalid_params", "two hosts could create: one must be named");
    equal(errorName(await ask(c, "session/create", { agent: "echo", host: "nowhere", idempotency_key: "k-4" })), "invalid_params", "an unknown host");
    equal(errorName(await ask(c, "session/prompt", { session: "00000000-0000-7000-8000-00000000ffff", input_id: "x", parts: text("x") })), "unknown_session", "a session nobody has");
    const one = await ask(c, "sessions/import", { host: "h1" });
    check(one.ok, "import on h1");
    const all = await ask(c, "sessions/import", {});
    check(all.ok && typeof (all.value as { imported: number }).imported === "number", "import on every host, counted together");
  }),

  define("events pass through unchanged: a client of the aggregator sees what a client of the host sees, cursor for cursor", async ({ start }) => {
    const hub = await start({ hosts: [{ id: "h1" }, { id: "h2" }] });
    const a = await hub.start("h1");
    await hub.turn("h1", a, 1);
    const direct = await hub.world("h1").connect("direct");
    const via = await hub.connect("c1");
    await direct.subscribe(a);
    await via.subscribe(a);
    void direct.events;
    void via.events;
    for (let n = 2; n <= 4; n++) await hub.turn("h1", a, n);
    equal(shown(via.snapshot(a)), shown(direct.snapshot(a)), "the same timeline, state and cursor");
    equal(seqs(via, a), seqs(direct, a), "the same numbered events");
    equal(via.snapshot(a).session.capabilities, direct.snapshot(a).session.capabilities, "session capabilities pass through unchanged");
    // Away, then back with a cursor: the host replays what was missed.
    const at = via.snapshot(a).cursor;
    await hub.disconnect(via);
    await hub.turn("h1", a, 5);
    const back = await hub.reconnect(via, "c2");
    const answer = (await back.call("session/subscribe", { session: a, after: at })) as { mode: string };
    equal(answer.mode, "replay", "a replay from the cursor");
    equal(shown(back.snapshot(a)), shown(direct.snapshot(a)), "caught up");
  }),

  define("terminal channels are the client connection's own, mapped to each host's channels", async ({ start }) => {
    const hub = await start({ hosts: [{ id: "h1" }, { id: "h2" }] });
    const a = await hub.start("h1");
    const b = await hub.start("h2");
    const c = await hub.connect("c1");
    const ra = (await c.call("session/subscribe", { session: a, terminal: true })) as { terminal: { channel: number } };
    const rb = (await c.call("session/subscribe", { session: b, terminal: true })) as { terminal: { channel: number } };
    equal([ra.terminal.channel, rb.terminal.channel], [1, 2], "one channel per attach on this connection (both hosts said channel 1)");
    await hub.world("h1").output(a, "hello from a");
    await hub.world("h2").output(b, "hello from b");
    await hub.settle();
    check(c.terminal.get(1)?.includes("hello from a") && !c.terminal.get(1)?.includes("hello from b"), "h1's output on channel 1");
    check(c.terminal.get(2)?.includes("hello from b") && !c.terminal.get(2)?.includes("hello from a"), "h2's output on channel 2");
    c.type(2, "typed-to-b");
    await hub.settle();
    check(hub.world("h2").typed(b).includes("typed-to-b") && !hub.world("h1").typed(a).includes("typed-to-b"), "input reaches h2's terminal");
    const control = (await c.call("terminal/take_control", { session: b, cols: 100, rows: 30 })) as { channel: number; controller: { kind: string; conn?: string } };
    equal([control.channel, control.controller], [2, { kind: "client", conn: "c1" }], "the controller is named by the client's own connection");
    const states = hub.notifications("c1", "terminal/state");
    check(states.length > 0 && states.every((s) => s.channel === 2 && (s.controller as { conn?: string }).conn === "c1"), `terminal/state on the client's channel: ${JSON.stringify(states)}`);
    const again = (await c.call("terminal/attach", { session: a })) as { channel: number };
    equal(again.channel, 3, "attaching again gives a new channel");
    await hub.world("h1").output(a, "after reattach");
    await hub.settle();
    check(c.terminal.get(3)?.includes("after reattach") && !c.terminal.get(1)?.includes("after reattach"), "the old channel is void");
  }),

  define("a client that falls behind on terminal output skips it and gets a new picture on the same channel, keeping control of the terminal", async ({ start }) => {
    const hub = await start({ hosts: [{ id: "h1" }], aggregator: { terminalHighWater: 4 } });
    const a = await hub.start("h1");
    await hub.world("h1").output(a, "earlier output\r\n");
    const c = await hub.connect("c1");
    const r = (await c.call("session/subscribe", { session: a, terminal: true })) as { terminal: { channel: number } };
    await c.call("terminal/take_control", { session: a, cols: 100, rows: 30 });
    // Another client on the same terminal hears every change of control.
    const watcher = await hub.connect("c2");
    const watched = (await watcher.call("terminal/attach", { session: a })) as { channel: number };
    const link = hub.aggregator.engine.legLink("c1", "h1")!;
    c.terminal.set(r.terminal.channel, "");
    // Two output frames at once from the host's channel 1: the first goes out, the second is skipped.
    await hub.aggregator.onLinkBytes(link, concatBytes(encodeFrame(FrameKind.TerminalOutput, 1, utf8Encode("first")), encodeFrame(FrameKind.TerminalOutput, 1, utf8Encode("second"))));
    await hub.settle();
    const got = c.terminal.get(r.terminal.channel) ?? "";
    check(got.startsWith("first") && !got.includes("second"), `skipped while behind: ${JSON.stringify(got)}`);
    check(got.includes("\x1bc") && got.includes("earlier output"), "a new picture of the host's terminal followed, on the same channel");
    const state = hub.notifications("c2", "terminal/state").at(-1);
    equal([state?.channel, (state?.controller as { conn?: string } | undefined)?.conn, state?.cols, state?.rows], [watched.channel, "c1", 100, 30], "it holds the terminal again, at its size");
  }),

  define("without a mirror, a host that goes away leaves its sessions unknown, refuses changes and resets subscribers; back, they subscribe again", async ({ start }) => {
    const hub = await start({ hosts: [{ id: "h1" }, { id: "h2" }] });
    const a = await hub.start("h1");
    const b = await hub.start("h2");
    const c = await hub.connect("c1");
    await c.call("sessions/list", {});
    await c.call("sessions/watch", { watch: true });
    await c.subscribe(a);
    await c.subscribe(b);
    await hub.down("h1");
    const away = listed(c, a)!.state;
    equal([away.presence, away.activity, away.fresh], ["unknown", "unknown", false], "h1's session is unknown and not fresh");
    equal(listed(c, b)!.state.presence, "live", "h2's session is as it was");
    equal(
      c.of("resync").map((r) => [r.session, r.reason]),
      [[a, "gap"]],
      "only h1's subscriber starts over",
    );
    const hosts = (await c.call("hosts/list", {})) as { hosts: { host: { id: string }; status: string }[] };
    equal(
      hosts.hosts.map((h) => [h.host.id, h.status]),
      [
        ["h1", "unreachable"],
        ["h2", "connected"],
      ],
      "hosts/list",
    );
    check(
      hub.notifications("c1", "hosts/changed").some((p) => (p.host as { status: string }).status === "unreachable"),
      "hosts/changed told the client",
    );
    const refused = await ask(c, "session/prompt", { session: a, input_id: "x", parts: text("x") });
    check(!refused.ok && refused.error.data?.name === "host_unreachable" && refused.error.data.retryable === true, "a change fails, and may be retried");
    equal(errorName(await ask(c, "session/subscribe", { session: a })), "host_unreachable", "no copy to subscribe to");
    equal(errorName(await ask(c, "item/content", { session: a, item: "i", field: "output" })), "host_unreachable", "nor original content");
    await c.call("session/prompt", { session: b, input_id: "y", parts: text("still here") });
    hub.up("h1");
    await hub.advance(5_000);
    equal(listed(c, a)!.state.presence, "live", "back: the real state");
    const again = await c.subscribe(a);
    check(again.session.state.presence === "live", "subscribing works again");
    await hub.turn("h1", a, 1);
    equal(c.snapshot(a).turns.length, 1, "and events follow");
  }),

  define("with a mirror, the copy answers reads while the host is away; subscribers keep their cursor and the missed events follow once it is back", async ({ start }) => {
    const hub = await start({ hosts: [{ id: "h1", mirror: true }, { id: "h2" }] });
    const a = await hub.start("h1");
    for (let n = 1; n <= 3; n++) await hub.turn("h1", a, n);
    const c = await hub.connect("c1", { "session.status@1": {} });
    await c.subscribe(a, { terminal: true });
    void c.events;
    const before = shown(c.snapshot(a));
    await hub.down("h1");
    equal(c.of("resync").length, 0, "the subscriber is not reset");
    const d = await hub.connect("c2");
    const copy = await d.subscribe(a);
    equal([copy.session.state.presence, copy.session.state.fresh], ["unknown", false], "the copy says nothing can be told");
    equal(shown(copy).slice(0, 3), before.slice(0, 3), "the copy's cursor, turns and items");
    const older = await ask(d, "session/subscribe", { session: a, tail_turns: 1 });
    check(older.ok, "a snapshot of one turn");
    const page = await ask(d, "session/history", { session: a, before: d.snapshot(a).before!, epoch: d.snapshot(a).cursor.epoch });
    check(page.ok && (page.value as { turns: unknown[] }).turns.length === 2, `older turns from the copy: ${JSON.stringify(page)}`);
    const turn = await ask(d, "session/turn", { session: a, turn: copy.turns[0]!.id, epoch: copy.cursor.epoch });
    check(turn.ok, `a whole turn from the copy: ${JSON.stringify(turn)}`);
    equal(errorName(await ask(d, "session/prompt", { session: a, input_id: "x", parts: text("x") })), "host_unreachable", "changes still fail");
    equal(errorName(await ask(d, "terminal/attach", { session: a })), "host_unreachable", "so does the terminal");
    // The host works on while the aggregator cannot reach it.
    await hub.turn("h1", a, 4);
    hub.up("h1");
    await hub.advance(5_000);
    equal(c.of("resync").length, 0, "still no reset");
    equal(c.snapshot(a).turns.length, 4, "the missed turn followed");
    check(consecutive(seqs(c, a)), `cursors stayed continuous: ${seqs(c, a).join(" ")}`);
    const direct = await hub.world("h1").connect("direct");
    equal(shown(c.snapshot(a)), shown(await direct.subscribe(a)), "the same as the host's own client");
    equal(
      d.of("resync").map((r) => r.reason),
      ["gap"],
      "the client that took the copy's snapshot starts over once, to see the real state",
    );
    check((await d.subscribe(a)).session.state.presence === "live", "and sees it");
    await hub.world("h1").output(a, "after the outage");
    await hub.settle();
    const channel = c.engine.terminalChannel(a)!;
    check(c.terminal.get(channel)?.includes("after the outage"), "the terminal came back on the client's channel");
  }),

  define("a mirror's subscribers start over when the host began a new epoch while it was away", async ({ start }) => {
    const hub = await start({ hosts: [{ id: "h1", mirror: true }] });
    const a = await hub.start("h1");
    for (let n = 1; n <= 3; n++) await hub.turn("h1", a, n);
    const c = await hub.connect("c1");
    const snapshot = await c.subscribe(a);
    await hub.down("h1");
    await echoScript.rewind!(hub.world("h1"), a, snapshot.turns[2]!.id);
    await hub.settle();
    const epoch = hub.world("h1").bridge.engine.session(a) && (await (await hub.world("h1").connect("direct")).subscribe(a)).cursor.epoch;
    check(epoch === 2, "the host is in a new epoch");
    hub.up("h1");
    await hub.advance(5_000);
    check(c.of("resync").length === 1, `the subscriber was told to start over: ${JSON.stringify(c.of("resync"))}`);
    const again = await c.subscribe(a);
    equal([again.cursor.epoch, again.turns.length], [2, 2], "the new epoch");
    equal(hub.aggregator.engine.mirrorCursor(a)?.epoch, 2, "the mirror follows it");
  }),

  define("a mirror starts from a snapshot and copies older history in the background, a few sessions at a time", async ({ start }) => {
    const hub = await start({ hosts: [{ id: "h1", mirror: true }], aggregator: { mirrorConcurrency: 1, tailTurns: 5, mirrorPageTurns: 4 } });
    await hub.down("h1");
    // Sessions the mirror has never seen, longer than the snapshot it takes.
    const sessions: string[] = [];
    for (let i = 0; i < 3; i++) {
      const id = await hub.start("h1");
      for (let n = 1; n <= 12; n++) await hub.turn("h1", id, n);
      sessions.push(id);
    }
    hub.up("h1");
    const c = await hub.connect("c1");
    await hub.advance(5_000);
    check((await ask(c, "sessions/list", {})).ok, "the aggregator answers meanwhile");
    await hub.advance(10_000);
    const [base] = await hub.store.readEvents(sessions[0]!, 1);
    equal(base?.event.type, "_mirror_base", "the copy starts from the snapshot's base, at its cursor");
    check(base!.seq > 1, "not from the first event");
    await hub.down("h1");
    for (const id of sessions) {
      const snapshot = await c.subscribe(id, { tail_turns: 2 });
      let turns = snapshot.turns.length;
      let before = snapshot.before;
      while (before !== undefined) {
        const page = await ask(c, "session/history", { session: id, before, epoch: snapshot.cursor.epoch, turns: 3 });
        check(page.ok, `history from the copy: ${JSON.stringify(page)}`);
        const value = page.value as { turns: unknown[]; before?: string };
        turns += value.turns.length;
        before = value.before;
      }
      equal(turns, 12, `every turn of ${id} was copied`);
    }
  }),

  define("a mirror whose snapshot held only part of a long turn copies the rest and answers for all of its items while the host is away", async ({ start }) => {
    const hub = await start({ hosts: [{ id: "h1", mirror: true, config: { max_frame_payload: 16 * 1024 } }] });
    await hub.down("h1");
    const session = await hub.start("h1");
    const world = hub.world("h1");
    await echoScript.deliver!(world, session, "a long one");
    for (let i = 0; i < 40; i++) await echoScript.reply!(world, session, `${i} ${"x".repeat(600)}`);
    await echoScript.endTurn!(world, session);
    hub.up("h1");
    const c = await hub.connect("c1");
    await hub.advance(10_000);
    await hub.down("h1");
    const { cursor } = await c.subscribe(session);
    for (let at = c.snapshot(session); at.has_more_before; at = c.snapshot(session)) await c.call("session/history", { session, before: at.before!, epoch: cursor.epoch });
    const answers = c.snapshot(session).items.filter((i) => i.body.type === "agent_message");
    equal(answers.length, 40, "every answer was copied");
    for (const item of [answers[0]!, answers.at(-1)!]) {
      const content = await ask(c, "item/content", { session, item: item.id, field: "text" });
      check(content.ok, `the original text from the copy: ${JSON.stringify(content).slice(0, 200)}`);
    }
  }),

  define("a mirror outlives the aggregator: restarted while the host is away, it still lists and answers from its store", async ({ start }) => {
    const first = await start({ hosts: [{ id: "h1", mirror: true }, { id: "h2" }] });
    const a = await first.start("h1");
    for (let n = 1; n <= 3; n++) await first.turn("h1", a, n);
    const view = await first.connect("c0");
    const before = shown(await view.subscribe(a));
    await first.down("h1");
    const hub = await first.restart();
    const c = await hub.connect("c1");
    await c.call("sessions/list", {});
    equal([listed(c, a)?.host?.id, listed(c, a)?.state.presence], ["h1", "unknown"], "listed from the mirror, unknown");
    const copy = await c.subscribe(a);
    equal(shown(copy).slice(0, 3), before.slice(0, 3), "the stored copy: cursor, turns and items");
    equal(copy.session.state.fresh, false, "not fresh");
    hub.up("h1");
    await hub.advance(5_000);
    await hub.turn("h1", a, 4);
    const fresh = await c.subscribe(a);
    equal(fresh.turns.length, 4, "the host is back, and its events follow");
  }),

  define("a copy read back after a restart keeps the inputs pending at its base", async ({ start }) => {
    const store = new MemoryStore();
    const first = await start({ hosts: [{ id: "h1", mirror: true }], store });
    const a = await first.start("h1");
    // The agent is busy with a turn: a prompt sent now queues behind it.
    await echoScript.deliver!(first.world("h1"), a, "question 1");
    const c = await first.connect("c1");
    await c.subscribe(a);
    const sent = c.call("session/prompt", { session: a, input_id: "q2", parts: text("queued one") });
    await first.settle();
    equal(
      c.engine.session(a)?.inputs.map((i) => [i.id, i.state]),
      [["q2", "queued"]],
      "the prompt waits in the queue",
    );
    // One store write fails: the mirror starts over from a snapshot taken now, with the prompt still queued at its base.
    store.failing.set(a, 1);
    await echoScript.reply!(first.world("h1"), a, "answer 1");
    await echoScript.endTurn!(first.world("h1"), a);
    await first.advance(5_000);
    const base = (await store.readEvents(a, 1)).filter((e) => e.event.type === "_mirror_base").at(-1);
    equal(
      (base?.event as { inputs?: { id: string }[] } | undefined)?.inputs?.map((i) => i.id),
      ["q2"],
      "the new base holds the queued prompt",
    );
    await first.down("h1");
    const hub = await first.restart();
    const d = await hub.connect("c2");
    const copy = await d.subscribe(a);
    equal(
      copy.inputs.map((i) => i.id),
      ["q2"],
      "the copy's base kept it",
    );
    await sent.catch(() => undefined);
  }),

  define("a mirror keeps the sessions in its scope: not the archived ones unless asked, and only recent ones when limited", async ({ start }) => {
    const first = await start({
      hosts: [
        { id: "h1", mirror: { activeWithinMs: 60_000 } },
        { id: "h2", mirror: { archived: true } },
      ],
    });
    const old = await first.start("h1");
    const archived = await first.start("h2");
    const c = await first.connect("c1");
    await c.call("session/set_meta", { session: archived, archived: true, idempotency_key: "k" });
    await first.advance(120_000);
    const recent = await first.start("h1");
    const hub = await first.restart();
    await hub.advance(5_000);
    const engine = hub.aggregator.engine;
    equal([engine.mirrorCursor(old) === undefined, engine.mirrorCursor(recent) !== undefined], [true, true], "only the recently active session of h1");
    check(engine.mirrorCursor(archived) !== undefined, "h2 mirrors archived sessions as asked");
  }),

  define("a mirror leaves out sessions the host never opened until the list shows them active or a client subscribes; a product can have them all", async ({ start }) => {
    const hub = await start({
      hosts: [
        { id: "h1", mirror: true },
        { id: "h2", mirror: { unopened: true } },
      ],
    });
    const c = await hub.connect("c1");
    const importedOn = async (host: string) => {
      await hub.advance(1_000);
      const listed = ((await c.call("sessions/list", {})) as { sessions: SessionSummary[] }).sessions;
      return listed.filter((s) => s.origin?.kind === "imported" && s.host?.id === host).map((s) => s.id);
    };
    // One session with a turn in its history, imported first; then one whose history holds no turn (opening it shows nothing new in the list).
    const empty = (host: string) =>
      hub
        .world(host)
        .files.set(
          `${hub.world(host).home}/.echo/sessions/old-${host}-2.jsonl`,
          utf8Encode(`${JSON.stringify({ type: "session", id: `old-${host}-2`, cwd: "/path/to/repo", created_at: "2025-12-31T09:00:00.000Z" })}\n`),
        );
    await echoScript.history!(hub.world("h1"), "old-h1-1", "old answer");
    await c.call("sessions/import", { host: "h1" });
    const [x] = await importedOn("h1");
    empty("h1");
    await c.call("sessions/import", { host: "h1" });
    const y = (await importedOn("h1")).find((id) => id !== x);
    await echoScript.history!(hub.world("h2"), "old-h2-1", "old answer");
    empty("h2");
    await c.call("sessions/import", { host: "h2" });
    const onH2 = await importedOn("h2");
    check(x !== undefined && y !== undefined && onH2.length === 2, "two sessions imported on each host");
    const engine = hub.aggregator.engine;
    equal([engine.mirrorCursor(x!), engine.mirrorCursor(y!)], [undefined, undefined], "h1 mirrors neither session it never opened");
    check(
      onH2.every((id) => engine.mirrorCursor(id) !== undefined),
      "h2 is configured to mirror them all",
    );
    // The host opens one for a client of its own: the list shows it, and the mirror follows.
    const direct = await hub.world("h1").connect("direct");
    await direct.subscribe(x!);
    await hub.advance(1_000);
    check(engine.mirrorCursor(x!) !== undefined && engine.mirrorCursor(y!) === undefined, "mirrored once the list showed it opened");
    // A client subscribes to the other through the aggregator.
    await c.subscribe(y!);
    await hub.advance(1_000);
    check(engine.mirrorCursor(y!) !== undefined, "mirrored once a client subscribed");
  }),

  define("a restarted aggregator copies only the older history its mirror does not have yet", async ({ start }) => {
    const first = await start({ hosts: [{ id: "h1", mirror: true }], aggregator: { tailTurns: 5, mirrorPageTurns: 4 } });
    await first.down("h1");
    const a = await first.start("h1");
    for (let n = 1; n <= 17; n++) await first.turn("h1", a, n);
    // The host goes away once one page of older history was copied.
    first.cutOn("h1", "session/history", 1);
    first.up("h1");
    await first.advance(5_000);
    equal(first.requests.filter((r) => r.method === "session/history").length, 2, "one page copied (5 turns in the snapshot, 4 older), the next request never reached the host");
    const hub = await first.restart();
    hub.up("h1");
    await hub.advance(10_000);
    equal(hub.requests.filter((r) => r.method === "session/history").length, 2, "after the restart only the 8 turns not copied yet: two pages of 4");
    await hub.down("h1");
    const c = await hub.connect("c1");
    const snapshot = await c.subscribe(a, { tail_turns: 1 });
    let turns = snapshot.turns.length;
    let before = snapshot.before;
    while (before !== undefined) {
      const page = (await c.call("session/history", { session: a, before, epoch: snapshot.cursor.epoch, turns: 5 })) as { turns: unknown[]; before?: string };
      turns += page.turns.length;
      before = page.before;
    }
    equal(turns, 17, "the copy has every turn");
  }),

  define("a mirror whose store fails starts over from a new snapshot, waiting longer each time, and stops after too many failures in a row", async ({ start }) => {
    const store = new MemoryStore();
    const hub = await start({ hosts: [{ id: "h1", mirror: true }], store, aggregator: { mirrorRetries: 3 } });
    const a = await hub.start("h1");
    const b = await hub.start("h1");
    await hub.turn("h1", a, 1);
    await hub.advance(1_000);
    // One write of a's next turn fails; the ones after it land.
    store.failing.set(a, 1);
    await hub.turn("h1", a, 2);
    equal(hub.errors().filter((e) => e === "mirror_store_failed").length, 1, "the failure was reported once");
    await hub.advance(5_000);
    await hub.turn("h1", a, 3);
    await hub.down("h1");
    const c = await hub.connect("c1");
    const copy = await c.subscribe(a);
    equal(
      copy.turns.map((t) => t.status),
      ["completed", "completed", "completed"],
      "the mirror started over and has every turn",
    );
    hub.up("h1");
    await hub.advance(5_000);
    // b's store keeps failing.
    store.failing.set(b, 1_000_000);
    await hub.turn("h1", b, 1);
    await hub.advance(120_000);
    equal(hub.errors().filter((e) => e === "mirror_store_failed").length, 1 + 3, "b was retried three times");
    equal(hub.errors().filter((e) => e === "mirror_stopped").length, 1, "then the mirror stopped for b, and said so");
    const notice = hub.notices.find((n) => n.kind === "error" && n.code === "mirror_stopped");
    check(notice?.kind === "error" && notice.session === b && notice.message.includes("4 store failures"), `the diagnostic names the session and the count: ${JSON.stringify(notice)}`);
  }),

  define("a session the host deletes leaves the list, and the product is told to delete the mirror's copy", async ({ start }) => {
    const hub = await start({ hosts: [{ id: "h1", mirror: true }] });
    const a = await hub.start("h1");
    const c = await hub.connect("c1");
    await c.call("sessions/list", {});
    await c.call("sessions/watch", { watch: true });
    (hub.world("h1").store as MemoryStore).delete(a);
    await hub.world("h1").bridge.forgetSession(a);
    await hub.settle();
    check(listed(c, a) === undefined, "removed from the list");
    equal(hub.forgotten, [a], "mirror_forget");
  }),

  define("extension methods go by `host`, then by `session`, then to the aggregator's handler, else -32601", async ({ start }) => {
    const where = (host: string) => () => ({ from: host });
    const hub = await start({
      hosts: [
        { id: "h1", config: { extensions: ["_x/where"] }, extensions: { "_x/where": where("h1") } },
        { id: "h2", config: { extensions: ["_x/where"] }, extensions: { "_x/where": where("h2") } },
      ],
      extensions: { "_x/where": () => ({ from: "hub" }) },
      aggregator: { extensions: ["_x/where"] },
    });
    const a = await hub.start("h1");
    const c = await hub.connect("c1");
    const from = async (params: JsonObject) => {
      const answer = await ask(c, "_x/where", params);
      return answer.ok ? (answer.value as { from: string }).from : answer.error.data?.name;
    };
    equal(await from({ host: "h2" }), "h2", "by host");
    equal(await from({ host: "h2", session: a }), "unknown_session", "host first (h2 does not have h1's session, and says so)");
    equal(await from({ session: a }), "h1", "then by the session's host");
    equal(await from({}), "hub", "then the aggregator's handler");
    equal(await from({ host: "nowhere" }), "invalid_params", "an unknown host");
    equal(await from({ session: "00000000-0000-7000-8000-00000000ffff" }), "unknown_session", "a session nobody has");
    const none = await ask(c, "_y/none", {});
    check(!none.ok && none.error.code === -32601, "a method nobody handles");
    equal(
      hub.extensionCalls.map((x) => x.method),
      ["_x/where"],
      "the product's handler got only the call without host or session",
    );
  }),

  define("an extension notification about a session reaches only its subscribers; one without a session goes only to the product", async ({ start }) => {
    const hub = await start({ hosts: [{ id: "h1" }] });
    const a = await hub.start("h1");
    const b = await hub.start("h1");
    const c = await hub.connect("c1");
    const d = await hub.connect("c2");
    await c.subscribe(a);
    await d.subscribe(b);
    await hub.inject("h1", "_x/note", { session: a, n: 1 });
    await hub.inject("h1", "_x/note", { n: 2 });
    equal(hub.notifications("c1", "_x/note"), [{ session: a, n: 1 }], "the subscriber of the session, unchanged");
    equal(hub.notifications("c2", "_x/note"), [], "not the others");
    equal(
      hub.notices.flatMap((n) => (n.kind === "extension" ? [[n.host, n.method, n.params]] : [])),
      [["h1", "_x/note", { n: 2 }]],
      "the one without a session to the product only",
    );
  }),

  define("bridge capabilities are the hosts' union plus bridge.hosts@1, limits the smallest of theirs; hosts/list has each host's own, and hosts/changed its changes", async ({ start }) => {
    const hub = await start({
      hosts: [
        { id: "h1", config: { import: undefined, max_input_bytes: 1_000, max_ext_bytes: 4_000 } },
        { id: "h2", config: { lifecycle: undefined, max_input_bytes: 2_000 } },
      ],
    });
    const c = await hub.connect("c1");
    equal(
      c.engine.initialized!.limits,
      { max_frame_payload: 16 * 1024 * 1024, max_input_bytes: 1_000, ping_interval_ms: 25_000, ping_timeout_ms: 60_000, max_ext_bytes: 4_000 },
      "limits: what the reachable hosts enforce, the smallest of each; the aggregator's own pings",
    );
    equal(Object.keys(c.engine.initialized!.capabilities ?? {}).sort(), ["bridge.hosts@1", "bridge.import@1", "bridge.lifecycle@1", "bridge.sessions@1"], "the union");
    const hosts = (await c.call("hosts/list", {})) as { hosts: { host: { id: string }; capabilities: Record<string, unknown>; mirror: boolean; protocol_version: string }[] };
    equal(
      hosts.hosts.map((h) => [h.host.id, Object.keys(h.capabilities).sort(), h.mirror, h.protocol_version]),
      [
        ["h1", ["bridge.lifecycle@1", "bridge.sessions@1"], false, "draft"],
        ["h2", ["bridge.import@1", "bridge.sessions@1"], false, "draft"],
      ],
      "each host",
    );
    await hub.down("h2");
    hub.up("h2");
    await hub.advance(5_000);
    equal(
      hub.notifications("c1", "hosts/changed").map((p) => [(p.host as { host: { id: string } }).host.id, (p.host as { status: string }).status]),
      [
        ["h2", "unreachable"],
        ["h2", "connected"],
      ],
      "hosts/changed",
    );
  }),

  define("an upstream updating its bridge capabilities refreshes hosts/list, union initialize capabilities, and pushes hosts/changed to clients", async ({ start }) => {
    const hub = await start({
      hosts: [
        { id: "h1", hosted: true, config: { lifecycle: { agents: [{ id: "echo", unavailable: { reasons: ["not_installed"] } }] } } },
        { id: "h2", config: { lifecycle: undefined } },
      ],
    });
    const c1 = await hub.connect("c1");
    const h1 = hub.worlds.get("h1")!;
    const before = ((await c1.call("hosts/list", {})) as { hosts: { host: { id: string }; capabilities?: Record<string, unknown> }[] }).hosts.find((h) => h.host.id === "h1");
    equal(
      ((before?.capabilities?.["bridge.lifecycle@1"] as { agents: { id: string; unavailable?: { reasons: string[] } }[] })?.agents ?? []).map((a) => [a.id, a.unavailable?.reasons]),
      [["echo", ["not_installed"]]],
      "before update: not_installed",
    );

    // Repeating the same capabilities pushes no spurious hosts/changed.
    await h1.bridge.updateCapabilities({ lifecycle: { agents: [{ id: "echo", unavailable: { reasons: ["not_installed"] } }] } });
    await hub.settle();
    equal(hub.notifications("c1", "hosts/changed"), [], "no-op update is quiet");

    // Agent is installed and signed in: bridge pushes hosts/changed -> aggregator updates hosts/list, union caps, and broadcasts to clients.
    await h1.bridge.updateCapabilities({ lifecycle: { agents: [{ id: "echo", version: "1.0.0" }] } });
    await hub.settle();
    const pushed = hub.notifications("c1", "hosts/changed") as {
      host: { host: { id: string }; status: string; hosted?: boolean; capabilities?: Record<string, unknown> };
    }[];
    equal(pushed.length, 1, "one hosts/changed pushed");
    equal([pushed[0]!.host.host.id, pushed[0]!.host.status, pushed[0]!.host.hosted], ["h1", "connected", true], "aggregator preserved host metadata");
    equal(
      ((pushed[0]!.host.capabilities?.["bridge.lifecycle@1"] as { agents: { id: string; version?: string; unavailable?: unknown }[] })?.agents ?? []).map((a) => [a.id, a.version, a.unavailable]),
      [["echo", "1.0.0", undefined]],
      "pushed updated agent list",
    );

    const after = ((await c1.call("hosts/list", {})) as { hosts: { host: { id: string }; capabilities?: Record<string, unknown> }[] }).hosts.find((h) => h.host.id === "h1");
    equal(after?.capabilities, pushed[0]!.host.capabilities, "hosts/list matches pushed capabilities");

    // A newly connecting client gets the refreshed union capabilities in initialize.
    const c2 = await hub.connect("c2");
    const initAgents = (c2.engine.initialized?.capabilities?.["bridge.lifecycle@1"] as { agents: { id: string; version?: string; unavailable?: unknown }[] })?.agents ?? [];
    equal(
      initAgents.map((a) => [a.id, a.version, a.unavailable]),
      [["echo", "1.0.0", undefined]],
      "new client initialize sees refreshed capabilities",
    );
  }),
];

/** Options of {@link hubCases}. */
export interface HubCaseOptions {
  /** Where the mirrors keep their copies (default a fresh `MemoryStore` per hub): run the cases on a product's store. */
  readonly store?: () => WorldStore;
}

/** The aggregator's cases, each with a hub of its own. */
export function hubCases(options: HubCaseOptions = {}): { readonly card: string; readonly title: string; run(): Promise<void> }[] {
  const env: HubEnv = { start: (hub) => Hub.start({ ...(options.store ? { store: options.store() } : {}), ...hub }) };
  return hostsCases.map((c) => ({ card: c.card, title: c.title, run: () => c.run(env) }));
}
