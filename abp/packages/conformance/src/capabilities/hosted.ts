/**
 * `bridge.hosted_store@1`: an aggregator that keeps the store of its hosts.
 * Each case starts a {@link Hub} whose hosts keep only an outbox (a
 * `ShippedStore`) and ship to the aggregator, which keeps their data in the
 * hub's store.
 */
import { PENDING_META_CURSOR } from "@agent-bridge/aggregator";
import { applyStoreWrite, exportSession, type Store, type StoreWrite, UNDECODED_CURSOR } from "@agent-bridge/bridge";
import { type JsonObject, type SessionSnapshot, type SessionSummary, type TerminalInfo, utf8Decode, utf8Encode } from "@agent-bridge/protocol";

import type { HostedWorldStore } from "../hosted.js";
import { Hub, type HubOptions } from "../hub.js";
import { MemoryStore } from "../memory-store.js";
import type { WorldClient, WorldStore } from "../world.js";
import { check, equal, text, userTexts } from "./case.js";
import { echoScript } from "./echo-script.js";
import type { HubEnv } from "./hosts.js";

/** A case of an aggregator that hosts its hosts' stores. */
export interface HostedCase {
  readonly card: string;
  readonly title: string;
  run(env: HubEnv): Promise<void>;
}

const define = (title: string, run: (env: HubEnv) => Promise<void>): HostedCase => ({ card: "bridge.hosted_store@1", title, run });

/** A hub with one hosted host, `h1`. */
const hosted = (env: HubEnv, options: Partial<HubOptions> = {}, shipped: HubOptions["hosts"][number]["shipped"] = {}) => env.start({ hosts: [{ id: "h1", hosted: true, shipped }], ...options });

/** The shipped store of a hub's hosted host. */
const shippedOf = (hub: Hub, host = "h1") => (hub.world(host).store as HostedWorldStore).shipped;

/** The events of a session's current epoch in the aggregator's store, as `seq`s. */
async function storedSeqs(store: Store, session: string): Promise<number[]> {
  const head = await store.head(session);
  return (await store.readEvents(session, head.epoch)).map((e) => e.seq);
}

/** Every `seq` once, from 1 and up by one. */
const whole = (seqs: readonly number[]) => seqs.every((seq, i) => seq === i + 1);

/** The numbered events a client got for a session, as `seq`s. */
const got = (client: WorldClient, session: string) => client.events.filter((e) => e.session === session).map((e) => e.seq);

/** Creates a session on h1 through the client connection. */
async function createSession(client: WorldClient): Promise<string> {
  const { session } = (await client.call("session/create", { agent: "echo", host: "h1", idempotency_key: "create" })) as { session: { id: string } };
  return session.id;
}

/** A client's list. */
async function listed(client: WorldClient): Promise<SessionSummary[]> {
  return ((await client.call("sessions/list", { archived: "all" })) as { sessions: SessionSummary[] }).sessions;
}

/** Moves the clock until nothing is left to ship (the host reachable). */
async function shipped(hub: Hub, host = "h1"): Promise<void> {
  for (let i = 0; i < 20 && shippedOf(hub, host).unacknowledged > 0; i++) await hub.advance(5_000);
  equal(shippedOf(hub, host).unacknowledged, 0, "everything shipped and acknowledged");
}

/** Opens a session again after the product on its host restarted, its terminal still alive. */
async function reopen(hub: Hub, host: string, session: string, run: string): Promise<void> {
  const world = hub.world(host);
  await world.open({ ...world.specs.get(session)!, reattach: { run } });
  await hub.settle();
}

/** A store whose `writeBatch` stores all of a batch or none of it, and can fail the next one; it counts the writes of each batch. */
export class BatchStore extends MemoryStore {
  failNext = 0;
  readonly batches: number[] = [];

  async writeBatch(_session: string, writes: readonly StoreWrite[]): Promise<void> {
    if (this.failNext > 0) {
      this.failNext--;
      throw new Error("the database is busy");
    }
    this.batches.push(writes.length);
    for (const w of writes) await applyStoreWrite(this, w);
  }
}

