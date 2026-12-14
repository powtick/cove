import { expect, test } from "bun:test";
import { storeSuiteRaw as raw } from "@agent-bridge/conformance";

import { PostgresAbpStore } from "../../src/hub/db/abp-store/store.js";
import type { SqlDatabase } from "../../src/platform/db.js";
import { createSchemaTemplate, useDatabaseTemplate, usesPostgres } from "./database.js";

const openWithSchema = useDatabaseTemplate(createSchemaTemplate);

test("the first call wins a duplicate sequence even when checkout is delayed; other sessions keep writing", async () => {
  await using fixture = await openWithSchema();
  const { db } = fixture;
  const waiting = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let firstCheckout = true;
  const wrapped: SqlDatabase = {
    query: (text, params) => db.query(text, params),
    script: (text) => db.script(text),
    connection: (run) => db.connection(run),
    close: () => db.close(),
    async transaction(run) {
      if (firstCheckout) {
        firstCheckout = false;
        waiting.resolve();
        await release.promise;
      }
      return db.transaction(run);
    },
  };
  const store = new PostgresAbpStore(wrapped);
  const winner = raw(1, { data: { text: "first" } });
  const first = store.appendRaw("same", winner);
  await waiting.promise;
  const second = store.appendRaw("same", raw(1, { data: { text: "second" } }));
  const both = Promise.allSettled([first, second]);
  try {
    await store.appendRaw("another", raw(1));
    expect(await store.readRaw("another")).toEqual([raw(1)]);
  } finally {
    release.resolve();
  }
  expect((await both).map((result) => result.status)).toEqual(["fulfilled", "rejected"]);
  expect(await store.readRaw("same")).toEqual([winner]);
  await store.appendRaw("same", raw(2));
  expect((await store.head("same")).raw_seq).toBe(2);
});

if (usesPostgres()) {
  for (const existing of [false, true]) {
    test(`independent writers read the committed stream tail after locking a ${existing ? "previously stored" : "new"} session`, async () => {
      await using fixture = await openWithSchema();
      const { db } = fixture;
      const session = "shared";
      const second = new PostgresAbpStore(db);
      if (existing) await second.beginEpoch(session, 1, "decoder");
      const locked = Promise.withResolvers<void>();
      const commit = Promise.withResolvers<void>();
      const first = new PostgresAbpStore({
        query: db.query.bind(db),
        script: db.script.bind(db),
        connection: db.connection.bind(db),
        close: db.close.bind(db),
        transaction: (run) =>
          db.transaction(async (tx) => {
            const result = await run(tx);
            locked.resolve();
            await commit.promise;
            return result;
          }),
      });
      const writing = first.appendRaw(session, raw(2));
      await Promise.race([locked.promise, writing]);
      let finished = false;
      const competing = second
        .appendRaw(session, raw(1))
        .then(
          () => undefined,
          (error: Error) => error.message,
        )
        .finally(() => {
          finished = true;
        });
      try {
        // Different connections in this case's private database. Release only once the second writer is waiting.
        while (!finished) {
          const { rows } = await db.query("select pid from pg_stat_activity where datname = current_database() and cardinality(pg_blocking_pids(pid)) > 0");
          if (rows.length > 0) break;
        }
        expect(finished).toBe(false);
      } finally {
        commit.resolve();
        await writing;
      }
      expect(await competing).toContain("does not follow 2");
      expect(await second.readRaw(session)).toEqual([raw(2)]);
    });
  }
}
