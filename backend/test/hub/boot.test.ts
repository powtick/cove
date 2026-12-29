// Starting the hub: the start-up configuration, the identity made in its data directory, and a whole start on a
// temporary directory with a real TLS listener (the database is the test one, handed in).
import { describe, expect, test } from "bun:test";
import { rejects } from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodeRecoveryKey, randomRecoveryKey } from "../../src/hub/backup/key-bundle.js";
import { addressesOf, parseConfigFile, parseHostPort, resolveHubConfig } from "../../src/hub/boot/config.js";
import { ensureIdentity } from "../../src/hub/boot/identity.js";
import { hubPaths } from "../../src/hub/boot/layout.js";
import { type HubMachine, startHub } from "../../src/hub/boot/start.js";
import { SCHEMA_RANGE } from "../../src/hub/db/migrations/load.js";
import { runningBackup, startBackup } from "../../src/hub/db/repos/backups.js";
import { insertPlugin } from "../../src/hub/db/repos/plugins.js";
import { insertSettings } from "../../src/hub/db/repos/settings.js";
import { initialSettings } from "../../src/hub/domain/settings.js";
import { DEFAULT_MODULES } from "../../src/ops/modules.js";
import { spkiFingerprint } from "../../src/platform/crypto.js";
import type { SqlDatabase } from "../../src/platform/db.js";
import { listenHub } from "../../src/platform/hub-server.js";
import { type CommandRunner, createBunCommandRunner } from "../../src/platform/process.js";
import { callUnixRpc } from "../../src/platform/unix-rpc.js";
import { createLogger, noopLogger } from "../../src/shared/log.js";
import { otherManifest } from "../contract/plugin-fixture.js";
import { openSchemaDatabase, openTestDatabase } from "../db/database.js";
import { FakePlugins } from "./plugins/fake.js";
import { FakeScheduler } from "./support/fakes.js";

const NOW = Date.parse("2026-12-07T03:00:00.000Z");
const URL = "postgres://hub@db.invalid/cove";
let next = 1;
const newId = () => `0190a8f0-0000-7000-b000-${(next++).toString(16).padStart(12, "0")}`;
const identityDeps = { runner: createBunCommandRunner(), newId, randomBytes: (n: number) => new Uint8Array(n).fill(9) };
const fingerprintOf = (cert: string) => spkiFingerprint(new TextEncoder().encode(cert));

