/**
 * What is particular to SQLite: the schema and its migrations, a database
 * on disk opened again (by another connection, after a crash), real write
 * failures (a full database), damaged rows, and the bridge restarting on a
 * database file.
 */
import { Database } from "bun:sqlite";
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { capabilityCases, echoScript, storeSuiteRaw as raw, storeSuiteSummary as summary, type WorldStores } from "@agent-bridge/conformance";

import { SCHEMA_VERSION, SqliteStore, schemaVersion } from "../src/store/index.js";

const dir = mkdtempSync(join(tmpdir(), "abp-dev-sqlite-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let files = 0;
const newFile = () => join(dir, `db-${++files}.sqlite`);
const AT = "2026-01-02T03:04:05.678Z";

describe("schema", () => {
  test("a new database gets every table, named abp_…, and the schema version; opening it again changes nothing", () => {
    const db = new Database(":memory:");
    db.exec("CREATE TABLE product_things (id INTEGER PRIMARY KEY, name TEXT)");
    db.exec("INSERT INTO product_things (name) VALUES ('kept')");
    new SqliteStore(db);
    expect(schemaVersion(db)).toBe(SCHEMA_VERSION);
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as { name: string }[]).map((t) => t.name);
    expect(tables.filter((t) => !t.startsWith("abp_"))).toEqual(["product_things"]);
    expect(tables.length).toBeGreaterThan(10);
    new SqliteStore(db);
    expect(schemaVersion(db)).toBe(SCHEMA_VERSION);
    expect(db.prepare("SELECT name FROM product_things").all()).toEqual([{ name: "kept" }]);
  });

  test("a database written by a newer store is refused, not written to", () => {
    const db = new Database(":memory:");
    new SqliteStore(db);
    db.exec(`UPDATE abp_meta SET value = '${SCHEMA_VERSION + 1}' WHERE key = 'schema_version'`);
    expect(() => new SqliteStore(db)).toThrow(`schema ${SCHEMA_VERSION + 1}`);
  });

  test("an up-to-date database opens read-only", async () => {
    const path = newFile();
    const writer = new SqliteStore(new Database(path));
    await writer.appendRaw("s1", raw(1));
    (writer.db as Database).close();
    const reader = new SqliteStore(new Database(path, { readonly: true }), { pragmas: false });
    expect((await reader.readRaw("s1")).map((r) => r.seq)).toEqual([1]);
    await expect(reader.appendRaw("s1", raw(2))).rejects.toThrow();
  });
});

describe("on disk", () => {
  test("another connection on the same file reads everything back: streams, epochs, cursors, projection, summaries", async () => {
    const path = newFile();
    const a = new SqliteStore(new Database(path));
    await a.appendRaw("s1", raw(1));
    await a.appendTerm("s1", { seq: 1, at_ms: 5, kind: "output", bytes: Uint8Array.from([0, 1, 255]) });
    await a.beginEpoch("s1", 1, "x@1");
    await a.appendEvent("s1", { session: "s1", epoch: 1, seq: 1, event: { type: "session_updated", patch: {} } });
    await a.writeCursor("s1", "/path/to/user/a.jsonl", { offset: 7 });
    await a.putTurn("s1", 1, { id: "t1", pos: 1, initiator: { kind: "user" }, status: "completed", started_at: AT });
    await a.putSummary(summary("s1"));
    (a.db as Database).close();
    const b = new SqliteStore(new Database(path));
    expect(await b.head("s1")).toEqual({ raw_seq: 1, epoch: 1, event_seq: 1, term_seq: 1, cursors: { "/path/to/user/a.jsonl": { offset: 7 } }, decoder: "x@1" });
    expect((await b.readTerm("s1"))[0]).toEqual({ seq: 1, at_ms: 5, kind: "output", bytes: Uint8Array.from([0, 1, 255]) });
    expect((await b.readTurns("s1", 1, { limit: 5 })).turns.map((t) => t.id)).toEqual(["t1"]);
    expect((await b.listSummaries({ limit: 5 })).summaries.map((s) => s.id)).toEqual(["s1"]);
    expect(b.sessions()).toEqual(["s1"]);
    // It goes on numbering where the file ends.
    await expect(b.appendRaw("s1", raw(1))).rejects.toThrow("does not follow 1");
    await b.appendRaw("s1", raw(2));
  });

  test("two connections write to their own sessions at the same time", async () => {
    const path = newFile();
    const a = new SqliteStore(new Database(path));
    const b = new SqliteStore(new Database(path));
    const writes: Promise<void>[] = [];
    for (let seq = 1; seq <= 200; seq++) writes.push(a.appendRaw("from-a", raw(seq)), b.appendRaw("from-b", raw(seq)));
    await Promise.all(writes);
    const c = new SqliteStore(new Database(path));
    expect([(await c.head("from-a")).raw_seq, (await c.head("from-b")).raw_seq]).toEqual([200, 200]);
    expect(c.sessions()).toEqual(["from-a", "from-b"]);
  });

  test("a process killed while it appends: every append it acknowledged is there, and the next one follows", async () => {
    const path = newFile();
    const child = Bun.spawn(["bun", join(import.meta.dir, "crash-writer.ts"), path], { stdout: "pipe", stderr: "inherit" });
    const reader = child.stdout.getReader();
    let acknowledged = 0;
    let text = "";
    while (acknowledged < 300) {
      const { value, done } = await reader.read();
      if (done) break;
      text += new TextDecoder().decode(value);
      const lines = text.split("\n");
      text = lines.pop()!;
      for (const line of lines) if (line.startsWith("stored ")) acknowledged = Number(line.slice(7));
    }
    child.kill("SIGKILL");
    await child.exited;
    expect(acknowledged).toBeGreaterThanOrEqual(300);
    const store = new SqliteStore(new Database(path));
    const head = await store.head("s1");
    expect(head.raw_seq).toBeGreaterThanOrEqual(acknowledged);
    const records = await store.readRaw("s1");
    expect(records.every((r, i) => r.seq === i + 1)).toBe(true);
    await store.appendRaw("s1", raw(head.raw_seq + 1));
  });
});

describe("failures", () => {
  test("a full database: the append is refused, nothing is half written, and appends go on once there is room", async () => {
    const db = new Database(":memory:");
    const store = new SqliteStore(db);
    await store.appendRaw("s1", raw(1));
    await store.beginEpoch("s1", 1, "x@1");
    const pages = (db.prepare("PRAGMA page_count").get() as { page_count: number }).page_count;
    db.exec(`PRAGMA max_page_count = ${pages}`);
    const big = "x".repeat(64 * 1024);
    await expect(store.appendRaw("s1", raw(2, { data: { text: big } }))).rejects.toThrow(/full/);
    // A transaction that fails part way leaves nothing: the epoch did not begin.
    let epoch = 1;
    for (; epoch < 50; epoch++) {
      const failed = await store.beginEpoch("s1", epoch + 1, big).then(
        () => false,
        () => true,
      );
      if (failed) break;
    }
    expect((await store.head("s1")).epoch).toBe(epoch);
    db.exec(`PRAGMA max_page_count = ${pages * 100}`);
    await store.appendRaw("s1", raw(2, { data: { text: big } }));
    await store.beginEpoch("s1", epoch + 1, "x@2");
    expect(await store.head("s1")).toMatchObject({ raw_seq: 2, epoch: epoch + 1, decoder: "x@2" });
  });

  test("a damaged row fails the read that meets it, not the others", async () => {
    const db = new Database(":memory:");
    const store = new SqliteStore(db);
    for (const seq of [1, 2, 3]) await store.appendRaw("s1", raw(seq));
    db.exec("UPDATE abp_raw SET record = '{\"seq\":2,' WHERE seq = 2");
    await expect(store.readRaw("s1")).rejects.toThrow();
    expect((await store.readRaw("s1", { from: 3 })).map((r) => r.seq)).toEqual([3]);
    expect((await store.head("s1")).raw_seq).toBe(3);
  });

  test("a statement that throws in the driver rejects the call; the store reads its ends again and goes on", async () => {
    const db = new Database(":memory:");
    const store = new SqliteStore(db);
    await store.appendRaw("s1", raw(1));
    // Another writer appended behind this store's back (not supported, but not fatal either).
    db.exec(`INSERT INTO abp_raw (session, seq, record) VALUES ('s1', 2, '${JSON.stringify(raw(2))}')`);
    await expect(store.appendRaw("s1", raw(2))).rejects.toThrow();
    await store.appendRaw("s1", raw(3));
    expect((await store.readRaw("s1")).map((r) => r.seq)).toEqual([1, 2, 3]);
  });
});

describe("the bridge on a database that fails", () => {
  test("a batch that cannot be stored (the database is full) stores none of its writes: reported, subscribers reset with gap; once there is room its projection rows are written again and the session goes on", async () => {
    const { World } = await import("@agent-bridge/conformance");
    const db = new Database(":memory:");
    const world = new World({ adapters: [echoScript.agent] }, new SqliteStore(db));
    const session = await echoScript.start(world);
    const phone = await world.connect("phone");
    await phone.subscribe(session);
    const turn = async (n: number) => {
      await echoScript.deliver!(world, session, `question ${n}`);
      await echoScript.reply!(world, session, `answer ${n} ${"x".repeat(20_000)}`);
      await echoScript.endTurn!(world, session);
    };
    const answers = async () => {
      const page = await world.store.readTurns(session, 1, { limit: 10 });
      return [page.turns.map((t) => t.status), page.items.flatMap((i) => (i.body.type === "agent_message" ? [(i.body as { text: string }).text.split(" ")[1]] : []))];
    };
    await turn(1);
    const stored = (await world.store.head(session)).event_seq;
    const pages = (db.prepare("PRAGMA page_count").get() as { page_count: number }).page_count;
    db.exec(`PRAGMA max_page_count = ${pages}`);
    await turn(2);
    expect(world.diagnostics()).toContain("store_failed");
    expect(world.errors()).toContain("io_failed");
    expect(phone.of("resync").map((r) => r.reason)).toContain("gap");
    // None of the failed batches is in the database.
    expect((await world.store.head(session)).event_seq).toBe(stored);
    expect(await answers()).toEqual([["completed"], ["1"]]);
    // Room again: on the next tick the rows that were not stored are written at their latest version.
    db.exec(`PRAGMA max_page_count = ${pages * 100}`);
    await world.advance(2_000);
    expect(await answers()).toEqual([
      ["completed", "completed"],
      ["1", "2"],
    ]);
    await turn(3);
    const seqs = (await world.store.readEvents(session, 1)).map((e) => e.seq);
    expect(seqs.every((seq, i) => i === 0 || seq > seqs[i - 1]!)).toBe(true);
    expect(seqs.length).toBeLessThan(seqs.at(-1)!);
    const tablet = await world.connect("tablet");
    const texts = (await tablet.subscribe(session)).items.flatMap((i) => (i.body.type === "agent_message" ? [(i.body as { text: string }).text.split(" ")[1]] : []));
    expect(texts).toEqual(["1", "2", "3"]);
  });
});

/** A database file per world; a restart closes the connection (as the process went away) and opens the file again. */
const fileStores: WorldStores = {
  fresh: () => new SqliteStore(new Database(newFile())),
  reopen: (store) => {
    const db = (store as SqliteStore).db as Database;
    const path = db.filename;
    db.close();
    return new SqliteStore(new Database(path));
  },
};

describe("the bridge restarting on a database file", () => {
  for (const c of capabilityCases(echoScript, { stores: fileStores })) {
    if (!c.reopens) continue;
    if (c.skip !== undefined) test.skip(`${c.card}: ${c.title}`, () => undefined);
    else test(`${c.card}: ${c.title}`, () => c.run());
  }
});
