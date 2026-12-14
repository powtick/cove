/**
 * Every capability case of the echo agent, with the bridge keeping its
 * sessions in SQLite instead of memory. A restart inside a case reopens the
 * database with a new store, which knows only what the database holds.
 */
import { Database } from "bun:sqlite";
import { describe, test } from "bun:test";
import { capabilityCases, echoScript, hostedStoreCases, hostedStores, hubCases, storeSuite, type WorldStores } from "@agent-bridge/conformance";

import { SqliteStore } from "../src/store/index.js";

const stores: WorldStores = {
  fresh: () => new SqliteStore(new Database(":memory:")),
  reopen: (store) => new SqliteStore((store as SqliteStore).db),
};

describe("echo's capability cases on a SQLite store", () => {
  for (const c of capabilityCases(echoScript, { stores })) {
    if (c.skip !== undefined) test.skip(`${c.card}: ${c.title} (${c.skip})`, () => undefined);
    else test(`${c.card}: ${c.title}`, () => c.run());
  }
});

describe("the aggregator's cases with its mirrors on a SQLite store", () => {
  for (const c of hubCases({ store: () => new SqliteStore(new Database(":memory:")) })) test(`${c.card}: ${c.title}`, () => c.run());
});

describe("a hosted bridge's store kept by an aggregator in SQLite: the store suite through the store link", () => {
  const hosted = hostedStores({ hubStore: () => new SqliteStore(new Database(":memory:")) });
  for (const c of storeSuite(async () => {
    const store = hosted.fresh();
    await (store as unknown as { ready: Promise<void> }).ready;
    return store;
  }))
    test(c.name, c.run);
});

describe("echo's capability cases with the bridge's store kept by an aggregator in SQLite", () => {
  for (const c of capabilityCases(echoScript, { stores: hostedStores({ hubStore: () => new SqliteStore(new Database(":memory:")) }) })) {
    if (c.skip !== undefined) test.skip(`${c.card}: ${c.title} (${c.skip})`, () => undefined);
    else test(`${c.card}: ${c.title}`, () => c.run());
  }
});

describe("the aggregator's hosted stores in SQLite", () => {
  for (const c of hostedStoreCases({ store: () => new SqliteStore(new Database(":memory:")) })) test(`${c.card}: ${c.title}`, () => c.run());
});
