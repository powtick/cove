import { expect, test } from "bun:test";

import { recordedFingerprint } from "../../src/hub/db/schema.js";
import { createSchemaTemplate, openSchemaDatabase, openTestDatabase, testDatabaseUrl } from "./database.js";

test("only an explicit test URL opts into creating and dropping databases on a server", () => {
  const other = { DATABASE_URL: "postgres://other/project", COVE_DATABASE_URL: "postgres://hub/live" };
  expect(testDatabaseUrl({}, other)).toBeUndefined();
  expect(testDatabaseUrl({}, { ...other, COVE_TEST_DATABASE_URL: " " })).toBeUndefined();
  const env = { ...other, COVE_TEST_DATABASE_URL: "postgres://isolated/test" };
  expect(testDatabaseUrl({}, env)).toBe(env.COVE_TEST_DATABASE_URL);
  expect(testDatabaseUrl({ localOnly: true }, env)).toBeUndefined();
});

test("the empty fixture starts without the schema", async () => {
  await using empty = await openTestDatabase();
  expect((await empty.db.query("select to_regclass('schema_migrations') as ledger")).rows).toEqual([{ ledger: null }]);
});

test("schema database fixtures never share writes or lifetimes", async () => {
  await using first = await openSchemaDatabase();
  await using second = await openSchemaDatabase();

  const fingerprint = await recordedFingerprint(first.db);
  expect(fingerprint).toMatch(/^[0-9a-f]{64}$/);
  expect(await recordedFingerprint(second.db)).toBe(fingerprint);

  const create = "create table fixture_probe (id integer primary key)";
  const insert = "insert into fixture_probe values (1)";
  const read = "select id from fixture_probe";
  await first.db.query(create);
  await second.db.query(create);
  await first.db.query(insert);
  expect((await second.db.query(read)).rows).toEqual([]);
  await second.db.query(insert);

  const closing = first.close();
  expect(first.close()).toBe(closing);
  await closing;
  expect((await second.db.query(read)).rows).toEqual([{ id: 1 }]);
});

test("a template seeds once and copies keep their own rows and lifetimes", async () => {
  let seeds = 0;
  const template = await createSchemaTemplate(async (db) => {
    seeds++;
    await db.query("create table fixture_seed as select 1 as id");
  });
  try {
    await using first = await template.open();
    await first.db.query("update fixture_seed set id = 2");
    await using second = await template.open();
    expect(seeds).toBe(1);
    const read = "select id from fixture_seed";
    expect((await second.db.query(read)).rows).toEqual([{ id: 1 }]);
    await second.close();
    expect((await first.db.query(read)).rows).toEqual([{ id: 2 }]);
  } finally {
    await template.close();
  }
});