async function tempDirectory(cleanup: AsyncDisposableStack, prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  cleanup.defer(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

/** The test's database, which the hub's stop does not close: the checks after it still use it. */
function keptOpen(db: SqlDatabase): SqlDatabase {
  return {
    query: (text, params) => db.query(text, params),
    script: (text) => db.script(text),
    transaction: (run) => db.transaction(run),
    connection: (run) => db.connection(run),
    close: async () => undefined,
  };
}

describe("start-up configuration", () => {
  test("the command line wins over the environment, the environment over the file, the file over the defaults", () => {
    const out = resolveHubConfig([{ listen: "127.0.0.1:9000" }, { listen: "0.0.0.0:9001", database_url: URL }, { listen: "0.0.0.0:9002", addrs: ["hub.example:9000"] }]);
    expect(out).toEqual({ ok: true, config: { listen: { hostname: "127.0.0.1", port: 9000 }, addrs: ["hub.example:9000"], database_url: URL, modules: DEFAULT_MODULES } });
    expect(resolveHubConfig([{ database_url: URL }])).toMatchObject({ ok: true, config: { listen: { hostname: "0.0.0.0", port: 47600 }, addrs: [] } });
  });

  test("the strongest module list replaces the whole list, including an empty one", () => {
    expect(resolveHubConfig([{ modules: [] }, { database_url: URL, modules: ["push"] }])).toMatchObject({ config: { modules: [] } });
    expect(resolveHubConfig([{ database_url: URL, modules: ["im", "im"] }])).toMatchObject({ config: { modules: ["im"] } });
    expect(resolveHubConfig([{ database_url: URL, modules: ["unknown"] }])).toMatchObject({ ok: false });
    // The name an installation made before the module was built still has.
    expect(resolveHubConfig([{ database_url: URL, modules: ["push", "schedules"] }])).toMatchObject({ config: { modules: ["push", "automations"] } });
    expect(parseConfigFile('{"modules":["schedules"]}')).toEqual({ ok: true, file: { modules: ["automations"] } });
  });

  test("a missing database or a bad address is an error, not a guess", () => {
    expect(resolveHubConfig([{}])).toMatchObject({ ok: false });
    expect(resolveHubConfig([{ database_url: URL, addrs: ["no-port"] }])).toMatchObject({ ok: false });
    expect(resolveHubConfig([{ database_url: URL, listen: "host:70000" }])).toMatchObject({ ok: false });
  });

  test("host:port, with IPv6 in brackets", () => {
    expect(parseHostPort("[::1]:47600")).toEqual({ hostname: "::1", port: 47600 });
    expect(parseHostPort("hub.local:1")).toEqual({ hostname: "hub.local", port: 1 });
    expect(parseHostPort("hub.local")).toBeUndefined();
  });

  test("without configured addresses the hub gives this machine's own, on the port it listens on", () => {
    const config = { modules: DEFAULT_MODULES, listen: { hostname: "0.0.0.0", port: 47600 }, addrs: [], database_url: URL };
    expect(addressesOf(config, ["192.168.1.20", "100.64.0.3"])).toEqual(["192.168.1.20:47600", "100.64.0.3:47600"]);
    expect(addressesOf(config, [])).toEqual(["127.0.0.1:47600"]);
    expect(addressesOf({ ...config, listen: { hostname: "127.0.0.1", port: 47600 } }, ["192.168.1.20"])).toEqual(["127.0.0.1:47600"]);
    expect(addressesOf({ ...config, listen: { hostname: "::", port: 47600 } }, [])).toEqual(["[::1]:47600"]);
    expect(addressesOf({ ...config, addrs: ["hub.example:443"] }, ["192.168.1.20"])).toEqual(["hub.example:443"]);
  });

  test("config.json: absent is empty, unknown keys are left alone, wrong types are refused", () => {
    expect(parseConfigFile(undefined)).toEqual({ ok: true, file: {} });
    expect(parseConfigFile(JSON.stringify({ database_url: URL, later: true }))).toEqual({ ok: true, file: { database_url: URL } });
    expect(parseConfigFile(JSON.stringify({ addrs: "one" }))).toMatchObject({ ok: false });
    expect(parseConfigFile("{")).toMatchObject({ ok: false });
  });
});

describe("identity", () => {
  test("the first start makes it, later starts read it, and a lost certificate comes back with the same key", async () => {
    await using cleanup = new AsyncDisposableStack();
    const dir = await tempDirectory(cleanup, "cove-hub-identity-");
    const paths = hubPaths(dir);
    const first = await ensureIdentity(paths, identityDeps);
    expect((await stat(paths.key)).mode & 0o777).toBe(0o600);
    expect((await stat(paths.masterKey)).mode & 0o777).toBe(0o600);
    const again = await ensureIdentity(paths, identityDeps);
    expect(again).toEqual(first);
    await rm(paths.cert);
    const remade = await ensureIdentity(paths, identityDeps);
    expect(remade.id).toBe(first.id);
    expect(fingerprintOf(remade.cert)).toBe(fingerprintOf(first.cert));
  });
});

describe("a whole start", () => {
  test("creates the schema, recovers a backup the last run left running, serves, runs its jobs, and stops", async () => {
    await using cleanup = new AsyncDisposableStack();
    const harness = cleanup.use(await openTestDatabase());
    const dir = await tempDirectory(cleanup, "cove-hub-start-");
    const machine: HubMachine = {
      clock: { now: () => new Date(NOW) },
      scheduler: new FakeScheduler(() => NOW),
      newId,
      randomBytes: identityDeps.randomBytes,
      runner: identityDeps.runner,
      listen: listenHub,
      openDatabase: () => keptOpen(harness.db),
      readNetworkHosts: () => [],
      fingerprintOf,
      dirWritable: async () => true,
      localOffset: () => 0,
    };
    const config = { modules: DEFAULT_MODULES, listen: { hostname: "127.0.0.1", port: 0 }, addrs: [], database_url: URL };
    const options = { dataDir: dir, config, version: "9.0.0", install: "direct" as const, env: {}, log: noopLogger };

    const first = await startHub(options, machine);
    cleanup.defer(first.stop);
    const adminPath = hubPaths(dir).adminSocket;
    expect(JSON.parse(await callUnixRpc(adminPath, { op: "status", params: {} }))).toMatchObject({ ok: true, value: { hub_id: first.hub.id, setup_done: false, online_nodes: 0 } });
    expect(JSON.parse(await callUnixRpc(adminPath, { op: "status", params: { unexpected: true } }))).toEqual({ ok: false, error: "invalid_params" });
    expect(JSON.parse(await callUnixRpc(adminPath, { op: "release_token", params: { token: "" } }))).toEqual({ ok: false, error: "invalid_params" });
    expect(JSON.parse(await callUnixRpc(adminPath, { op: "release_token", params: { token: "valid-token" } }))).toEqual({ ok: false, error: "internal" });
    await expect(startHub(options, machine)).rejects.toThrow("already in use");
    await startBackup(harness.db, { id: newId(), trigger: "auto", path: join(dir, "backups", "x") }, new Date(NOW));
    await first.stop();
    await expect(stat(adminPath)).rejects.toMatchObject({ code: "ENOENT" });

    const spool = join(dir, ".downloads");
    await mkdir(spool);
    await writeFile(join(spool, "interrupted"), "temporary blob");
    // What older versions left: terminal output, and a backup from before a migration.
    await harness.db.query("insert into abp_term (session, seq, entry) values ('s', 1, '{}')");
    const outdated = join(hubPaths(dir).backups, "20261101T030000Z-old");
    await mkdir(outdated, { recursive: true });
    await writeFile(join(outdated, "manifest.json"), JSON.stringify({ started_at: "2026-11-01T03:00:00.000Z", trigger: "pre_upgrade" }));
    await harness.db.query("update jobs set run_at = $1", [new Date(NOW).toISOString()]);
    const hub = await startHub(options, machine);
    cleanup.defer(hub.stop);
    await expect(stat(spool)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await runningBackup(harness.db)).toBeUndefined();
    expect(hub.hub).toMatchObject({ id: (await readFile(hubPaths(dir).hubId, "utf8")).trim(), addrs: [`127.0.0.1:${hub.port}`] });
    const health = await fetch(`https://127.0.0.1:${hub.port}/healthz`, { tls: { rejectUnauthorized: false } });
    expect(await health.json()).toEqual({ status: "ok" });
    const info = await (await fetch(`https://127.0.0.1:${hub.port}/auth/info`, { tls: { rejectUnauthorized: false } })).json();
    expect(info).toMatchObject({ hub_id: hub.hub.id, setup_done: false });
    // The cleanups ran once already and wait for their next turn; no daily backup before the domain is set up.
    await hub.jobs.idle();
    expect((await harness.db.query("select seq from abp_term")).rows).toEqual([]);
    await expect(stat(outdated)).rejects.toMatchObject({ code: "ENOENT" });
    const jobs = await harness.db.query("select kind, run_at > $1 as later from jobs order by kind", [new Date(NOW).toISOString()]);
    expect(jobs.rows).toEqual(
      [
        "cleanup_audit",
        "cleanup_inbox",
        "cleanup_migration_backups",
        "cleanup_notifications",
        "cleanup_requests",
        "cleanup_task_runs",
        "cleanup_terminal_log",
        "cleanup_tokens",
        "cleanup_uploads",
      ].map((kind) => ({
        kind,
        later: true,
      })),
    );
  });
});

describe("schema migration at start-up", () => {
  test("startup logs preserve migration error codes without exposing database diagnostics", () => {
    const lines: string[] = [];
    const log = createLogger({ now: () => NOW, write: (line) => lines.push(line) });
    for (const error of ["db_busy", "schema_failed", "schema_backup_failed", "migration_tampered", "schema_too_new"]) {
      log.error("hub_start_failed", { error, detail: "private diagnostic" });
      expect(JSON.parse(lines.pop() ?? "{}")).toMatchObject({ error, detail: "[redacted]" });
    }
  });

  const oldFingerprint = "an older build";
  const config = { modules: DEFAULT_MODULES, listen: { hostname: "127.0.0.1", port: 0 }, addrs: [], database_url: URL };
  let randomSeed = 0;
  function machine(db: SqlDatabase, runner: CommandRunner): HubMachine {
    return {
      clock: { now: () => new Date(NOW) },
      scheduler: new FakeScheduler(() => NOW),
      newId,
      randomBytes: (n) => new Uint8Array(n).fill(++randomSeed % 256),
      runner,
      listen: listenHub,
      openDatabase: () => keptOpen(db),
      readNetworkHosts: () => [],
      fingerprintOf,
      dirWritable: async () => true,
      localOffset: () => 0,
    };
  }
  const options = (dir: string, log: ReturnType<typeof createLogger>) => ({ dataDir: dir, config, version: "9.0.0", install: "direct" as const, env: {}, log });
  const real = createBunCommandRunner();
  const dumping: CommandRunner = {
    async exec(program, args, options) {
      if (program !== "pg_dump") return real.exec(program, args, options);
      const file = args[args.indexOf("--file") + 1];
      if (file === undefined) return { exitCode: 1, stdout: "", stderr: "no --file" };
      await writeFile(file, "DUMP");
      return { exitCode: 0, stdout: "", stderr: "" };
    },
  };

  async function oldSchema(cleanup: AsyncDisposableStack): Promise<SqlDatabase> {
    const { db } = cleanup.use(await openSchemaDatabase());
    await db.script("drop table schema_migrations; create table schema_state (fingerprint text not null)");
    await db.query("insert into schema_state values ($1)", [oldFingerprint]);
    return db;
  }

  async function setDomainUp(dir: string, db: SqlDatabase): Promise<void> {
    const paths = hubPaths(dir);
    await writeFile(paths.recoveryKey, encodeRecoveryKey(randomRecoveryKey(new Uint8Array(32).fill(4))), { mode: 0o600 });
    await db.transaction((tx) => insertSettings(tx, initialSettings({ name: "Home", backup_path: paths.backups, recovery: "random" }), new Date(NOW)));
  }

  test("before setup the automatic backup still preserves the database without a recovery key", async () => {
    await using cleanup = new AsyncDisposableStack();
    const db = await oldSchema(cleanup);
    const dir = await tempDirectory(cleanup, "cove-hub-rebuild-");
    const lines: string[] = [];
    const log = createLogger({ now: () => NOW, write: (line) => lines.push(line) });

    const hub = await startHub(options(dir, log), machine(db, dumping));
    cleanup.defer(hub.stop);
    const rebuilt = lines.map((line) => JSON.parse(line)).find((line) => line.event === "schema_migrated" && line.transition === "rebuilt");
    expect(rebuilt).toBeDefined();
    expect(await readFile(join(rebuilt.backup, "db.dump"), "utf8")).toBe("DUMP");
    expect(await readdir(rebuilt.backup)).not.toContain("keys.bundle");
    expect(JSON.parse(await readFile(join(rebuilt.backup, "manifest.json"), "utf8"))).toMatchObject({ before_setup: true, schema_fingerprint: oldFingerprint });
  });

  test("a database with a domain is backed up before its older schema is rebuilt; the manifest names the old fingerprint", async () => {
    await using cleanup = new AsyncDisposableStack();
    const db = await oldSchema(cleanup);
    const dir = await tempDirectory(cleanup, "cove-hub-rebuild-");
    const lines: string[] = [];
    const log = createLogger({ now: () => NOW, write: (line) => lines.push(line) });
    await setDomainUp(dir, db);

    const hub = await startHub(options(dir, log), machine(db, dumping));
    cleanup.defer(hub.stop);
    const rebuilt = lines.map((line) => JSON.parse(line)).find((line) => line.event === "schema_migrated" && line.transition === "rebuilt");
    expect(rebuilt).toBeDefined();
    expect(rebuilt.backup).toBeString();
    const manifest = JSON.parse(await readFile(join(rebuilt.backup, "manifest.json"), "utf8"));
    expect(manifest).toMatchObject({ format: 1, schema_fingerprint: oldFingerprint });
    expect(await readFile(join(rebuilt.backup, "db.dump"), "utf8")).toBe("DUMP");
  });

  test("a trial keeps admin status busy until readiness and skips pg_dump for a current ledger", async () => {
    await using cleanup = new AsyncDisposableStack();
    const { db } = cleanup.use(await openSchemaDatabase());
    const dir = await tempDirectory(cleanup, "cove-hub-current-");
    const events: string[] = [];
    const runner: CommandRunner = {
      exec(program, args, opts) {
        if (program === "pg_dump") events.push(program);
        return dumping.exec(program, args, opts);
      },
    };
    const hub = await startHub(
      {
        ...options(dir, noopLogger),
        trial: true,
        reportPreparation: (phase) => events.push(phase),
        confirmHealthy: async (version) => {
          const reply = await callUnixRpc(hubPaths(dir).adminSocket, { op: "status", params: {} });
          expect(JSON.parse(reply)).toEqual({ ok: false, error: "db_busy" });
          events.push(version);
        },
      },
      machine(db, runner),
    );
    cleanup.defer(hub.stop);
    expect(events).toEqual(["preparing", "prepared", hub.hub.version]);
    expect(JSON.parse(await callUnixRpc(hub.paths.adminSocket, { op: "status", params: {} })).ok).toBe(true);
  });

  test("a trial starts plugins with the program that takes its place", async () => {
    await using cleanup = new AsyncDisposableStack();
    const { db } = cleanup.use(await openSchemaDatabase());
    const dir = await tempDirectory(cleanup, "cove-hub-trial-plugins-");
    await insertPlugin(db, { id: newId(), library: null, key: "other", folder: "kept", manifest: otherManifest, icon: null }, new Date(NOW));
    const plugins = new FakePlugins();
    const started = Promise.withResolvers<string>();
    let healthy = false;
    const hub = await startHub(
      {
        ...options(dir, noopLogger),
        trial: true,
        confirmHealthy: async () => {
          healthy = true;
        },
      },
      {
        ...machine(db, real),
        releaseHttp: async () => new Response(),
        execPath: join(dir, "bin", "trial", "cove"),
        spawnChild: (spec, events) => {
          started.resolve(healthy ? spec.program : "started too early");
          return plugins.spawn(spec, events);
        },
      },
    );
    cleanup.defer(hub.stop);
    expect(await started.promise).toBe(join(dir, "bin", "cove"));
  });

  test("a trial refuses a destructive transition and a hub outside its range refuses to start", async () => {
    await using cleanup = new AsyncDisposableStack();
    const db = await oldSchema(cleanup);
    const dir = await tempDirectory(cleanup, "cove-hub-trial-");
    const opts = { ...options(dir, noopLogger), trial: true };
    await rejects(() => startHub(opts, machine(db, dumping)), /schema_failed/);
    expect((await db.query("select fingerprint from schema_state")).rows).toEqual([{ fingerprint: oldFingerprint }]);
    const newer = cleanup.use(await openSchemaDatabase());
    await newer.db.query("insert into schema_migrations values ($2, 'later', $1)", [new Date(NOW).toISOString(), SCHEMA_RANGE.max + 1]);
    await rejects(() => startHub(opts, machine(newer.db, dumping)), /schema_too_new/);
    expect(await readdir(join(dir, "backups")).catch(() => [])).toEqual([]);
  });

  test("a failed backup stops the hub and leaves the old schema as it was", async () => {
    await using cleanup = new AsyncDisposableStack();
    const db = await oldSchema(cleanup);
    const dir = await tempDirectory(cleanup, "cove-hub-rebuild-");
    const lines: string[] = [];
    const log = createLogger({ now: () => NOW, write: (line) => lines.push(line) });
    await setDomainUp(dir, db);
    const failing: CommandRunner = {
      exec: async (program, args, options) => (program === "pg_dump" ? { exitCode: 1, stdout: "", stderr: "no space left on device" } : real.exec(program, args, options)),
    };

    // On Bun the promise matcher can delay socket I/O while it waits for this rejection.
    await rejects(async () => cleanup.adopt(await startHub(options(dir, log), machine(db, failing)), (hub) => hub.stop()), /schema_backup_failed/);
    const state = await db.query("select fingerprint from schema_state");
    expect(state.rows).toEqual([{ fingerprint: oldFingerprint }]);
  });
});
