// The ABP hosted store on Postgres against the store suite of `@agent-bridge/conformance`
// (docs/architecture/tables.md §2), plus what is Cove's own: the schema row created at initialization,
// forgetting a session, and a database that cannot be reached.

import { expect, onTestFinished, test } from "bun:test";
import { isStoreUnavailable } from "@agent-bridge/bridge";
import { storeSuiteRaw as raw, storeSuite, storeSuiteSummary as summary } from "@agent-bridge/conformance";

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
