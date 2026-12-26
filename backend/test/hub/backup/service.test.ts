// Backups end to end on a real Postgres (PGlite by default) and a temporary directory; `pg_dump` is faked.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";

import { openKeyBundle, randomRecoveryKey } from "../../../src/hub/backup/key-bundle.js";
import { BACKUP_LAYOUT, backupName } from "../../../src/hub/backup/layout.js";
import { LocalBackupTarget } from "../../../src/hub/backup/local-target.js";
import { BackupError, BackupService, type BackupSources, backupErrorName } from "../../../src/hub/backup/service.js";
import { allBackups, runningBackup, startBackup } from "../../../src/hub/db/repos/backups.js";
import { insertSettings, readSettings, updateSetting } from "../../../src/hub/db/repos/settings.js";
import { recordedFingerprint } from "../../../src/hub/db/schema.js";
import { initialSettings } from "../../../src/hub/domain/settings.js";
import type { SqlDatabase } from "../../../src/platform/db.js";
import { openSchemaDatabase, type TestDatabase } from "../../db/database.js";
import { fakeClock } from "../../support/clock.js";

const recovery = randomRecoveryKey(new Uint8Array(32).fill(4));
let harness: TestDatabase;
let db: SqlDatabase;
let root: string;
let backupDir: string;
let migrationDir: string;
let files: string;
let ids = 0;
let changes = 0;
let errors: unknown[] = [];
/** What the fake `pg_dump` does next. */
let dump: (file: string) => Promise<void> = async (file) => writeFile(file, "DUMP");

const sources: BackupSources = {
  dumpDatabase: (file) => dump(file),
  plainFiles: async () => ({ "config.json": new TextEncoder().encode("{}") }),
  trees: () => [{ from: files, into: "files" }],
  secrets: async () => ({ "master.key": new Uint8Array([1, 2, 3]) }),
  recoveryKey: async () => recovery,
};

function service(clock = fakeClock("2026-12-07T03:00:00.000Z")): BackupService {
  return new BackupService({
    db,
    clock,
    newId: () => `bk${++ids}`,
    randomBytes: (n) => new Uint8Array(n).fill(1),
    sources,
    targetFor: (path) => new LocalBackupTarget(path),
    localOffset: () => 0,
    migrationBackupPath: migrationDir,
    identity: async (recorded) => ({ hub_id: "hub-1", hub_version: "0.1.0", schema_fingerprint: recorded ?? "fp" }),
    onChanged: () => changes++,
    onError: (_task, error) => errors.push(error),
  });
}

async function setBackup(value: { auto?: boolean; keep_daily?: number; keep_weekly?: number }): Promise<void> {
  const current = await readSettings(db);
  if (current === undefined) throw new Error("no settings");
  await updateSetting(db, { key: "backup", value: { ...current.backup.value, ...value }, version: undefined }, new Date("2026-12-01T00:00:00.000Z"));
}

beforeAll(async () => {
  harness = await openSchemaDatabase();
  db = harness.db;
  root = await mkdtemp(join(tmpdir(), "cove-backup-service-"));
  backupDir = join(root, "backups");
  migrationDir = join(root, "migration");
  files = join(root, "files");
  await mkdir(files);
  await writeFile(join(files, "att-1"), "attachment");
  const now = new Date("2026-12-01T00:00:00.000Z");
  await insertSettings(db, initialSettings({ name: "Home", backup_path: backupDir, recovery: "random" }), now);
});

afterAll(async () => {
  await harness.close();
  await rm(root, { recursive: true, force: true });
});

beforeEach(async () => {
  await db.query("delete from backups");
  await rm(backupDir, { recursive: true, force: true });
  await rm(migrationDir, { recursive: true, force: true });
  await setBackup({ auto: true, keep_daily: 7, keep_weekly: 4 });
  dump = async (file) => writeFile(file, "DUMP");
  changes = 0;
  errors = [];
});

