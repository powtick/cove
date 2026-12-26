// The next version's migrations beside a hub that keeps serving: it waits for a backup, gives way to locks, and leaves
// the statements the running hub has cached working.
import { expect, test } from "bun:test";
import { SCHEMA_RANGE } from "../../src/hub/db/migrations/load.js";
import { migrateOnline } from "../../src/hub/db/online.js";
import { agentsOf } from "../../src/hub/db/repos/agents.js";
import { finishBackup, runningBackup, startBackup } from "../../src/hub/db/repos/backups.js";
import { activeNotices, desktopSnapshot, noticesByKey, recipients, taskNotices } from "../../src/hub/db/repos/notifications.js";
import { runsOf } from "../../src/hub/db/repos/task-runs.js";
import { recordedFingerprint } from "../../src/hub/db/schema.js";
import { getModel, listModels, selectedModel } from "../../src/hub/services/models-repo.js";
import type { SqlDatabase, SqlRunner } from "../../src/platform/db.js";
import { SCHEMA_ONLINE_BUSY_MS, SCHEMA_ONLINE_RETRY_MS } from "../../src/shared/constants.js";
import { createSchemaTemplate, useDatabaseTemplate, usesPostgres } from "./database.js";
import { changeRows, nextBuild } from "./upgrade.js";

const openWithSchema = useDatabaseTemplate(createSchemaTemplate);
const START = Date.parse("2026-12-26T18:49:00Z");
const DEVICE = "insert into devices (id, name, platform, is_hub, version, created_at, updated_at) values ('d1', 'original', 'macos', false, 1, now(), now())";
const applied = { ok: true as const, report: { version: SCHEMA_RANGE.max, applied: [SCHEMA_RANGE.max] } };

/** Time passes only in `pause`, where a test lets something happen on the running hub's side. */
function beside(db: SqlDatabase, sql: string | undefined, onPause: (nth: number) => Promise<void> = () => Promise.resolve(), longer = 0) {
  let now = START;
  let pauses = 0;
  const backups: string[] = [];
  const { files, range } = nextBuild(sql);
  const run = (readable: number = SCHEMA_RANGE.max) =>
    migrateOnline(db, {
      files,
      range,
      readable,
      clock: { now: () => new Date(now) },
      backup: async (fingerprint) => {
        if (await runningBackup(db)) return undefined;
        backups.push(fingerprint);
        return "/before";
      },
      pause: async (ms) => {
        now += ms + longer;
        await onPause(++pauses);
      },
    });
  return { run, backups, pauses: () => pauses };
}

test("migrations the running hub could not work with are left for when it has stopped", async () => {
  await using fixture = await openWithSchema();
  const before = await recordedFingerprint(fixture.db);
  const { run, backups } = beside(fixture.db, changeRows);
  expect(await run(SCHEMA_RANGE.max - 1)).toBeUndefined();
  expect(await recordedFingerprint(fixture.db)).toBe(before);
  expect(backups).toEqual([]);
  expect(await run()).toEqual({ ok: true, report: { ...applied.report, backup: "/before" } });
  expect(await run()).toEqual({ ok: true, report: { version: SCHEMA_RANGE.max, applied: [] } });
  expect(backups).toEqual([before]);
});

test.each([undefined, changeRows])("a backup the hub has running ends first, however long it takes, unless there is nothing to do", async (sql) => {
  await using fixture = await openWithSchema();
  const { db } = fixture;
  const enough = SCHEMA_ONLINE_BUSY_MS / SCHEMA_ONLINE_RETRY_MS + 5;
  await startBackup(db, { id: "daily", trigger: "auto", path: "/backups/daily" }, new Date(START));
  const { run, pauses, backups } = beside(db, sql, async (nth) => {
    expect((await db.query("select version from schema_migrations where version = $1", [SCHEMA_RANGE.max])).rows).toEqual([]);
    if (nth === enough) await finishBackup(db, "daily", { ok: true, size_bytes: 1 }, new Date(START));
  });
  expect(await run()).toMatchObject(applied);
  expect(pauses()).toBe(enough);
  expect(backups).toHaveLength(sql === undefined ? 0 : 1);
  await startBackup(db, { id: "next", trigger: "manual", path: "/backups/next" }, new Date(START));
  expect(await run()).toEqual({ ok: true, report: { version: SCHEMA_RANGE.max, applied: [] } });
  expect(pauses()).toBe(enough);
});

