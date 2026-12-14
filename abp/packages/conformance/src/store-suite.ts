import type { Store, SummaryQuery } from "@agent-bridge/bridge";
import { type EventEnvelope, type Interaction, type Item, type RawRecord, rawRecordText, type SessionSummary, type Turn } from "@agent-bridge/protocol";
import type { TermEntry } from "@agent-bridge/raw";

import { canonical } from "./compare.js";

/** One check of the store suite. `run` rejects with a description of what is wrong. */
export interface StoreCase {
  readonly name: string;
  run(): Promise<void>;
}

function fail(message: string): never {
  throw new Error(message);
}

function same(actual: unknown, expected: unknown, what: string): void {
  const a = canonical(actual);
  const e = canonical(expected);
  if (a !== e) fail(`${what}: expected ${e}, got ${a}`);
}

async function rejects(promise: Promise<unknown>, what: string): Promise<void> {
  try {
    await promise;
  } catch {
    return;
  }
  fail(`${what} was accepted`);
}

const AT = "2026-01-02T03:04:05.678Z";
/** A raw record as the suite writes it: `line <seq>` on the transcript channel, with `extra` over it. */
const raw = (seq: number, extra: Partial<RawRecord> = {}): RawRecord => ({ seq, channel: "transcript", data: { text: `line ${seq}` }, ...extra });
const event = (session: string, epoch: number, seq: number): EventEnvelope => ({ session, epoch, seq, event: { type: "session_updated", patch: { title: `t${seq}` } } });
const output = (seq: number, bytes: number[]): TermEntry => ({ seq, at_ms: 1_000 + seq, kind: "output", bytes: Uint8Array.from(bytes) });
const turn = (id: string, pos: number): Turn => ({ id, pos, initiator: { kind: "user" }, status: "completed", started_at: AT });
const item = (id: string, turnId: string, pos: number, rev = 1, text = id): Item => ({
  id,
  turn: turnId,
  pos,
  rev,
  actor: { kind: "agent" },
  created_at: AT,
  final: true,
  fallback: text,
  body: { type: "agent_message", text },
  source: { decoder: "x/terminal", decoder_version: "1", channel: "transcript" },
});
const interaction = (id: string, turnId: string): Interaction => ({
  id,
  occurrence: `${id}#1`,
  rev: 1,
  turn: turnId,
  kind: "permission",
  title: "Allow?",
  prompt: "Allow?",
  options: [],
  state: "pending",
  answerable: [],
  created_at: AT,
  source: { decoder: "x/terminal", decoder_version: "1", channel: "hook" },
});
/** A session summary as the suite writes it: a live, idle session last active at `last`, with `extra` over it. */
const summary = (id: string, last = AT, extra: Partial<SessionSummary> = {}): SessionSummary => ({
  id,
  agent: { id: "x", support: "supported" },
  source: "terminal",
  state: { presence: "live", activity: "idle", since: AT, fresh: true },
  pending_interactions: 0,
  pending_inputs: 0,
  read_only: false,
  created_at: AT,
  updated_at: last,
  last_activity_at: last,
  ...extra,
});

/** The builders of the suite's records, for a store's own tests. */
export { raw as storeSuiteRaw, summary as storeSuiteSummary };

/** Options of {@link storeSuite}. */
export interface StoreSuiteOptions {
  /**
   * How many records, events and terminal entries the volume cases write to
   * one session (default 2000); sessions, turns and summaries scale with it.
   * Raise it to measure a store; the default keeps the suite quick.
   */
  readonly volume?: number;
}

/** Checks an append was refused, and that it left nothing behind. */
async function refused(append: Promise<unknown>, what: string, read: () => Promise<unknown>, expected: unknown): Promise<void> {
  await rejects(append, what);
  same(await read(), expected, `after ${what}`);
}

/**
 * Checks that a {@link Store} keeps the storage rules: verbatim, strictly
 * increasing `seq` per session and stream (events per epoch), append-only
 * raw records and terminal log, range reads, the projection overwritten by
 * id and paged by turn, the summary table, and heads; with many records, and
 * with writes to many sessions at once. `make` must return a fresh, empty
 * store each time:
 *
 * ```ts
 * for (const c of storeSuite(() => new MyStore())) test(c.name, c.run);
 * ```
 */
