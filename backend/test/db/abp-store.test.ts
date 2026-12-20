// The ABP hosted store on Postgres against the store suite of `@agent-bridge/conformance`
// (docs/architecture/tables.md §2), plus what is Cove's own: the schema row created at initialization,
// forgetting a session, and a database that cannot be reached.

import { expect, onTestFinished, test } from "bun:test";
import { isStoreUnavailable, type StoreWrite } from "@agent-bridge/bridge";
import { storeSuiteRaw as raw, storeSuite, storeSuiteSummary as summary } from "@agent-bridge/conformance";
import type { Interaction, Item, Turn } from "@agent-bridge/protocol";

import { BATCH_WRITES } from "../../src/hub/db/abp-store/batch.js";
import { ABP_STORE_SCHEMA, PostgresAbpStore } from "../../src/hub/db/abp-store/store.js";
import { openDatabase } from "../../src/platform/db.js";
import { createSchemaTemplate, useDatabaseTemplate, usesPostgres } from "./database.js";
import { upgradeFixture } from "./upgrade.js";

const openStoreDatabase = useDatabaseTemplate(createSchemaTemplate);
const openUpgraded = useDatabaseTemplate(() => createSchemaTemplate(upgradeFixture));

async function suiteStore(open: typeof openStoreDatabase): Promise<PostgresAbpStore> {
  const opening = open();
  onTestFinished(() =>
    opening.then(
      (fixture) => fixture.close(),
      () => undefined,
    ),
  );
  return new PostgresAbpStore((await opening).db);
}

// On PostgreSQL every append is its own transaction, so the range case commits three times per
// sequence number. At 600 records per stream it stays well under 5 s on PostgreSQL and still
// checks two nonzero bytes at the midpoint. On PGlite, 60 gives 15 turns and 10 unarchived
// summaries, enough to cross the 7- and 9-row page boundaries.
const volume = usesPostgres() ? 600 : 60;
for (const [phase, open] of [
  ["baseline", openStoreDatabase],
  ["upgraded", openUpgraded],
] as const) {
  for (const store of storeSuite(() => suiteStore(open), { volume })) test(`store suite (${phase}): ${store.name}`, store.run);
}

const session = "replay";
const started = "2026-01-02T03:04:05.678Z";
const eventWrite = (seq: number, epoch = 1): StoreWrite => ({
  type: "store_event",
  session,
  envelope: { session, epoch, seq, event: { type: "session_updated", patch: { title: String(seq) } } },
});
const turnRow = (id: string, pos: number): Turn => ({ id, pos, initiator: { kind: "user" }, status: "completed", started_at: started });
const itemRow = (id: string, turn: string, pos: number): Item => ({
  id,
  turn,
  pos,
  rev: 1,
  actor: { kind: "agent" },
  created_at: started,
  final: true,
  fallback: id,
  body: { type: "agent_message", text: id },
  source: { decoder: "x", decoder_version: "1", channel: "transcript" },
});

test("a rewind replay batches interleaved events, turns and items in one transaction", async () => {
  await using fixture = await openStoreDatabase();
  const { db } = fixture;
  let transactions = 0;
  let statements = 0;
  const store = new PostgresAbpStore({
    query: db.query.bind(db),
    script: db.script.bind(db),
    connection: db.connection.bind(db),
    close: db.close.bind(db),
    transaction: (run) => {
      transactions++;
      return db.transaction((tx) =>
        run({
          query: (text, params) => {
            // Stop a row-by-row regression before it runs thousands of statements.
            if (++statements > 40) throw new Error("too many statements for a single replay");
            return tx.query(text, params);
          },
          script: tx.script.bind(tx),
        }),
      );
    },
  });
  const writes: StoreWrite[] = [{ type: "begin_epoch", session, epoch: 1, decoder: "x" }];
  let seq = 0;
  for (let i = 1; i <= 133; i++) {
    const turn = turnRow(`t${i}`, i);
    writes.push(eventWrite(++seq), { type: "store_turn", session, epoch: 1, turn });
    for (let j = 1; j <= (i <= 34 ? 22 : 21); j++) {
      writes.push(eventWrite(++seq), { type: "store_item", session, epoch: 1, item: itemRow(`i${seq}`, turn.id, seq) });
    }
  }
  writes.push(eventWrite(++seq), eventWrite(++seq));
  await store.writeBatch(session, writes);
  expect(transactions).toBe(1);
  expect(statements).toBeGreaterThan(0);
  expect((await store.head(session)).event_seq).toBe(2962);
  const page = await store.readTurns(session, 1, { limit: 150 });
  expect(page.turns).toHaveLength(133);
  expect(page.items).toHaveLength(2827);
  expect(page.items.at(-1)?.id).toBe("i2960");
});