test("a failed backup ends the update before anything is changed", async () => {
  await using fixture = await openWithSchema();
  const before = await recordedFingerprint(fixture.db);
  const { files, range } = nextBuild(changeRows);
  const failed = await migrateOnline(fixture.db, {
    files,
    range,
    readable: SCHEMA_RANGE.max,
    clock: { now: () => new Date(START) },
    backup: () => Promise.reject(new Error("disk full")),
    pause: () => Promise.resolve(),
  });
  expect(failed).toMatchObject({ ok: false, refusal: { error: "schema_backup_failed" } });
  expect(await recordedFingerprint(fixture.db)).toBe(before);
});

test("a column added to every table does not break what the running hub has cached, also inside a transaction", async () => {
  await using fixture = await openWithSchema();
  const reads = async (db: SqlRunner) => {
    await noticesByKey(db, "h1", ["k"]);
    await activeNotices(db, "h1", "s1", new Date(START).toISOString());
    await taskNotices(db, "h1", "t1");
    await desktopSnapshot(db, "h1", "c1");
    await recipients(db, ["k"]);
    await agentsOf(db, ["d1"]);
    await getModel(db, "m1");
    await selectedModel(db, "p1");
    await listModels(db);
    await runsOf(db, ["t1"]);
  };
  await fixture.db.connection(async (connection) => {
    await reads(connection);
    const tables = await connection.query<{ name: string }>("select tablename as name from pg_tables where schemaname = 'public'");
    await connection.script(tables.rows.map(({ name }) => `alter table "${name}" add column migration_probe text`).join(";"));
    await expect(connection.transaction(reads)).resolves.toBeUndefined();
  });
});

if (usesPostgres()) {
  test("a locked table is asked for again later, with one backup for all attempts", async () => {
    await using fixture = await openWithSchema();
    const { db } = fixture;
    await db.script(DEVICE);
    const before = await recordedFingerprint(db);
    const [held, release] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    // What `pg_dump` holds on every table.
    const reader = db.transaction(async (tx) => {
      await tx.script("lock table devices in access share mode");
      held.resolve();
      await release.promise;
    });
    await held.promise;
    const { run, backups, pauses } = beside(db, `${changeRows}; alter table devices add column migration_probe text`, async (nth) => {
      // The hub reads and writes between two attempts.
      expect((await db.query("update devices set version = version + 1 returning name")).rows).toEqual([{ name: "original" }]);
      if (nth < 2) return;
      release.resolve();
      await reader;
    });
    expect(await run()).toMatchObject({ ok: true, report: { applied: [SCHEMA_RANGE.max], backup: "/before" } });
    expect(pauses()).toBe(2);
    expect(backups).toEqual([before]);
    expect((await db.query("select name, version from devices")).rows).toEqual([{ name: "changed", version: 3 }]);
  });

  test("a table that stays locked ends the update and leaves the schema as it was", async () => {
    await using fixture = await openWithSchema();
    const { db } = fixture;
    const before = await recordedFingerprint(db);
    await db.transaction(async (tx) => {
      await tx.script("lock table devices in access share mode");
      const { run, pauses } = beside(db, undefined, undefined, SCHEMA_ONLINE_BUSY_MS);
      expect(await run()).toMatchObject({ ok: false, refusal: { error: "db_busy" } });
      expect(pauses()).toBe(1);
    });
    expect(await recordedFingerprint(db)).toBe(before);
  });
}