export function storeSuite(make: () => Store | Promise<Store>, options: StoreSuiteOptions = {}): StoreCase[] {
  const c = (name: string, body: (store: Store) => Promise<void>): StoreCase => ({ name, run: async () => body(await make()) });
  const volume = Math.max(10, options.volume ?? 2000);
  return [
    c("raw records are read back verbatim", async (store) => {
      const records = [
        raw(1, { observed_at: AT, label: "Stop", channel: "hook", data: { text: '{"a":"é","b":[1,2]}' }, term_seq: 4 }),
        raw(2, { channel: "rpc", data: { base64: "/w==" } }),
        raw(3, { channel: "_vendor.thing", data: { text: "  spaces and\ttabs  " }, file: { path: "/path/to/user/a.jsonl", offset: 12 } }),
      ];
      for (const r of records) await store.appendRaw("s1", r);
      same(await store.readRaw("s1"), records, "raw records");
    }),
    c("events are kept per epoch and read back verbatim, unknown types included", async (store) => {
      await store.beginEpoch("s1", 1, "x/terminal@1");
      const events: EventEnvelope[] = [event("s1", 1, 1), { session: "s1", epoch: 1, seq: 2, event: { type: "_vendor.future", nested: { x: [1, null] } } }];
      for (const e of events) await store.appendEvent("s1", e);
      same(await store.readEvents("s1", 1), events, "events");
      await store.beginEpoch("s1", 2, "x/terminal@2");
      await store.appendEvent("s1", event("s1", 2, 1));
      same(await store.readEvents("s1", 2), [event("s1", 2, 1)], "events of the new epoch");
      const head = await store.head("s1");
      same([head.epoch, head.event_seq, head.decoder], [2, 1, "x/terminal@2"], "head after a new epoch");
    }),
    c("terminal entries are read back verbatim, bytes included", async (store) => {
      const entries: TermEntry[] = [output(1, [0x1b, 0x5b, 0x30, 0x6d, 0xff, 0x00]), { seq: 2, at_ms: 1_002, kind: "resize", cols: 120, rows: 40 }];
      for (const e of entries) await store.appendTerm("s1", e);
      same(await store.readTerm("s1"), entries, "terminal entries");
    }),
    c("seq must strictly increase per session and stream", async (store) => {
      await store.appendRaw("s1", raw(5));
      await rejects(store.appendRaw("s1", raw(5)), "a repeated raw seq");
      await rejects(store.appendRaw("s1", raw(4)), "a lower raw seq");
      await store.appendRaw("s1", raw(7));
      await store.appendRaw("s2", raw(1));
      await store.beginEpoch("s1", 1, "x@1");
      await store.appendEvent("s1", event("s1", 1, 1));
      await rejects(store.appendEvent("s1", event("s1", 1, 1)), "a repeated event seq");
      await store.appendTerm("s1", output(1, [1]));
      await rejects(store.appendTerm("s1", output(1, [2])), "a repeated terminal seq");
    }),
    c("ranges are inclusive and open ends unbounded", async (store) => {
      for (let seq = 1; seq <= 5; seq++) await store.appendRaw("s1", raw(seq));
      same(
        (await store.readRaw("s1", { from: 2, to: 4 })).map((r) => r.seq),
        [2, 3, 4],
        "from 2 to 4",
      );
      same(
        (await store.readRaw("s1", { from: 4 })).map((r) => r.seq),
        [4, 5],
        "from 4",
      );
      same(
        (await store.readRaw("s1", { to: 1 })).map((r) => r.seq),
        [1],
        "to 1",
      );
      same(await store.readRaw("unknown"), [], "an unknown session");
    }),
    c("the head says where every stream ends, with the file cursors", async (store) => {
      same(await store.head("s1"), { raw_seq: 0, epoch: 0, event_seq: 0, term_seq: 0, cursors: {} }, "an empty session");
      await store.appendRaw("s1", raw(3));
      await store.appendTerm("s1", output(2, [1]));
      await store.writeCursor("s1", "/path/to/user/a.jsonl", { offset: 10 });
      await store.writeCursor("s1", "/path/to/user/a.jsonl", { offset: 42, ident: "abc", file_id: "7" });
      const head = await store.head("s1");
      same([head.raw_seq, head.term_seq, head.cursors], [3, 2, { "/path/to/user/a.jsonl": { offset: 42, ident: "abc", file_id: "7" } }], "head");
    }),
    c("the projection keeps the latest version by id and pages by turn", async (store) => {
      await store.beginEpoch("s1", 1, "x@1");
      await store.putTurn("s1", 1, turn("t1", 1));
      await store.putTurn("s1", 1, turn("t2", 5));
      await store.putTurn("s1", 1, turn("t3", 9));
      await store.putItem("s1", 1, item("a", "t1", 2));
      await store.putItem("s1", 1, item("b", "t2", 6));
      await store.putItem("s1", 1, item("c", "t3", 10));
      // A late update of an early item overwrites it in place.
      await store.putItem("s1", 1, item("a", "t1", 2, 2, "a, finished"));
      await store.putInteraction("s1", 1, interaction("p1", "t2"));
      const last = await store.readTurns("s1", 1, { limit: 2 });
      same(
        last.turns.map((t) => t.id),
        ["t2", "t3"],
        "the latest two turns, oldest first",
      );
      same(
        last.items.map((i) => i.id),
        ["b", "c"],
        "their items",
      );
      same(
        last.interactions.map((i) => i.id),
        ["p1"],
        "their interactions",
      );
      same(last.has_more_before, true, "older turns exist");
      const before = await store.readTurns("s1", 1, { before_pos: 5, limit: 10 });
      same(
        before.turns.map((t) => t.id),
        ["t1"],
        "turns before pos 5",
      );
      same(
        before.items.map((i) => [i.id, i.rev]),
        [["a", 2]],
        "the latest version",
      );
      same(before.has_more_before, false, "nothing older");
    }),
    c("the summary table overwrites by id and pages newest first", async (store) => {
      await store.putSummary(summary("a", "2026-01-01T00:00:01.000Z"));
      await store.putSummary(summary("b", "2026-01-01T00:00:03.000Z"));
      await store.putSummary(summary("c", "2026-01-01T00:00:02.000Z", { archived_at: AT }));
      await store.putSummary(summary("a", "2026-01-01T00:00:04.000Z"));
      const first = await store.listSummaries({ limit: 2 });
      same(
        first.summaries.map((s) => s.id),
        ["a", "b"],
        "newest first",
      );
      const rest = await store.listSummaries({ limit: 2, ...(first.next === undefined ? {} : { before: first.next }) });
      same(
        rest.summaries.map((s) => s.id),
        ["c"],
        "the next page",
      );
      same(
        (await store.listSummaries({ limit: 10, archived: false })).summaries.map((s) => s.id),
        ["a", "b"],
        "not archived",
      );
      same(
        (await store.listSummaries({ limit: 10, archived: true })).summaries.map((s) => s.id),
        ["c"],
        "archived",
      );
    }),
    c("what the store gives back is its own copy: changing it, or what was appended, changes nothing stored", async (store) => {
      const record = raw(1, { data: { text: "kept" } });
      await store.appendRaw("s1", record);
      (record.data as { text: string }).text = "changed after the append";
      const [read] = await store.readRaw("s1");
      (read!.data as { text: string }).text = "changed after the read";
      same(await store.readRaw("s1"), [raw(1, { data: { text: "kept" } })], "raw records");
      const entry = output(1, [1, 2, 3]);
      await store.appendTerm("s1", entry);
      (entry as { bytes: Uint8Array }).bytes[0] = 9;
      same(await store.readTerm("s1"), [output(1, [1, 2, 3])], "terminal bytes");
      await store.putSummary(summary("a", AT, { title: "kept" }));
      (await store.listSummaries({ limit: 1 })).summaries[0]!.title = "changed";
      same((await store.listSummaries({ limit: 1 })).summaries[0]!.title, "kept", "summaries");
    }),
    c("an epoch's events follow the epochs: an older epoch is refused, an epoch with events does not begin again", async (store) => {
      await store.beginEpoch("s1", 1, "x@1");
      await store.appendEvent("s1", event("s1", 1, 1));
      await store.beginEpoch("s1", 2, "x@2");
      await refused(store.appendEvent("s1", event("s1", 1, 2)), "an event of an older epoch", () => store.readEvents("s1", 1), [event("s1", 1, 1)]);
      await store.appendEvent("s1", event("s1", 2, 1));
      await refused(store.beginEpoch("s1", 2, "x@3"), "beginning an epoch that has events", () => store.readEvents("s1", 2), [event("s1", 2, 1)]);
      const head = await store.head("s1");
      same([head.epoch, head.event_seq, head.decoder], [2, 1, "x@2"], "the head");
      same(await store.readEvents("s1", 3), [], "an epoch that did not begin");
    }),
    c("a session nothing was stored for reads as empty", async (store) => {
      await store.appendRaw("other", raw(1));
      same(await store.head("s1"), { raw_seq: 0, epoch: 0, event_seq: 0, term_seq: 0, cursors: {} }, "head");
      same([await store.readRaw("s1"), await store.readEvents("s1", 1), await store.readTerm("s1")], [[], [], []], "streams");
      same(await store.readTurns("s1", 1, { limit: 5 }), { turns: [], items: [], interactions: [], has_more_before: false }, "projection");
    }),
    c("cursors are kept per session and path, the last one winning", async (store) => {
      const path = "/path/to/user/a.jsonl";
      await store.writeCursor("s1", path, { offset: 1 });
      await store.writeCursor("s2", path, { offset: 2 });
      await store.writeCursor("s1", "/path/to/user/b.jsonl", { offset: 3 });
      await store.writeCursor("s1", path, { offset: 4, ident: "i" });
      same((await store.head("s1")).cursors, { [path]: { offset: 4, ident: "i" }, "/path/to/user/b.jsonl": { offset: 3 } }, "s1");
      same((await store.head("s2")).cursors, { [path]: { offset: 2 } }, "s2");
    }),
    c("a projection page holds only its turns' items (by position) and interactions; epochs are apart", async (store) => {
      await store.beginEpoch("s1", 1, "x@1");
      await store.putTurn("s1", 1, turn("t1", 1));
      await store.putTurn("s1", 1, turn("t2", 4));
      await store.putItem("s1", 1, item("late", "t2", 7));
      await store.putItem("s1", 1, item("early", "t2", 5));
      await store.putItem("s1", 1, item("other", "t1", 2));
      await store.putInteraction("s1", 1, interaction("p2", "t2"));
      await store.putInteraction("s1", 1, interaction("p1", "t1"));
      // The same ids in another epoch are other rows.
      await store.putTurn("s1", 2, turn("t2", 4));
      await store.putItem("s1", 2, item("early", "t2", 5, 3, "epoch two"));
      const page = await store.readTurns("s1", 1, { limit: 1 });
      same(
        [page.turns.map((t) => t.id), page.items.map((i) => [i.id, i.rev]), page.interactions.map((i) => i.id), page.has_more_before],
        [
          ["t2"],
          [
            ["early", 1],
            ["late", 1],
          ],
          ["p2"],
          true,
        ],
        "epoch 1",
      );
      const two = await store.readTurns("s1", 2, { limit: 5 });
      same([two.turns.map((t) => t.id), two.items.map((i) => [i.id, i.rev]), two.interactions, two.has_more_before], [["t2"], [["early", 3]], [], false], "epoch 2");
    }),
    c("the summary table filters by host and workspace", async (store) => {
      await store.putSummary(summary("a", "2026-01-01T00:00:01.000Z", { host: { id: "h1" }, workspace: { id: "w1", name: "w1" } }));
      await store.putSummary(summary("b", "2026-01-01T00:00:02.000Z", { host: { id: "h2" }, workspace: { id: "w1", name: "w1" } }));
      await store.putSummary(summary("c", "2026-01-01T00:00:03.000Z", { host: { id: "h1" } }));
      const ids = async (query: Omit<SummaryQuery, "limit">) => (await store.listSummaries({ limit: 10, ...query })).summaries.map((s) => s.id);
      same(await ids({ host: "h1" }), ["c", "a"], "host h1");
      same(await ids({ workspace: "w1" }), ["b", "a"], "workspace w1");
      same(await ids({ host: "h1", workspace: "w1" }), ["a"], "both");
      // Moved to another host: no longer listed under the old one.
      await store.putSummary(summary("a", "2026-01-01T00:00:04.000Z", { host: { id: "h2" } }));
      same(await ids({ host: "h1" }), ["c"], "after the move");
    }),
    c(`volume: ${volume} raw records, events and terminal entries in one session read back by range`, async (store) => {
      await store.beginEpoch("s1", 1, "x@1");
      for (let seq = 1; seq <= volume; seq++) {
        await store.appendRaw("s1", raw(seq, { data: { text: `line ${seq} ${"x".repeat(seq % 97)}` } }));
        await store.appendEvent("s1", event("s1", 1, seq));
        await store.appendTerm("s1", output(seq, [seq & 0xff, (seq >> 8) & 0xff]));
      }
      const head = await store.head("s1");
      same([head.raw_seq, head.event_seq, head.term_seq], [volume, volume, volume], "the head");
      const mid = Math.floor(volume / 2);
      same(
        (await store.readRaw("s1", { from: mid, to: mid + 2 })).map((r) => [r.seq, rawRecordText(r)]),
        [mid, mid + 1, mid + 2].map((seq) => [seq, `line ${seq} ${"x".repeat(seq % 97)}`]),
        "raw in the middle",
      );
      same(
        (await store.readRaw("s1", { from: volume - 1 })).map((r) => r.seq),
        [volume - 1, volume],
        "the last two",
      );
      same(
        (await store.readEvents("s1", 1, { to: 3 })).map((e) => e.seq),
        [1, 2, 3],
        "the first events",
      );
      const all = await store.readEvents("s1", 1);
      same([all.length, all.every((e, i) => e.seq === i + 1)], [volume, true], "every event, in order");
      const term = await store.readTerm("s1", { from: mid, to: mid });
      same(term, [output(mid, [mid & 0xff, (mid >> 8) & 0xff])], "a terminal entry");
    }),
    c(`volume: ${Math.ceil(volume / 4)} turns page back to the first, each turn once`, async (store) => {
      const n = Math.ceil(volume / 4);
      await store.beginEpoch("s1", 1, "x@1");
      for (let i = 1; i <= n; i++) {
        await store.putTurn("s1", 1, turn(`t${i}`, i * 10));
        await store.putItem("s1", 1, item(`m${i}`, `t${i}`, i * 10 + 1));
      }
      const seen: string[] = [];
      let before: number | undefined;
      for (let pages = 0; pages <= n; pages++) {
        const page = await store.readTurns("s1", 1, { limit: 7, ...(before === undefined ? {} : { before_pos: before }) });
        same(
          page.items.map((i) => i.turn),
          page.turns.map((t) => t.id),
          "each turn's item",
        );
        seen.unshift(...page.turns.map((t) => t.id));
        if (!page.has_more_before) break;
        before = page.turns[0]!.pos;
      }
      same(
        seen,
        Array.from({ length: n }, (_, i) => `t${i + 1}`),
        "every turn once, in order",
      );
    }),
    c(`volume: ${Math.ceil(volume / 4)} summaries page through, each once, newest first`, async (store) => {
      const n = Math.ceil(volume / 4);
      // Pairs share a time: the id breaks the tie.
      const at = (i: number) => new Date(Date.UTC(2026, 0, 1) + Math.floor(i / 2) * 1000).toISOString();
      for (let i = 0; i < n; i++) await store.putSummary(summary(`s${String(i).padStart(6, "0")}`, at(i), i % 3 === 0 ? { archived_at: AT } : {}));
      const pageThrough = async (query: Omit<SummaryQuery, "limit" | "before">): Promise<string[]> => {
        const ids: string[] = [];
        let before: string | undefined;
        for (let pages = 0; pages <= n; pages++) {
          const page = await store.listSummaries({ ...query, limit: 9, ...(before === undefined ? {} : { before }) });
          ids.push(...page.summaries.map((s) => s.id));
          if (page.next === undefined) break;
          before = page.next;
        }
        return ids;
      };
      const expected = Array.from({ length: n }, (_, i) => `s${String(i).padStart(6, "0")}`).reverse();
      same(await pageThrough({}), expected, "all of them");
      same(
        await pageThrough({ archived: false }),
        expected.filter((id) => Number(id.slice(1)) % 3 !== 0),
        "those not archived",
      );
    }),
    c("writes handed over together (writeBatch, when the store has it) are kept in order, checked by the same rules, and stored all or none", async (store) => {
      if (!store.writeBatch) return;
      await store.writeBatch("s1", [
        { type: "begin_epoch", session: "s1", epoch: 1, decoder: "x@1" },
        { type: "store_raw", session: "s1", record: raw(1) },
        { type: "store_event", session: "s1", envelope: event("s1", 1, 1) },
        { type: "store_term", session: "s1", entry: output(1, [7]) },
        { type: "store_turn", session: "s1", epoch: 1, turn: turn("t1", 1) },
        { type: "store_item", session: "s1", epoch: 1, item: item("a", "t1", 2) },
        { type: "store_interaction", session: "s1", epoch: 1, interaction: interaction("p1", "t1") },
        { type: "store_cursor", session: "s1", path: "/path/to/user/a.jsonl", cursor: { offset: 9 } },
        { type: "store_raw", session: "s1", record: raw(2) },
      ]);
      const head = await store.head("s1");
      same([head.raw_seq, head.epoch, head.event_seq, head.term_seq, head.decoder, head.cursors], [2, 1, 1, 1, "x@1", { "/path/to/user/a.jsonl": { offset: 9 } }], "the head");
      const page = await store.readTurns("s1", 1, { limit: 5 });
      same([page.turns.map((t) => t.id), page.items.map((i) => i.id), page.interactions.map((i) => i.id)], [["t1"], ["a"], ["p1"]], "the projection");
      // One write breaks a rule: none of the batch is stored.
      await rejects(
        store.writeBatch("s1", [
          { type: "store_raw", session: "s1", record: raw(3) },
          { type: "store_event", session: "s1", envelope: event("s1", 1, 2) },
          { type: "store_raw", session: "s1", record: raw(3) },
        ]),
        "a batch with a repeated seq",
      );
      same([(await store.head("s1")).raw_seq, (await store.head("s1")).event_seq, (await store.readRaw("s1")).length], [2, 1, 2], "nothing of it stored");
      await store.writeBatch("s1", [{ type: "store_raw", session: "s1", record: raw(3) }]);
      same(
        (await store.readRaw("s1", { from: 3 })).map((r) => r.seq),
        [3],
        "the next batch goes on",
      );
    }),
    c("writes to many sessions at once keep every session's order; of two appends with the same seq one is refused", async (store) => {
      const sessions = Array.from({ length: 20 }, (_, i) => `c${i}`);
      const n = Math.max(10, Math.ceil(volume / 20));
      await Promise.all(sessions.map((s) => store.beginEpoch(s, 1, "x@1")));
      const writes: Promise<void>[] = [];
      for (let seq = 1; seq <= n; seq++) {
        for (const s of sessions) {
          writes.push(store.appendRaw(s, raw(seq, { data: { text: `${s} ${seq}` } })), store.appendEvent(s, event(s, 1, seq)), store.appendTerm(s, output(seq, [seq & 0xff])));
          writes.push(store.putTurn(s, 1, turn(`t${seq}`, seq)), store.writeCursor(s, "/path/to/user/a.jsonl", { offset: seq }));
        }
      }
      await Promise.all(writes);
      for (const s of sessions) {
        const records = await store.readRaw(s);
        same([records.length, records.every((r, i) => r.seq === i + 1 && rawRecordText(r) === `${s} ${i + 1}`)], [n, true], `the raw records of ${s}`);
        const head = await store.head(s);
        same([head.raw_seq, head.event_seq, head.term_seq, head.cursors["/path/to/user/a.jsonl"]?.offset], [n, n, n, n], `the head of ${s}`);
        same(
          (await store.readTurns(s, 1, { limit: 1 })).turns.map((t) => t.id),
          [`t${n}`],
          `the last turn of ${s}`,
        );
      }
      const results = await Promise.allSettled([store.appendRaw("c0", raw(n + 1, { data: { text: "first" } })), store.appendRaw("c0", raw(n + 1, { data: { text: "second" } }))]);
      same(
        results.map((r) => r.status),
        ["fulfilled", "rejected"],
        "the same seq twice at once",
      );
      same((await store.readRaw("c0", { from: n + 1 })).map(rawRecordText), ["first"], "the first one stands");
    }),
  ];
}