test("a batch keeps first appearance and last updates, stream gaps, bytes and epoch boundaries", async () => {
  await using fixture = await openStoreDatabase();
  const store = new PostgresAbpStore(fixture.db);
  const bytes = Uint8Array.of(0, 255, 27);
  const question: Interaction = {
    id: "p",
    occurrence: "p#1",
    rev: 1,
    turn: "a",
    kind: "permission",
    title: "Allow?",
    prompt: "Allow?",
    options: [],
    state: "pending",
    answerable: [],
    created_at: started,
    source: { decoder: "x", decoder_version: "1", channel: "hook" },
  };
  await store.writeBatch(session, [
    { type: "store_turn", session, epoch: 1, turn: turnRow("discarded", 1) },
    { type: "begin_epoch", session, epoch: 1, decoder: "x" },
    { type: "store_raw", session, record: raw(2) },
    { type: "store_term", session, entry: { kind: "output", seq: 1, at_ms: 1, bytes } },
    { type: "store_cursor", session, path: "/log", cursor: { offset: 2 } },
    { type: "store_turn", session, epoch: 1, turn: turnRow("a", 2) },
    { type: "store_turn", session, epoch: 1, turn: turnRow("b", 1) },
    { type: "store_interaction", session, epoch: 1, interaction: question },
    { type: "store_interaction", session, epoch: 1, interaction: { ...question, id: "q" } },
    eventWrite(2),
    { type: "store_turn", session, epoch: 1, turn: turnRow("a", 1) },
    { type: "store_interaction", session, epoch: 1, interaction: { ...question, turn: "b", rev: 2 } },
    { type: "store_raw", session, record: raw(4) },
    { type: "store_term", session, entry: { kind: "resize", seq: 3, at_ms: 2, cols: 80, rows: 24 } },
    { type: "store_cursor", session, path: "/log", cursor: { offset: 4 } },
    eventWrite(4),
    eventWrite(1, 2),
    { type: "store_item", session, epoch: 1, item: itemRow("i", "b", 3) },
    { type: "store_item", session, epoch: 2, item: itemRow("i", "c", 1) },
    { type: "store_item", session, epoch: 1, item: itemRow("i", "a", 1) },
    { type: "store_turn", session, epoch: 2, turn: turnRow("c", 1) },
  ]);
  const page = await store.readTurns(session, 1, { limit: 5 });
  expect(page.turns).toEqual([turnRow("a", 1), turnRow("b", 1)]);
  expect(page.items).toEqual([itemRow("i", "a", 1)]);
  expect(page.interactions).toEqual([
    { ...question, turn: "b", rev: 2 },
    { ...question, id: "q" },
  ]);
  expect((await store.readTurns(session, 2, { limit: 5 })).items).toEqual([itemRow("i", "c", 1)]);
  expect((await store.readEvents(session, 1)).map((e) => e.seq)).toEqual([2, 4]);
  expect(await store.readRaw(session)).toEqual([raw(2), raw(4)]);
  expect(await store.readTerm(session)).toEqual([
    { kind: "output", seq: 1, at_ms: 1, bytes },
    { kind: "resize", seq: 3, at_ms: 2, cols: 80, rows: 24 },
  ]);
  expect(await store.head(session)).toMatchObject({ epoch: 2, event_seq: 1, cursors: { "/log": { offset: 4 } } });
});