describe("a backup", () => {
  test("dump, data files, key bundle and manifest; the row ends ok with the size", async () => {
    const backups = service();
    expect(await backups.start("manual")).toBe("started");
    await backups.settled();
    const [row] = await allBackups(db);
    expect(row).toMatchObject({ trigger: "manual", state: "ok", error_name: null });
    if (row === undefined) throw new Error("no row");
    expect(row.path.startsWith(`${backupDir}/20261207T030000Z-`)).toBe(true);
    expect(await readFile(join(row.path, BACKUP_LAYOUT.dump), "utf8")).toBe("DUMP");
    expect(await readFile(join(row.path, "data", "config.json"), "utf8")).toBe("{}");
    expect(await readFile(join(row.path, "data", "files", "att-1"), "utf8")).toBe("attachment");
    expect(openKeyBundle(await readFile(join(row.path, BACKUP_LAYOUT.bundle)), recovery.key)).toEqual({ "master.key": new Uint8Array([1, 2, 3]) });
    const manifest = JSON.parse(await readFile(join(row.path, BACKUP_LAYOUT.manifest), "utf8"));
    expect(manifest).toEqual({ format: 1, hub_id: "hub-1", hub_version: "0.1.0", schema_fingerprint: "fp", started_at: "2026-12-07T03:00:00.000Z", trigger: "manual", trees: { files: ["att-1"] } });
    expect(row.size_bytes).toBeGreaterThan(0);
    // Started, then ended: the `domain` topic is pushed twice.
    expect(changes).toBe(2);
  });

  test("before migration: the default directory, the old schema's fingerprint, and no new backup row", async () => {
    const backups = service();
    const recorded = await recordedFingerprint(db);
    const location = await backups.backupBeforeMigration(recorded, true);
    expect(location.startsWith(`${migrationDir}/20261207T030000Z-`)).toBe(true);
    expect(await readFile(join(location, BACKUP_LAYOUT.dump), "utf8")).toBe("DUMP");
    const archived = await stat(join(location, "data", "files", "att-1"));
    const live = await stat(join(files, "att-1"));
    expect([archived.dev, archived.ino]).toEqual([live.dev, live.ino]);
    const manifest = JSON.parse(await readFile(join(location, BACKUP_LAYOUT.manifest), "utf8"));
    expect(manifest).toMatchObject({ format: 1, hub_id: "hub-1", hub_version: "0.1.0", schema_fingerprint: recorded, started_at: "2026-12-07T03:00:00.000Z", trigger: "pre_upgrade" });
    expect(await allBackups(db)).toEqual([]);
  });

  test("before migration: a failure leaves nothing half-written", async () => {
    const backups = service();
    dump = async () => {
      throw new Error("no space left on device");
    };
    await expect(backups.backupBeforeMigration("fp", true)).rejects.toThrow("no space left on device");
    expect(await readdir(migrationDir).catch(() => [])).toEqual([]);
  });

  test("beside a running hub: its own backups and the attachment cleanup wait, and no row stays", async () => {
    const backups = service();
    const during: unknown[] = [];
    dump = async (file) => {
      const row = await runningBackup(db);
      during.push(row?.trigger, row?.path === dirname(file), await service().start("auto"));
      await writeFile(file, "DUMP");
    };
    const location = await backups.backupBesideHub("fp", true);
    if (location === undefined) throw new Error("no backup");
    expect(during).toEqual(["pre_upgrade", true, "in_progress"]);
    expect(await readFile(join(location, "data", "files", "att-1"), "utf8")).toBe("attachment");
    expect(await allBackups(db)).toEqual([]);

    dump = () => Promise.reject(new Error("no space left on device"));
    await expect(backups.backupBesideHub("fp", true)).rejects.toThrow("no space left on device");
    expect(await allBackups(db)).toEqual([]);
    expect(await readdir(migrationDir)).toEqual([basename(location)]);

    await startBackup(db, { id: "daily", trigger: "auto", path: join(backupDir, "daily") }, new Date("2026-12-07T03:00:00.000Z"));
    expect(await backups.backupBesideHub("fp", true)).toBeUndefined();
    expect(await readdir(migrationDir)).toEqual([basename(location)]);
    expect(await allBackups(db)).toMatchObject([{ id: "daily", state: "running" }]);
  });

  test("migration backups go by their own rule, and no other backup in the same directory does", async () => {
    migrationDir = backupDir;
    try {
      const old = await service(fakeClock("2026-11-01T03:00:00.000Z")).backupBeforeMigration("fp", true);
      const recent = await service(fakeClock("2026-12-06T03:00:00.000Z")).backupBeforeMigration("fp", true);
      const daily = service(fakeClock("2026-11-01T04:00:00.000Z"));
      await daily.start("auto");
      await daily.settled();
      const [row] = await allBackups(db);
      if (row === undefined) throw new Error("no row");
      // One whose row is gone, and one that is not readable: neither can be told to be a migration backup.
      const unlisted = service(fakeClock("2026-11-02T05:00:00.000Z"));
      await unlisted.start("manual");
      await unlisted.settled();
      const [manual] = await allBackups(db);
      if (manual === undefined || manual.id === row.id) throw new Error("no second row");
      await db.query("delete from backups where id = $1", [manual.id]);
      const damaged = join(backupDir, backupName(new Date("2026-11-01T06:00:00.000Z"), "damaged"));
      await mkdir(damaged);
      await writeFile(join(damaged, BACKUP_LAYOUT.manifest), "{");

      await service().pruneMigrations();
      expect((await readdir(backupDir)).sort()).toEqual([recent, row.path, manual.path, damaged].map((path) => basename(path)).sort());
      expect(await stat(old).catch(() => "gone")).toBe("gone");
      expect(await allBackups(db)).toMatchObject([{ id: row.id }]);
      expect(await readFile(join(files, "att-1"), "utf8")).toBe("attachment");
    } finally {
      migrationDir = join(root, "migration");
    }
  });

  test("a migration backup from a version that did not name triggers goes once three upgrades followed it", async () => {
    const location = await service(fakeClock("2026-12-07T03:00:00.000Z")).backupBeforeMigration("fp", true);
    const path = join(location, BACKUP_LAYOUT.manifest);
    const { trigger: _named, ...older } = JSON.parse(await readFile(path, "utf8"));
    await writeFile(path, JSON.stringify(older));
    await db.query("insert into devices (id, name, platform, version, created_at, updated_at) values ('hub-device', 'Hub', 'linux', 1, now(), now())");
    const upgraded = async (at: string) => {
      const id = `up-${at}`;
      await db.query("insert into updates (id, version, state, started_at, finished_at, created_at, updated_at) values ($1, '1', 'done', $2, $2::timestamptz + interval '5 minutes', $2, $2)", [
        id,
        at,
      ]);
      await db.query("insert into update_targets (update_id, device_id, role, state, created_at, updated_at) values ($1, 'hub-device', 'hub', 'done', $2, $2)", [id, at]);
    };
    try {
      const now = service(fakeClock("2026-12-08T12:00:00.000Z"));
      for (const at of ["2026-12-07T02:59:00Z", "2026-12-08T01:00:00Z", "2026-12-08T02:00:00Z"]) await upgraded(at);
      await now.pruneMigrations();
      expect(await readdir(migrationDir)).toEqual([basename(location)]);
      await upgraded("2026-12-08T03:00:00Z");
      await now.pruneMigrations();
      expect(await readdir(migrationDir)).toEqual([]);
    } finally {
      await db.query("delete from updates");
      await db.query("delete from devices where id = 'hub-device'");
    }
  });

  test("beside a running hub: what a crash leaves is cleaned up without touching any other backup", async () => {
    await setBackup({ keep_daily: 1, keep_weekly: 1 });
    // Both kinds of backup go into one directory by default.
    migrationDir = backupDir;
    try {
      const earlier = await service().backupBesideHub("fp", true);
      if (earlier === undefined) throw new Error("no backup");
      const crashed = Promise.withResolvers<{ id: string; path: string }>();
      dump = async (file) => {
        const row = await runningBackup(db);
        if (row) crashed.resolve(row);
        await writeFile(file, "PART");
        await new Promise(() => undefined);
      };
      // It never ends: the process is gone.
      const lost = service().backupBesideHub("fp", true);
      const row = await Promise.race([crashed.promise, lost.then(() => Promise.reject(new Error("ended")))]);

      dump = async (file) => writeFile(file, "DUMP");
      const backups = service(fakeClock("2026-12-08T03:00:00.000Z", 86_400_000));
      await backups.recover();
      expect(await allBackups(db)).toMatchObject([{ id: row.id, state: "failed", error_name: "interrupted", path: row.path }]);
      expect(await readdir(row.path).catch(() => "gone")).toBe("gone");
      for (let day = 0; day < 2; day++) {
        await backups.start("auto");
        await backups.settled();
      }
      const kept = await allBackups(db);
      expect(kept.map((b) => b.state)).toEqual(["ok"]);
      expect((await readdir(backupDir)).sort()).toEqual([earlier, ...kept.map((b) => b.path)].map((path) => basename(path)).sort());
      expect(await readFile(join(earlier, BACKUP_LAYOUT.dump), "utf8")).toBe("DUMP");
    } finally {
      migrationDir = join(root, "migration");
    }
  });

  test("only one at a time", async () => {
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    dump = async (file) => {
      await gate;
      await writeFile(file, "DUMP");
    };
    const backups = service();
    expect(await backups.start("manual")).toBe("started");
    expect(await backups.start("manual")).toBe("in_progress");
    release();
    await backups.settled();
    expect((await allBackups(db)).map((r) => r.state)).toEqual(["ok"]);
  });

  test("the next backup hard-links the attachments the last good one has", async () => {
    // A day apart, so retention keeps both.
    const backups = service(fakeClock("2026-12-07T03:00:00.000Z", 86_400_000));
    await backups.start("manual");
    await backups.settled();
    await backups.start("manual");
    await backups.settled();
    const [second, first] = await allBackups(db);
    if (first === undefined || second === undefined) throw new Error("two backups expected");
    const inode = async (path: string) => (await stat(join(path, "data", "files", "att-1"))).ino;
    expect(await inode(second.path)).toBe(await inode(first.path));
  });

  test("a failure: the row says why, the partial directory is gone, the error is logged", async () => {
    dump = async () => {
      throw new BackupError("pg_dump_failed", "connection refused");
    };
    const backups = service();
    await backups.start("manual");
    await backups.settled();
    const [row] = await allBackups(db);
    expect(row).toMatchObject({ state: "failed", error_name: "pg_dump_failed", size_bytes: null });
    if (row === undefined) throw new Error("no row");
    expect(await readdir(row.path).catch(() => "gone")).toBe("gone");
    expect(errors).toHaveLength(1);
  });

  test("old ones are pruned after each run, files and rows", async () => {
    await setBackup({ keep_daily: 1, keep_weekly: 1 });
    const backups = service();
    for (let i = 0; i < 3; i++) {
      await backups.start("manual");
      await backups.settled();
    }
    const rows = await allBackups(db);
    expect(rows).toHaveLength(1);
    expect((await readdir(backupDir)).length).toBe(1);
  });
});

