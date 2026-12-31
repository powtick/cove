// Which migrations need a backup first: those that can change or remove what is already stored.
import { expect, test } from "bun:test";
import { changesData } from "../../src/hub/db/migrations/changes.js";
import { loadSchemaFiles } from "../../src/hub/db/migrations/load.js";

test.each([
  "create table a (id text primary key, updated_at timestamptz, b text references b(id) on delete cascade)",
  "create table a as select id from b",
  "CREATE UNIQUE INDEX a_b ON a (b) WHERE b IS NOT NULL;",
  "-- no-transaction\ncreate index concurrently a_b on a (b);",
  "alter table a add column b text, add constraint a_b check (b in ('x', 'drop column c')) not valid;",
  "alter table only a\n  alter column b drop not null,\n  alter c set default 'delete, update; truncate';",
  "alter table a drop constraint a_b_check; alter table a validate constraint a_c",
  "/* update a set b = 1; */ comment on table a is 'it''s; delete from a';",
  "insert into a (id, updated_at) select id, now() from b on conflict do nothing",
])("%s leaves stored data alone", (sql) => {
  expect(changesData(sql)).toBe(false);
});

test.each([
  "update a set b = 1",
  "delete from a",
  "truncate a",
  "drop table a",
  "drop index a_b",
  "alter table a drop column b",
  "alter table a add column c text, drop column b",
  "alter table a alter column b type bigint",
  "alter table a rename column b to c",
  "create table a (id text);\nwith gone as (delete from b returning id) insert into a select id from gone",
  "insert into a with gone as (delete from b returning id) select id from gone",
  "insert into a (id) values ('x') on conflict (id) do update set id = 'y'",
  "create table a (id text); do $$ begin delete from b; end $$",
  "create function f() returns void language sql as $body$ delete from a $body$",
  "select setval('a_id', 1)",
])("%s needs a backup", (sql) => {
  expect(changesData(sql)).toBe(true);
});

test("the shipped migrations that only add are recognized", () => {
  const additive = loadSchemaFiles()
    .slice(0, 12)
    .flatMap(({ name, sql }) => (changesData(sql) ? [] : [name]));
  expect(additive).toEqual([
    "0003_updates.sql",
    "0004_push.sql",
    "0005_automations_plugins.sql",
    "0006_task_options.sql",
    "0007_topics.sql",
    "0008_inbox.sql",
    "0009_topic_homes.sql",
    "0010_plugin_approvals.sql",
    "0011_inbox_plugins.sql",
    "0012_plugin_events.sql",
  ]);
});