test("failure after a batch boundary rolls back the new epoch, pruning and all streams", async () => {
  await using fixture = await openStoreDatabase();
  const store = new PostgresAbpStore(fixture.db);
  await store.writeBatch(session, [eventWrite(1), eventWrite(3)]);
  const rejection = (writes: StoreWrite[]) =>
    store.writeBatch(session, writes).then(
      () => undefined,
      (error: Error) => error.message,
    );
  const begin: StoreWrite = { type: "begin_epoch", session, epoch: 3, decoder: "x" };
  expect(await rejection([eventWrite(2), eventWrite(4)])).toContain("does not follow 3");
  expect(await rejection([begin, eventWrite(2, 3), eventWrite(1, 3)])).toContain("does not follow 2");
  expect(await rejection([begin, eventWrite(1, 3), begin])).toContain("already has events");
  expect(await rejection([eventWrite(4), eventWrite(1, 2), eventWrite(5)])).toContain("older");
  const many = Array.from({ length: BATCH_WRITES }, (_, i) => eventWrite(i + 4));
  const lastSeq = 3 + BATCH_WRITES;
  expect(await rejection([...many, eventWrite(lastSeq)])).toContain(`does not follow ${lastSeq}`);
  expect(await rejection([eventWrite(4), { type: "store_raw", session: "other", record: raw(1) }])).toContain("session other");
  expect((await store.readEvents(session, 1)).map((e) => e.seq)).toEqual([1, 3]);
  expect(await store.head(session)).toMatchObject({ epoch: 1, event_seq: 3 });
});

test("the ABP store schema version is written when the tables are created", async () => {
  await using harness = await openStoreDatabase();
  const rows = await harness.db.query<{ readonly value: string }>("select value from abp_meta where key = 'schema_version'");
  expect(rows.rows[0]?.value).toBe(String(ABP_STORE_SCHEMA));
});

test("forgetting a session leaves none of its stream, projections, cursors or summary, and other sessions are untouched", async () => {
  await using harness = await openStoreDatabase();
  const store = new PostgresAbpStore(harness.db);
  for (const session of ["s1", "s2"]) {
    await store.beginEpoch(session, 1, "x@1");
    await store.appendRaw(session, raw(1));
    await store.appendTerm(session, { seq: 1, at_ms: 5, kind: "output", bytes: Uint8Array.from([0, 1, 255]) });
    await store.appendEvent(session, { session, epoch: 1, seq: 1, event: { type: "session_updated", patch: {} } });
    await store.writeCursor(session, "/path/to/user/a.jsonl", { offset: 7 });
    await store.putTurn(session, 1, { id: "t1", pos: 1, initiator: { kind: "user" }, status: "completed", started_at: "2026-01-02T03:04:05.678Z" });
    await store.putSummary(summary(session));
  }
  expect(await store.sessionIds()).toEqual(["s1", "s2"]);

  await store.deleteSession("s1");
  expect(await store.sessionIds()).toEqual(["s2"]);
  expect(await store.head("s1")).toEqual({ raw_seq: 0, epoch: 0, event_seq: 0, term_seq: 0, cursors: {} });
  expect((await store.readRaw("s1")).length).toBe(0);
  expect((await store.readTerm("s1")).length).toBe(0);
  expect((await store.readTurns("s1", 1, { limit: 5 })).turns.length).toBe(0);
  expect((await store.listSummaries({ limit: 5 })).summaries.map((row) => row.id)).toEqual(["s2"]);
  expect((await store.head("s2")).raw_seq).toBe(1);
});

test("terminal log bytes come back unchanged, and the other fields follow the entry", async () => {
  await using harness = await openStoreDatabase();
  const store = new PostgresAbpStore(harness.db);
  const bytes = Uint8Array.from([0, 27, 91, 65, 255, 10]);
  await store.appendTerm("s1", { seq: 1, at_ms: 5, kind: "output", bytes });
  await store.appendTerm("s1", { seq: 2, at_ms: 9, kind: "resize", cols: 80, rows: 24 });
  const entries = await store.readTerm("s1");
  expect(entries).toEqual([
    { seq: 1, at_ms: 5, kind: "output", bytes },
    { seq: 2, at_ms: 9, kind: "resize", cols: 80, rows: 24 },
  ]);
  expect((await store.head("s1")).term_seq).toBe(2);
});

test("with the database unreachable, a read answers ABP's “temporarily unreadable” instead of treating it as bad data", async () => {
  const db = openDatabase({ path: "/nonexistent/cove-test/.s.PGSQL.5432", max: 1 });
  const store = new PostgresAbpStore(db);
  const failure = await store.readRaw("s1").then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(isStoreUnavailable(failure)).toBe(true);
  await db.close();
});
