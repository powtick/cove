import { expect, mock, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { BASELINE, loadSchemaFiles, migrations, SCHEMA_RANGE } from "../../src/hub/db/migrations/load.js";
import { type EnsureSchemaResult, ensureSchema, recordedFingerprint } from "../../src/hub/db/schema.js";
import type { SqlDatabase } from "../../src/platform/db.js";
import { SCHEMA_ADVISORY_LOCK_KEY, SCHEMA_LOCK_TIMEOUT_MS } from "../../src/shared/constants.js";
import { fakeClock } from "../support/clock.js";
import { createSchemaTemplate, openTestDatabase, useDatabaseTemplate, usesPostgres } from "./database.js";
import { addColumn, changeRows, nextBuild } from "./upgrade.js";

const openWithSchema = useDatabaseTemplate(createSchemaTemplate);
const files = loadSchemaFiles();
const now = "2026-12-09T00:00:00Z";
const backup = async () => "/backups/test";
const options = () => ({ files, clock: fakeClock(), backup });

function report(result: EnsureSchemaResult) {
  if (!result.ok) throw new Error(`${result.refusal.error}: ${result.refusal.message}`);
  return result.report;
}

async function sample(db: SqlDatabase, id = "d1") {
  await db.query("insert into devices (id, name, platform, is_hub, version, created_at, updated_at) values ($1, 'original', 'macos', false, 1, $2, $2)", [id, now]);
}

async function markLegacy(db: SqlDatabase, value: string) {
  await db.script("drop table schema_migrations; create table schema_state (fingerprint text not null)");
  await db.query("insert into schema_state values ($1)", [value]);
}

async function versions(db: SqlDatabase) {
  return (await db.query("select version from schema_migrations order by version")).rows.map((r) => r.version);
}

test("the executable embeds every migration in order and the original baseline is frozen", async () => {
  const dir = new URL("../../src/hub/db/migrations/", import.meta.url);
  const names = (await readdir(dir)).filter((name) => name.endsWith(".sql")).sort();
  expect(files).toEqual(await Promise.all(names.map(async (name) => ({ name, sql: await readFile(new URL(name, dir), "utf8") }))));
  const baseline = createHash("sha256");
  for (const file of files.slice(0, BASELINE.version)) baseline.update(file.name).update("\0").update(file.sql).update("\0");
  expect(baseline.digest("hex")).toBe(BASELINE.fingerprint);
  expect(SCHEMA_RANGE.min).toBeLessThanOrEqual(files.length);
  expect(files.length + 1).toBe(SCHEMA_RANGE.max);
});

test("empty database installs every file, records SHA-256 of its exact contents and reopens without a backup", async () => {
  await using fixture = await openTestDatabase();
  const { db } = fixture;
  const first = report(await ensureSchema(db, { files: [...files].reverse(), clock: fakeClock() }));
  expect(first.applied).toEqual(migrations(files).map((file) => file.version));
  const rows = await db.query("select version, checksum, applied_at from schema_migrations order by version");
  const clock = fakeClock();
  expect(rows.rows).toEqual(files.map(({ sql }, i) => ({ version: i + 1, checksum: createHash("sha256").update(sql).digest("hex"), applied_at: clock.now() })));
  const relations = await db.query("select relname as name from pg_class where relnamespace = 'public'::regnamespace");
  expect(relations.rows.map((row) => row.name)).toEqual(
    expect.arrayContaining([
      "abp_raw",
      "abp_summaries",
      "devices",
      "clients",
      "credentials",
      "domain_profiles",
      "one_time_tokens",
      "sessions",
      "session_switches",
      "providers",
      "provider_models",
      "updates",
      "update_targets",
      "requests",
      "audit_log",
      "jobs",
      "sessions_search",
      "schema_migrations",
    ]),
  );
  expect((await db.query("select service_id, model_id, model_effort, pending_switch from sessions")).rows).toEqual([]);
  expect(report(await ensureSchema(db, { files, clock: fakeClock() })).applied).toEqual([]);
});

test("a trial without pending migrations never starts a backup", async () => {
  await using fixture = await openWithSchema();
  const beforeMigration = mock(backup);
  const result = report(await ensureSchema(fixture.db, { files, clock: fakeClock(), backup: beforeMigration, trial: true }));
  expect(result).toEqual({ version: files.length, applied: [] });
  expect(beforeMigration).not.toHaveBeenCalled();
});

test("an additive trial takes no backup, preserves data and lets the previous release read and write", async () => {
  await using fixture = await openWithSchema();
  const { db } = fixture;
  await sample(db);
  const previous = await recordedFingerprint(db);
  const beforeMigration = mock(backup);
  const build = { ...nextBuild(), trial: true, backup: beforeMigration };
  expect(report(await ensureSchema(db, build))).toEqual({ version: SCHEMA_RANGE.max, applied: [SCHEMA_RANGE.max] });
  expect(report(await ensureSchema(db, build)).applied).toEqual([]);
  expect(beforeMigration).not.toHaveBeenCalled();
  const after = await recordedFingerprint(db);
  expect(after).not.toBe(previous);
  expect((await db.query("select name, migration_probe from devices")).rows).toEqual([{ name: "original", migration_probe: null }]);
  await db.query("update devices set migration_probe = 'new'");
  expect(report(await ensureSchema(db, { files, clock: fakeClock() }))).toEqual({ version: SCHEMA_RANGE.max, applied: [] });
  expect((await db.query("select name from devices")).rows).toEqual([{ name: "original" }]);
  await db.query("update devices set name = 'edited'");
  await sample(db, "d2");
  expect((await db.query("select name, migration_probe from devices order by id")).rows).toEqual([
    { name: "edited", migration_probe: "new" },
    { name: "original", migration_probe: null },
  ]);
  expect(await recordedFingerprint(db)).toBe(after);
});

test("a known checksum mismatch or missing entry never triggers a rebuild, even with a later entry", async () => {
  await using fixture = await openWithSchema();
  const { db } = fixture;
  await sample(db);
  await db.query("insert into schema_migrations values ($1, 'unknown', $2)", [SCHEMA_RANGE.max, now]);
  expect(report(await ensureSchema(db, options())).applied).toEqual([]);
  const changed = files.map((file, i) => (i === 0 ? { ...file, sql: `${file.sql}\n` } : file));
  expect(await ensureSchema(db, { ...options(), files: changed })).toMatchObject({ ok: false, refusal: { error: "migration_tampered" } });
  await db.query("delete from schema_migrations where version = 1");
  expect(await ensureSchema(db, options())).toMatchObject({ ok: false, refusal: { error: "migration_tampered" } });
  expect((await db.query("select id from devices")).rows).toEqual([{ id: "d1" }]);
});

test("reject unsupported versions before changing the schema", async () => {
  await using fixture = await openWithSchema();
  const { db } = fixture;
  const newer = SCHEMA_RANGE.max + 1;
  expect(await ensureSchema(db, { ...options(), range: { min: newer, max: newer + 1 } })).toMatchObject({ ok: false, refusal: { error: "schema_too_new" } });
  await db.query("insert into schema_migrations values ($1, 'future', $2)", [newer, now]);
  for (const trial of [true, false]) expect(await ensureSchema(db, { ...options(), trial })).toMatchObject({ ok: false, refusal: { error: "schema_too_new" } });
  expect((await versions(db)).at(-1)).toBe(newer);
});

test("a trial leaves the matching legacy fingerprint for rollback, then a normal start adopts it without replay or backup", async () => {
  await using fixture = await openWithSchema();
  const { db } = fixture;
  await sample(db);
  await markLegacy(db, BASELINE.fingerprint);
  const baseline = { files: files.slice(0, BASELINE.version), range: { min: BASELINE.version, max: BASELINE.version + 1 }, clock: fakeClock() };
  expect(await ensureSchema(db, { ...baseline, trial: true })).toMatchObject({ ok: false, refusal: { error: "schema_failed" } });
  expect((await db.query("select fingerprint from schema_state")).rows).toEqual([{ fingerprint: BASELINE.fingerprint }]);
  expect((await db.query("select to_regclass('schema_migrations') as ledger")).rows).toEqual([{ ledger: null }]);
  expect((await db.query("select id from devices")).rows).toEqual([{ id: "d1" }]);
  const adopted = report(await ensureSchema(db, baseline));
  expect(adopted).toEqual({ version: BASELINE.version, applied: [], transition: "adopted" });
  expect((await db.query("select to_regclass('schema_state') as old")).rows).toEqual([{ old: null }]);
  expect((await db.query("select id from devices")).rows).toEqual([{ id: "d1" }]);
  expect(await versions(db)).toEqual([1, 2, 3, 4]);
});

test("the one-time baseline adoption preserves the domain and runs only subsequent migrations", async () => {
  await using fixture = await openTestDatabase();
  const { db } = fixture;
  report(await ensureSchema(db, { files: files.slice(0, BASELINE.version), range: { min: BASELINE.version, max: BASELINE.version + 1 }, clock: fakeClock() }));
  await sample(db);
  await markLegacy(db, BASELINE.fingerprint);
  const result = report(await ensureSchema(db, { ...nextBuild(), backup }));
  expect(result.transition).toBe("adopted");
  expect(result.applied).toEqual([...migrations(files).flatMap((file) => (file.version > BASELINE.version ? [file.version] : [])), SCHEMA_RANGE.max]);
  expect((await db.query("select id, migration_probe from devices")).rows).toEqual([{ id: "d1", migration_probe: null }]);
  expect((await db.query("select to_regclass('schema_state') as old")).rows).toEqual([{ old: null }]);
  expect(report(await ensureSchema(db, options())).transition).toBeUndefined();
});

test("only a mismatched schema_state permits a one-time rebuild, and only after a successful backup", async () => {
  await using fixture = await openWithSchema();
  const { db } = fixture;
  await sample(db);
  await markLegacy(db, "old");
  expect(await ensureSchema(db, { files, clock: fakeClock() })).toMatchObject({ ok: false, refusal: { error: "schema_backup_failed" } });
  expect((await db.query("select id from devices")).rows).toEqual([{ id: "d1" }]);
  const result = report(
    await ensureSchema(db, {
      ...options(),
      backup: async (old) => {
        expect(old).toBe("old");
        return "/before";
      },
    }),
  );
  expect(result).toMatchObject({ transition: "rebuilt", backup: "/before" });
  expect(await versions(db)).toEqual(migrations(files).map((f) => f.version));
  expect((await db.query("select id from devices")).rows).toEqual([]);
  await db.script("drop table schema_migrations");
  expect(await ensureSchema(db, options())).toMatchObject({ ok: false, refusal: { error: "schema_failed" } });
  expect((await db.query("select count(*)::int as n from abp_meta")).rows).toEqual([{ n: 1 }]);
});

test("a migration that changes data backs up the old schema first, and a failed backup leaves the ledger and data untouched", async () => {
  await using fixture = await openWithSchema();
  const { db } = fixture;
  await sample(db);
  const before = await recordedFingerprint(db);
  const names = async () => (await db.query("select name from devices")).rows;
  const result = await ensureSchema(db, {
    ...nextBuild(changeRows),
    backup: async () => {
      throw new Error("disk full");
    },
  });
  expect(result).toMatchObject({ ok: false, refusal: { error: "schema_backup_failed" } });
  expect(await recordedFingerprint(db)).toBe(before);
  expect(await names()).toEqual([{ name: "original" }]);
  expect(await ensureSchema(db, nextBuild(changeRows))).toMatchObject({ ok: false, refusal: { error: "schema_backup_failed" } });
  const saved: string[] = [];
  const build = {
    ...nextBuild(changeRows),
    backup: async (fingerprint: string) => {
      saved.push(fingerprint);
      return "/before";
    },
  };
  expect(report(await ensureSchema(db, build))).toEqual({ version: SCHEMA_RANGE.max, applied: [SCHEMA_RANGE.max], backup: "/before" });
  expect(saved).toEqual([before]);
  expect(await names()).toEqual([{ name: "changed" }]);
});

test("only the failing transaction rolls back, including its ledger entry, and startup can resume", async () => {
  await using fixture = await openTestDatabase();
  const { db } = fixture;
  const broken = nextBuild(`${addColumn}; ${addColumn}`);
  expect(await ensureSchema(db, broken)).toMatchObject({ ok: false, refusal: { error: "schema_failed" } });
  expect(await versions(db)).toEqual(migrations(files).map((f) => f.version));
  expect(report(await ensureSchema(db, { ...nextBuild(), backup })).applied).toEqual([SCHEMA_RANGE.max]);
});

test("a concurrent index failed halfway is rebuilt, and a completed but unrecorded one is only registered", async () => {
  await using fixture = await openWithSchema();
  const { db } = fixture;
  await sample(db);
  await db.query("update devices set name = 'distinct'");
  await sample(db, "d2");
  const build = { ...nextBuild("-- Add a unique search index\n-- no-transaction\ncreate unique index concurrently probe_platform on devices (platform);"), backup };
  const state = "select indisvalid as valid, indexrelid::int as id from pg_index where indexrelid = to_regclass('probe_platform')";
  expect(await ensureSchema(db, build)).toMatchObject({ ok: false, refusal: { error: "schema_failed" } });
  expect((await db.query(state)).rows[0]?.valid).toBe(false);
  expect(await versions(db)).not.toContain(SCHEMA_RANGE.max);
  await db.query("delete from devices where id = 'd2'");
  expect(report(await ensureSchema(db, build)).applied).toEqual([SCHEMA_RANGE.max]);
  const valid = (await db.query(state)).rows;
  expect(valid[0]?.valid).toBe(true);
  await db.query("delete from schema_migrations where version = $1", [SCHEMA_RANGE.max]);
  expect(report(await ensureSchema(db, build)).applied).toEqual([SCHEMA_RANGE.max]);
  expect((await db.query(state)).rows).toEqual(valid);
});

test("a name collision with another index never counts as a completed migration", async () => {
  await using fixture = await openWithSchema();
  const { db } = fixture;
  await db.script("create index probe_index on devices (id)");
  const build = nextBuild("-- no-transaction\ncreate index concurrently if not exists probe_index on devices (name)");
  expect(await ensureSchema(db, { ...build, backup })).toMatchObject({ ok: false, refusal: { error: "schema_failed" } });
  expect(await versions(db)).not.toContain(SCHEMA_RANGE.max);
  expect((await db.query("select pg_get_indexdef('probe_index'::regclass, 1, true) as column_name")).rows[0]?.column_name).toBe("id");
});

test("only lock waits have a deadline on the migration connection", async () => {
  await using fixture = await openWithSchema();
  const { db } = fixture;
  const probe = nextBuild("create table deadlines as select name, setting from pg_settings where name in ('lock_timeout', 'statement_timeout')");
  expect(report(await ensureSchema(db, { ...probe, backup })).applied).toEqual([SCHEMA_RANGE.max]);
  expect((await db.query("select * from deadlines order by name")).rows).toEqual([
    { name: "lock_timeout", setting: String(SCHEMA_LOCK_TIMEOUT_MS) },
    { name: "statement_timeout", setting: "0" },
  ]);
});

test("a DDL lock timeout returns db_busy without creating the migration ledger", async () => {
  await using fixture = await openTestDatabase();
  const { db } = fixture;
  const busy = Object.assign(new Error("canceling statement due to lock timeout"), { errno: "55P03" });
  const locked: SqlDatabase = {
    query: db.query.bind(db),
    script: db.script.bind(db),
    transaction: db.transaction.bind(db),
    close: db.close.bind(db),
    connection: (run) =>
      db.connection(async (connection) => {
        using _ddl = spyOn(connection, "script").mockRejectedValueOnce(busy);
        return await run(connection);
      }),
  };
  expect(await ensureSchema(locked, options())).toMatchObject({ ok: false, refusal: { error: "db_busy" } });
  expect((await db.query("select to_regclass('schema_migrations') as ledger")).rows).toEqual([{ ledger: null }]);
});

if (usesPostgres()) {
  test("a second session holding the advisory lock causes db_busy before any DDL", async () => {
    await using fixture = await openTestDatabase();
    const { db } = fixture;
    await db.transaction(async (tx) => {
      await tx.query("select pg_advisory_xact_lock($1)", [SCHEMA_ADVISORY_LOCK_KEY]);
      expect(await ensureSchema(db, options())).toMatchObject({ ok: false, refusal: { error: "db_busy" } });
      expect((await tx.query("select to_regclass('schema_migrations') as ledger")).rows).toEqual([{ ledger: null }]);
    });
    expect(report(await ensureSchema(db, options())).version).toBe(files.length);
  });
}