describe("start-up and the daily job", () => {
  test("recovery removes interrupted migration backups but preserves finished backups, unrelated directories and links", async () => {
    const finished = await service().backupBeforeMigration("fp", true);
    const start = new Date("2026-12-06T03:00:00Z");
    const partial = join(migrationDir, backupName(start, "partial"));
    const alias = join(migrationDir, backupName(start, "alias"));
    const unrelated = join(migrationDir, "other");
    await mkdir(partial);
    await writeFile(join(partial, BACKUP_LAYOUT.dump), "incomplete dump");
    await writeFile(join(partial, `${BACKUP_LAYOUT.manifest}.tmp`), "{");
    await mkdir(unrelated);
    await symlink(unrelated, alias, "dir");
    await service().recover();
    await expect(stat(partial)).rejects.toMatchObject({ code: "ENOENT" });
    expect((await stat(alias)).isDirectory()).toBe(true);
    expect(await readFile(join(finished, BACKUP_LAYOUT.dump), "utf8")).toBe("DUMP");
    expect(await allBackups(db)).toEqual([]);
    expect(errors).toEqual([]);
  });

  test("a backup left running by a stopped hub is failed as interrupted", async () => {
    await startBackup(db, { id: "stale", trigger: "auto", path: join(backupDir, "stale") }, new Date("2026-12-06T03:00:00.000Z"));
    await service().recover();
    expect(await allBackups(db)).toMatchObject([{ id: "stale", state: "failed", error_name: "interrupted" }]);
    expect(changes).toBe(1);
  });

  test("runs when “Back up every day” is on, and says when to run next", async () => {
    const backups = service(fakeClock("2026-12-07T03:00:00.000Z", 0));
    expect((await backups.daily()).toISOString()).toBe("2026-12-08T03:00:00.000Z");
    await backups.settled();
    expect(await allBackups(db)).toMatchObject([{ trigger: "auto", state: "ok" }]);
    await setBackup({ auto: false });
    await db.query("delete from backups");
    expect((await backups.daily()).toISOString()).toBe("2026-12-08T03:00:00.000Z");
    expect(await allBackups(db)).toEqual([]);
  });

  test("file-system failures are named", () => {
    const withCode = (code: string) => Object.assign(new Error(code), { code });
    expect(backupErrorName(withCode("EACCES"))).toBe("dir_unwritable");
    expect(backupErrorName(withCode("EROFS"))).toBe("dir_unwritable");
    expect(backupErrorName(withCode("ENOSPC"))).toBe("disk_full");
    expect(backupErrorName(new Error("something else"))).toBe("backup_failed");
  });
});