export const hostedCases: readonly HostedCase[] = [
  define("a hosted host keeps no store: its raw records and terminal log land verbatim in the aggregator's store, with its events, projection, cursors and summary", async (env) => {
    const hub = await hosted(env);
    const s = await hub.start("h1");
    await hub.turn("h1", s, 1);
    await hub.world("h1").output(s, "hello\r\n");
    await shipped(hub);
    const store = hub.store;
    const raw = await store.readRaw(s);
    check(raw.some((r) => r.channel === "hook") && raw.some((r) => r.channel === "transcript"), `hooks and record lines are stored: ${JSON.stringify(raw.map((r) => r.channel))}`);
    equal(
      raw.map((r) => r.seq),
      raw.map((_, i) => i + 1),
      "every raw record once, in order",
    );
    const term = await store.readTerm(s);
    check(
      term.some((e) => e.kind === "output" && utf8Decode(e.bytes) === "hello\r\n"),
      "the terminal output is stored",
    );
    check(whole(await storedSeqs(store, s)), "events from the first, once each");
    const head = await store.head(s);
    check(
      Object.keys(head.cursors).some((path) => path.endsWith(".jsonl")),
      "the record file's cursor is stored",
    );
    const page = await store.readTurns(s, head.epoch, { limit: 5 });
    equal(page.turns.length, 1, "the turn is in the projection");
    const summaries = (await store.listSummaries({ host: "h1", limit: 10 })).summaries.map((x) => x.id);
    equal(summaries, [s], "the summary");
    const exported = await exportSession(store, s);
    check(exported.ok && exported.value["term.cast"]?.includes("hello"), "the session exports from the aggregator's store alone");
    const c = await hub.connect("c1");
    check(Object.hasOwn(c.engine.initialized!.capabilities ?? {}, "bridge.hosted_store@1"), "the aggregator declares bridge.hosted_store@1");
    const hosts = (await c.call("hosts/list", {})) as { hosts: { host: { id: string }; hosted?: boolean; mirror: boolean }[] };
    equal(
      hosts.hosts.map((h) => [h.host.id, h.hosted, h.mirror]),
      [["h1", true, false]],
      "hosts/list says the host's store is hosted",
    );
  }),

  define("the aggregator answers subscriptions, history and turns of a hosted session from its store, and pushes events as they land", async (env) => {
    const hub = await hosted(env);
    const s = await hub.start("h1");
    for (let n = 1; n <= 3; n++) await hub.turn("h1", s, n);
    await shipped(hub);
    const c = await hub.connect("c1");
    const snapshot = await c.subscribe(s, { tail_turns: 1 });
    equal(userTexts(snapshot), ["question 3"], "the snapshot, from the store");
    const history = (await c.call("session/history", { session: s, before: snapshot.before!, epoch: snapshot.cursor.epoch })) as { turns: { id: string }[] };
    equal(history.turns.length, 2, "older turns, from the store");
    const asked = hub.requests.filter((r) => r.method === "session/history" || r.method === "session/turn");
    equal(asked, [], "no read went to the host");
    // The host goes on: its events reach the subscriber as they are stored.
    await hub.turn("h1", s, 4);
    await shipped(hub);
    equal(userTexts(c.snapshot(s)), ["question 1", "question 2", "question 3", "question 4"], "pushed as it landed (after the history it paged in)");
    const seqs = got(c, s);
    check(seqs.length > 0 && seqs.every((seq, i) => i === 0 || seq === seqs[i - 1]! + 1), `consecutive: ${seqs.join(",")}`);
  }),

  define("a hosted session whose latest turns are larger than a frame still opens: the snapshot holds the newest that fit half a frame, and history the rest", async (env) => {
    const max = 64 * 1024;
    const hub = await hosted(env, { aggregator: { maxFramePayload: max } });
    const s = await hub.start("h1");
    const world = hub.world("h1");
    const texts = Array.from({ length: 10 }, (_, i) => `question ${i + 1}`);
    for (const question of texts) {
      await echoScript.deliver!(world, s, question);
      // Three bytes each in UTF-8: the limit counts bytes, not characters.
      for (let i = 0; i < 4; i++) await echoScript.reply!(world, s, `${i} ${"记".repeat(400)}`);
      await echoScript.endTurn!(world, s);
    }
    await hub.settle();
    await shipped(hub);
    const c = await hub.connect("c1");
    const snapshot = await c.subscribe(s);
    check(utf8Encode(JSON.stringify(snapshot)).length < max, "the snapshot fits a frame");
    check(snapshot.turns.length > 1 && snapshot.turns.length < 10, `the newest turns: ${snapshot.turns.length}`);
    for (let at = c.snapshot(s); at.has_more_before; at = c.snapshot(s)) await c.call("session/history", { session: s, before: at.before!, epoch: at.cursor.epoch });
    equal(userTexts(c.snapshot(s)), texts, "every turn after paging back");
    equal(c.snapshot(s).items.filter((i) => i.body.type === "agent_message").length, 40, "every answer once");
  }),

  define("a subscription made before the first shipment receives the session's events from the start of epoch one", async (env) => {
    const hub = await hosted(env);
    const client = await hub.connect("reader");
    await hub.disconnectStore("h1");
    const session = await createSession(client);
    const early = await client.subscribe(session);
    equal(early.cursor, { epoch: 1, seq: 0 }, "subscribed before the first event");

    await hub.aggregator.retryUpstream("h1");
    await hub.settle();
    const seqs = await storedSeqs(hub.store, session);
    check(seqs.length > 0 && whole(seqs), "the first shipment was stored");
    equal(got(client, session), seqs, "each committed event reached the original subscription");
    equal(hub.notifications(client.conn, "session/reset"), [], "starting the timeline kept the subscription");
  }),

  define("an offline metadata change is stored after the first shipment fails", async (env) => {
    const store = new BatchStore();
    const hub = await hosted(env, { store });
    const client = await hub.connect("reader");
    await hub.disconnectStore("h1");
    const session = await createSession(client);
    await client.subscribe(session);

    store.failNext = 1;
    await hub.aggregator.retryUpstream("h1");
    await hub.settle();
    check(hub.errors().includes("hosted_store_failed"), "the first shipment failed");
    equal((await store.head(session)).epoch, 0, "no epoch was stored");
    await hub.down("h1");

    const title = "Renamed before the first event";
    const request = client.send({ method: "session/set_meta", params: { session, title } });
    await hub.settle();
    await hub.advance(1_000);
    equal(client.answers.get(request), { ok: true, value: {} }, "the offline change was accepted");
    const pending = (await store.head(session)).cursors[PENDING_META_CURSOR];
    check(pending?.ident !== undefined, "the pending change was stored");
    equal(JSON.parse(pending.ident).title, title, "the pending change contains the offline title");
    equal((await client.subscribe(session)).session.title, title, "the offline snapshot shows the pending title");

    const next = await hub.restart();
    next.up("h1");
    await next.aggregator.retryUpstream("h1");
    await next.settle();
    const direct = await next.world("h1").connect("direct");
    equal((await direct.subscribe(session)).session.title, title, "the bridge received the stored edit on reconnect");
    equal((await store.listSummaries({ host: "h1", limit: 1 })).summaries[0]?.title, title, "the shipped summary includes the offline title");
    equal((await store.head(session)).cursors[PENDING_META_CURSOR]?.ident, undefined, "the reconciled edit was cleared");
  }),

  define("while a hosted host is away its sessions are listed and read from the store; what it does meanwhile is shipped once it is back, and subscribers' cursors go on", async (env) => {
    const hub = await hosted(env);
    const s = await hub.start("h1");
    await hub.turn("h1", s, 1);
    await shipped(hub);
    const before = await hub.connect("before");
    await before.subscribe(s);
    await hub.down("h1");
    const during = await hub.connect("during");
    equal((await listed(during)).find((x) => x.id === s)?.state.presence, "unknown", "listed, its presence unknown");
    const away = await during.subscribe(s);
    equal([userTexts(away), away.session.state.presence], [["question 1"], "unknown"], "a snapshot from the store");
    check((await during.fails("session/prompt", { session: s, input_id: "i1", parts: text("hi") })) === "host_unreachable", "a change needs the host");
    // The machine goes on without the aggregator: what it does waits in its outbox.
    await hub.turn("h1", s, 2);
    check(shippedOf(hub).unacknowledged > 0, "kept in the outbox");
    equal(userTexts(before.snapshot(s)), ["question 1"], "nothing arrives while it is away");
    hub.up("h1");
    await shipped(hub);
    equal(userTexts(before.snapshot(s)), ["question 1", "question 2"], "the subscriber gets what it missed, on its cursor");
    const seqs = got(before, s);
    check(
      seqs.every((seq, i) => i === 0 || seq === seqs[i - 1]! + 1),
      `no gap: ${seqs.join(",")}`,
    );
    check(
      during.of("resync").some((o) => o.session === s),
      "the client that subscribed while it was away starts over, to see the real state",
    );
    equal(userTexts(await during.subscribe(s)), ["question 1", "question 2"], "and gets it");
  }),

  define("a store link that drops in the middle of shipping: what was not acknowledged is shipped again, and stored once", async (env) => {
    const hub = await hosted(env, {}, { window: 1 });
    const s = await hub.start("h1");
    await shipped(hub);
    // Acknowledgements are lost: one record is stored, the next waits for its acknowledgement.
    hub.deafen("h1");
    await hub.turn("h1", s, 1);
    await hub.turn("h1", s, 2);
    check(shippedOf(hub).unacknowledged > 1, "records wait");
    await hub.down("h1");
    hub.deafen("h1", false);
    hub.up("h1");
    await shipped(hub);
    check(whole(await storedSeqs(hub.store, s)), "every event once, in order");
    const raw = (await hub.store.readRaw(s)).map((r) => r.seq);
    equal(
      raw,
      raw.map((_, i) => i + 1),
      "every raw record once",
    );
    equal(
      hub.errors().filter((e) => e === "hosted_store_failed"),
      [],
      "nothing was refused as stored twice",
    );
    const c = await hub.connect("c1");
    equal(userTexts(await c.subscribe(s)), ["question 1", "question 2"], "the whole session");
  }),

  define("records the aggregator has already are acknowledged again when they are shipped again, never stored twice", async (env) => {
    const hub = await hosted(env);
    const s = await hub.start("h1");
    await shipped(hub);
    hub.deafen("h1");
    await hub.turn("h1", s, 1);
    const waiting = shippedOf(hub).unacknowledged;
    check(waiting > 0, "stored by the aggregator, not acknowledged to the host");
    const stored = await storedSeqs(hub.store, s);
    // The link drops; the host ships everything not acknowledged again.
    await hub.down("h1");
    hub.deafen("h1", false);
    hub.up("h1");
    await shipped(hub);
    equal(await storedSeqs(hub.store, s), stored, "nothing more stored");
    check(hub.storeRequests.filter((r) => r.method === "store/ship").length >= waiting * 2, "the records were shipped twice");
    equal(
      hub.errors().filter((e) => e === "hosted_store_failed"),
      [],
      "and acknowledged, not refused",
    );
  }),

  define("a batch is stored all or nothing, also when the host split it into several records; a batch that fails is stored again after a wait", async (env) => {
    const store = new BatchStore();
    const hub = await hosted(env, { store }, { recordBytes: 256 });
    const s = await hub.start("h1");
    await shipped(hub);
    const parts = hub.storeRequests.filter((r) => r.method === "store/ship").length;
    check(parts > store.batches.length, `batches were split into records (${parts} records, ${store.batches.length} batches)`);
    check(
      store.batches.some((n) => n > 3),
      "the parts of a batch were stored together",
    );
    store.failNext = 1;
    const before = await storedSeqs(store, s);
    await hub.turn("h1", s, 1);
    await hub.settle();
    equal(await storedSeqs(store, s), before, "a failed batch stored nothing");
    check(hub.errors().includes("hosted_store_failed"), "the failure is reported");
    await shipped(hub);
    check(whole(await storedSeqs(store, s)) && (await storedSeqs(store, s)).length > before.length, "stored after the wait, once");
    const c = await hub.connect("c1");
    equal(userTexts(await c.subscribe(s)), ["question 1"], "the session");
  }),

  define("the aggregator restarts: a hosted host's sessions are listed and read from the store before the host is back, and shipping goes on where it stood", async (env) => {
    const hub = await hosted(env);
    const s = await hub.start("h1");
    await hub.turn("h1", s, 1);
    await shipped(hub);
    await hub.down("h1");
    await hub.turn("h1", s, 2);
    const next = await hub.restart();
    const c = await next.connect("c1");
    check(
      (await listed(c)).some((x) => x.id === s),
      "listed from the store",
    );
    equal(userTexts(await c.subscribe(s)), ["question 1"], "read from the store");
    next.up("h1");
    await shipped(next);
    const fresh = await next.connect("c2");
    equal(userTexts(await fresh.subscribe(s)), ["question 1", "question 2"], "what the host kept in its outbox arrived");
    check(whole(await storedSeqs(next.store, s)), "each event once");
  }),

  define("a hosted host restarts while the aggregator is away: it starts from its outbox, records without decoding, and all of it is shipped and decoded once the aggregator is back", async (env) => {
    const hub = await hosted(env);
    const s = await hub.start("h1");
    await hub.turn("h1", s, 1);
    const watcher = await hub.connect("watcher");
    const run = (await watcher.subscribe(s)).session.run!.id;
    await hub.down("h1");
    await hub.turn("h1", s, 2);
    // The machine's product restarts, the aggregator still away: the session comes back from the outbox alone.
    const world = await hub.restartHost("h1", false);
    await reopen(hub, "h1", s, run);
    check(world.diagnostics().includes("history_unavailable"), "it records without decoding");
    await hub.turn("h1", s, 3);
    const hooks = world.hookAnswers.slice(-2);
    check(hooks.length === 2 && hooks.every((h) => h.status === 200), "its hooks are answered at once");
    hub.up("h1");
    await shipped(hub);
    for (let i = 0; i < 6 && userTexts(watcher.snapshot(s)).length < 3; i++) await hub.advance(5_000);
    const c = await hub.connect("c1");
    const snapshot = await c.subscribe(s);
    equal(userTexts(snapshot), ["question 1", "question 2", "question 3"], "everything, decoded once");
    equal(snapshot.session.run?.id, run, "the same run");
    equal(userTexts(watcher.snapshot(s)), ["question 1", "question 2", "question 3"], "pushed to the subscriber as it landed");
    check(whole(await storedSeqs(hub.store, s)), "each event once");
    equal((await hub.store.head(s)).cursors[UNDECODED_CURSOR]?.offset, 0, "nothing is left undecoded");
  }),

  define("a session the host deletes leaves the list; what it shipped for it and was not stored is acknowledged and dropped, and the host's reads go on", async (env) => {
    const store = new BatchStore();
    const hub = await hosted(env, { store });
    const s = await hub.start("h1");
    const kept = await hub.start("h1");
    await shipped(hub);
    // A write of the session fails: its record waits to be stored again when the host deletes the session.
    store.failNext = 1;
    await hub.turn("h1", s, 1);
    await hub.world("h1").bridge.forgetSession(s);
    await hub.settle();
    await shipped(hub);
    check(hub.forgotten.includes(s), "the product is told to delete the session's data");
    const c = await hub.connect("c1");
    equal(
      (await listed(c)).map((x) => x.id),
      [kept],
      "it left the list",
    );
    await hub.disconnectStore("h1");
    const early = await createSession(c);
    await hub.world("h1").bridge.forgetSession(early);
    await hub.settle();
    await hub.down("h1");
    equal(await c.fails("session/set_meta", { session: early, title: "Gone" }), "unknown_session", "a session deleted before its first shipment stays unknown offline");
    hub.up("h1");
    await shipped(hub);
    equal(await storedSeqs(store, early), [], "late shipments cannot restore the deleted session");

    // The host's own list reads the aggregator's summary table: answered.
    const direct = await hub.world("h1").connect("direct");
    const own = (await direct.call("sessions/list", { archived: "all" })) as { sessions: SessionSummary[] };
    check(
      own.sessions.some((x) => x.id === kept),
      "the host's list is answered",
    );
  }),

  define("changes, terminal input and what is not stored go to the host: a hosted subscription's terminal is the host's, and its status comes from it", async (env) => {
    const hub = await hosted(env);
    const s = await hub.start("h1");
    await shipped(hub);
    const c = await hub.connect("c1", { "session.status@1": {} });
    const answer = await c.request("session/subscribe", { session: s, terminal: true });
    const channel = answer.ok ? (answer.value as { terminal?: TerminalInfo }).terminal?.channel : undefined;
    check(channel !== undefined, "the answer names the terminal's channel");
    await hub.world("h1").output(s, "from the host\r\n");
    check((c.terminal.get(channel!) ?? "").includes("from the host"), "terminal output reaches the client on its channel");
    c.type(channel!, "x");
    await hub.settle();
    check(hub.world("h1").typed(s).includes("x"), "terminal input reaches the host");
    await c.call("session/prompt", { session: s, input_id: "p1", parts: text("typed through the aggregator") });
    check(hub.world("h1").typed(s).includes("typed through the aggregator"), "a prompt reaches the host");
    await echoScript.activity!(hub.world("h1"), s, "thinking hard");
    // Status notifications are spaced out by the host.
    await hub.advance(1_000);
    const statuses = hub.notifications("c1", "session/status") as JsonObject[];
    check(
      statuses.some((x) => JSON.stringify(x).includes("thinking hard")),
      `the status comes from the host: ${JSON.stringify(statuses)}`,
    );
    const snapshot: SessionSnapshot | undefined = c.engine.session(s);
    check(snapshot !== undefined, "subscribed");
  }),

  define("item/content of a hosted session is answered from the store while the host is away, including bridge-truncated outputs", async (env) => {
    const hub = await env.start({ hosts: [{ id: "h1", hosted: true, config: { max_item_text: 100 } }] });
    const s = await hub.start("h1");
    const world = hub.world("h1");
    await echoScript.deliver!(world, s, "dump");
    await echoScript.toolCall!(world, s, "big", "cat");
    const original = Array.from({ length: 50 }, (_, i) => `line ${i} é`).join("\n");
    await echoScript.toolResult!(world, s, "big", original);
    await echoScript.reply!(world, s, "short reply");
    await echoScript.endTurn!(world, s);
    await hub.settle();
    await shipped(hub);

    // Host goes offline: item/content still reads both truncated and untruncated items from the hosted store.
    await hub.down("h1");
    const c = await hub.connect("c1");
    const snapshot = await c.subscribe(s);
    const big = snapshot.items.find((i) => i.id === "big")!;
    equal((big.body as { output?: { truncated?: string } }).output?.truncated, "bridge", "truncated by bridge");
    let collected = "";
    for (let offset = 0; ; ) {
      const part = (await c.call("item/content", { session: s, item: "big", field: "output", offset, length: 64 })) as {
        text: string;
        offset: number;
        total_bytes: number;
        eof: boolean;
      };
      collected += part.text;
      offset = part.offset + utf8Encode(part.text).length;
      if (part.eof) break;
    }
    equal(collected, original, "bridge-truncated output recovered byte for byte while host is offline");

    const replyItem = snapshot.items.find((i) => i.body.type === "agent_message")!;
    const replyContent = (await c.call("item/content", { session: s, item: replyItem.id, field: "text" })) as { text: string; eof: boolean };
    equal([replyContent.text, replyContent.eof], ["short reply", true], "untruncated item served from hosted store while host is offline");
    equal(await c.fails("item/content", { session: s, item: "no-such-item", field: "output" }), "unknown_item", "unknown item");
    equal(await c.fails("item/content", { session: s, item: "big", field: "no-such-field" }), "invalid_params", "unknown field");
    equal(
      hub.requests.filter((r) => r.method === "item/content"),
      [],
      "no item/content request went to the host",
    );

    // Without a contentDecoder: untruncated fields still serve offline; bridge-truncated fields need the host.
    const noDecoder = await env.start({
      hosts: [{ id: "h1", hosted: true, config: { max_item_text: 100 } }],
      aggregator: { contentDecoder: undefined },
    });
    const s2 = await noDecoder.start("h1");
    const w2 = noDecoder.world("h1");
    await echoScript.deliver!(w2, s2, "dump");
    await echoScript.toolCall!(w2, s2, "big2", "cat");
    await echoScript.toolResult!(w2, s2, "big2", original);
    await echoScript.reply!(w2, s2, "plain text");
    await echoScript.endTurn!(w2, s2);
    await noDecoder.settle();
    await shipped(noDecoder);
    await noDecoder.down("h1");
    const c2 = await noDecoder.connect("c2");
    const snap2 = await c2.subscribe(s2);
    const plain = snap2.items.find((i) => i.body.type === "agent_message")!;
    const plainContent = (await c2.call("item/content", { session: s2, item: plain.id, field: "text" })) as { text: string };
    equal(plainContent.text, "plain text", "untruncated content works offline even without contentDecoder");
    equal(await c2.fails("item/content", { session: s2, item: "big2", field: "output" }), "host_unreachable", "truncated content without contentDecoder needs host");
  }),

  define("session/set_meta of a hosted session works while the host is away, survives an aggregator restart, and reconciles to the bridge on reconnect", async (env) => {
    const hub = await hosted(env);
    const s = await hub.start("h1");
    await hub.turn("h1", s, 1);
    await shipped(hub);

    // Watch the list and subscribe before the host goes away.
    const watcher = await hub.connect("watcher");
    await watcher.call("sessions/watch", { watch: true });
    const beforeSnap = await watcher.subscribe(s);
    equal(beforeSnap.session.archived_at, undefined, "starts unarchived");

    await hub.down("h1");
    const c = await hub.connect("c1");
    // Offline rename, archive and ext update (including idempotency key deduplication & mismatch check).
    await c.call("session/set_meta", { session: s, title: "Renamed offline", ext: { _atrium: { pin: 1 } }, idempotency_key: "k-meta-1" });
    await c.call("session/set_meta", { session: s, title: "Renamed offline", ext: { _atrium: { pin: 1 } }, idempotency_key: "k-meta-1" });
    equal(await c.fails("session/set_meta", { session: s, title: "Different", idempotency_key: "k-meta-1" }), "idempotency_mismatch", "same idempotency key with different params is refused offline");
    await c.call("session/set_meta", { session: s, archived: true, ext: { _extra: { tag: "offline" } } });

    // Reflected immediately in sessions/list, sessions/changed and snapshots; existing subscriber was reset to see it.
    const awayRow = (await listed(c)).find((x) => x.id === s)!;
    equal(
      [awayRow.title, awayRow.title_source, awayRow.archived_at !== undefined, awayRow.ext],
      ["Renamed offline", "user", true, { _atrium: { pin: 1 }, _extra: { tag: "offline" } }],
      "list shows offline metadata",
    );
    check(
      hub.notifications("watcher", "sessions/changed").some((n) => JSON.stringify(n).includes("Renamed offline")),
      "list watchers receive sessions/changed",
    );
    check(
      watcher.of("resync").some((o) => o.session === s),
      "active subscriber is reset to see the offline metadata change",
    );
    const awaySnap = await c.subscribe(s);
    equal(
      [awaySnap.session.title, awaySnap.session.title_source, awaySnap.session.archived_at !== undefined, awaySnap.session.ext],
      ["Renamed offline", "user", true, { _atrium: { pin: 1 }, _extra: { tag: "offline" } }],
      "snapshot shows offline metadata",
    );
    check((await hub.store.head(s)).cursors[PENDING_META_CURSOR]?.ident !== undefined, "pending metadata persisted in hosted store");

    // Meanwhile the offline host runs another turn whose outbox carries the pre-disconnect summary.
    await hub.turn("h1", s, 2);

    // Aggregator restarts while the host is still away: offline metadata survives in both list and snapshot.
    const next = await hub.restart();
    const afterRestart = await next.connect("c2");
    const restartedRow = (await listed(afterRestart)).find((x) => x.id === s)!;
    equal([restartedRow.title, restartedRow.archived_at !== undefined], ["Renamed offline", true], "survives aggregator restart while host is still offline");
    const restartedSnap = await afterRestart.subscribe(s);
    equal(
      [restartedSnap.session.title, restartedSnap.session.title_source, restartedSnap.session.archived_at !== undefined, restartedSnap.session.ext],
      ["Renamed offline", "user", true, { _atrium: { pin: 1 }, _extra: { tag: "offline" } }],
      "snapshot overlays persisted offline metadata after restart",
    );

    // Host comes back: offline turns ship AND pending metadata is delivered to the bridge and cleared.
    next.up("h1");
    await shipped(next);
    await next.settle();
    await shipped(next);

    // Bridge itself now holds the reconciled title, archived_at and ext, and persisted a `meta` raw record.
    const direct = await next.world("h1").connect("direct");
    const bridgeSnap = await direct.subscribe(s);
    equal(
      [bridgeSnap.session.title, bridgeSnap.session.title_source, bridgeSnap.session.archived_at !== undefined, bridgeSnap.session.ext],
      ["Renamed offline", "user", true, { _atrium: { pin: 1 }, _extra: { tag: "offline" } }],
      "bridge received and applied offline metadata on reconnect",
    );
    equal(userTexts(bridgeSnap), ["question 1", "question 2"], "offline turn was preserved without sequence collisions");
    check(whole(await storedSeqs(next.store, s)), "hosted event stream has consecutive seqs with no collision");
    equal((await next.store.head(s)).cursors[PENDING_META_CURSOR]?.ident, undefined, "pending metadata cursor cleared after reconciliation");
    const raw = await next.store.readRaw(s);
    check(
      raw.some((r) => r.channel === "input" && r.label === "meta"),
      "bridge appended a meta raw record so re-decoding preserves it",
    );

    // Subsequent offline unarchive and title clear (`null`) — sent concurrently — also reconcile cleanly.
    await next.down("h1");
    const c3 = await next.connect("c3");
    await Promise.all([c3.call("session/set_meta", { session: s, title: null }), c3.call("session/set_meta", { session: s, archived: false, ext: { _extra: null } })]);
    const clearedRow = (await listed(c3)).find((x) => x.id === s)!;
    equal([clearedRow.title, clearedRow.archived_at, clearedRow.ext], [undefined, undefined, { _atrium: { pin: 1 } }], "offline unarchive, title clear and ext removal take effect immediately");
    next.up("h1");
    await next.advance(5_000);
    await shipped(next);
    await next.settle();
    const direct2 = await next.world("h1").connect("direct2");
    const reconciled = await direct2.subscribe(s);
    equal(
      [reconciled.session.title, reconciled.session.archived_at, reconciled.session.ext],
      [undefined, undefined, { _atrium: { pin: 1 } }],
      "unarchive, title clear and ext removal reconciled to bridge",
    );
    equal((await next.store.head(s)).cursors[PENDING_META_CURSOR]?.ident, undefined, "pending metadata cursor cleared again after second reconciliation");
  }),

  define("offline session/set_meta retries reconciliation after a hosted host restarts in recording mode", async (env) => {
    const hub = await hosted(env);
    const s = await hub.start("h1");
    await hub.turn("h1", s, 1);
    const watcher = await hub.connect("watcher");
    const run = (await watcher.subscribe(s)).session.run!.id;
    await shipped(hub);

    await hub.down("h1");
    const c = await hub.connect("c1");
    await c.call("session/set_meta", { session: s, title: "After host restart", archived: true });

    // Host restarts while aggregator is away and enters recording mode (refuses requests with retryable store_failed until hydrated).
    await hub.restartHost("h1", false);
    await reopen(hub, "h1", s, run);

    hub.up("h1");
    for (let i = 0; i < 10; i++) {
      await hub.advance(5_000);
      if ((await hub.store.head(s)).cursors[PENDING_META_CURSOR]?.ident === undefined) break;
    }
    await shipped(hub);
    equal((await hub.store.head(s)).cursors[PENDING_META_CURSOR]?.ident, undefined, "reconciled after recording mode finished");
    const direct = await hub.world("h1").connect("direct");
    const snap = await direct.subscribe(s);
    equal([snap.session.title, snap.session.archived_at !== undefined], ["After host restart", true], "bridge applied pending metadata once hydrated");
  }),
];

/** Options of {@link hostedStoreCases}. */
export interface HostedCaseOptions {
  /** The store the aggregator keeps its hosts' data in (default a fresh `MemoryStore` per hub): run the cases on a product's store. */
  readonly store?: () => WorldStore;
}

/** The cases of an aggregator that hosts its hosts' stores, each with a hub of its own. */
export function hostedStoreCases(options: HostedCaseOptions = {}): { readonly card: string; readonly title: string; run(): Promise<void> }[] {
  const env: HubEnv = { start: (hub) => Hub.start({ ...(options.store ? { store: options.store() } : {}), ...hub }) };
  return hostedCases.map((c) => ({ card: c.card, title: c.title, run: () => c.run(env) }));
}
