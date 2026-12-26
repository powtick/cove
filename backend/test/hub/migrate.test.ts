// `cove hub migrate`, from both sides: the running hub starts the new program, the new program reports in one line.
import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runHubCommand } from "../../src/hub/boot/command.js";
import { hubPaths } from "../../src/hub/boot/layout.js";
import { migrateBesideHub, runMigration } from "../../src/hub/boot/migrate.js";
import type { HubMachine } from "../../src/hub/boot/start.js";
import { loadSchemaFiles, SCHEMA_RANGE } from "../../src/hub/db/migrations/load.js";
import { type CommandOptions, type CommandResult, createBunCommandRunner } from "../../src/platform/process.js";
import { HUB_UPDATE_MIGRATION_MS } from "../../src/shared/constants.js";
import { createLogger } from "../../src/shared/log.js";
import { openSchemaDatabase } from "../db/database.js";
import { FakeScheduler } from "./support/fakes.js";

const URL = "postgres://hub:secret@db.invalid/cove";

async function run(done: Partial<CommandResult>) {
  const calls: { program: string; args: readonly string[]; options: CommandOptions | undefined }[] = [];
  const lines: string[] = [];
  const result = await runMigration("/data/bin/.staging-1/cove", {
    dataDir: "/data",
    databaseUrl: URL,
    env: { PATH: "/bin", COVE_DATABASE_URL: "postgres://other" },
    runner: {
      exec: async (program, args, options) => {
        calls.push({ program, args, options });
        return { exitCode: 0, stdout: "", stderr: "", ...done };
      },
    },
    log: createLogger({ now: () => 0, write: (line) => lines.push(line) }),
    signal: new AbortController().signal,
  });
  return { result, calls, log: lines.join("\n") };
}

// The next three tests hold the agreement between two versions. Any later version can follow a released one, so a change
// that needs one of them edited breaks updates from it.
test("the running hub starts the new program with its data directory and the newest schema it can read, and no password in the arguments", async () => {
  const { result, calls, log } = await run({ stdout: 'something else\n{"ok":true,"applied":[6],"backup":"/data/backups/x","added_later":1}\n' });
  expect(result).toEqual({ ok: true });
  expect(calls).toMatchObject([
    {
      program: "/data/bin/.staging-1/cove",
      args: ["hub", "migrate", "--data", "/data", "--readable", String(SCHEMA_RANGE.max)],
      options: { env: { PATH: "/bin", COVE_DATABASE_URL: URL }, timeoutMs: HUB_UPDATE_MIGRATION_MS },
    },
  ]);
  expect(JSON.parse(log)).toMatchObject({ event: "schema_migrated", online: true, applied: [6], backup: "/data/backups/x" });
});

test("a refusal keeps its name, and anything else that goes wrong is a failure without the program's own words", async () => {
  expect((await run({ exitCode: 1, stdout: '{"ok":false,"error":"schema_backup_failed"}\n' })).result).toEqual({ ok: false, error: "schema_backup_failed" });
  const slow = await run({ exitCode: 137, timedOut: true });
  expect(slow.result).toEqual({ ok: false, error: "migration_timed_out" });
  expect(JSON.parse(slow.log)).toMatchObject({ event: "online_migration_failed", error: "migration_timed_out", exit_code: 137 });
  const crashed = await run({ exitCode: 1, stdout: "no JSON", stderr: `cannot reach ${URL}` });
  expect(crashed.result).toEqual({ ok: false, error: "migration_failed" });
  expect(JSON.parse(crashed.log)).toMatchObject({ error: "migration_failed", exit_code: 1 });
  expect(crashed.log).not.toContain("secret");
  expect((await run({ exitCode: 1, stdout: `{"ok":false,"error":"cannot reach ${URL}"}` })).result).toEqual({ ok: false, error: "migration_failed" });
  expect((await run({ stdout: '{"ok":true,"applied":[]}' })).log).toBe("");
});

test("the new program reports what it applied, and leaves the database alone when there is nothing to do", async () => {
  await using cleanup = new AsyncDisposableStack();
  const { db } = cleanup.use(await openSchemaDatabase());
  const dir = await mkdtemp(join(tmpdir(), "cove-hub-migrate-"));
  cleanup.defer(() => rm(dir, { recursive: true, force: true }));
  await writeFile(hubPaths(dir).hubId, "hub-1\n");
  let closed = 0;
  const machine: HubMachine = {
    clock: { now: () => new Date("2026-12-26T18:49:00Z") },
    scheduler: new FakeScheduler(() => 0),
    newId: () => "id",
    randomBytes: (n) => new Uint8Array(n),
    runner: { exec: () => Promise.reject(new Error("nothing to run")) },
    listen: () => {
      throw new Error("the port belongs to the running hub");
    },
    openDatabase: () => ({
      query: (text, params) => db.query(text, params),
      script: (text) => db.script(text),
      transaction: (work) => db.transaction(work),
      connection: (work) => db.connection(work),
      close: async () => {
        closed++;
      },
    }),
    readNetworkHosts: () => [],
    fingerprintOf: () => "",
    dirWritable: async () => true,
    localOffset: () => 0,
  };
  const options = { paths: hubPaths(dir), databaseUrl: URL, version: "9.0.0", readable: SCHEMA_RANGE.max, env: {} };
  expect(await migrateBesideHub(options, machine)).toEqual({ ok: true, applied: [] });
  // The migration is known to be there but was not recorded: applying it again fails, and the report says so.
  await db.query("delete from schema_migrations where version = $1", [loadSchemaFiles().length]);
  expect(await migrateBesideHub(options, machine)).toEqual({ ok: false, error: "schema_failed" });
  expect(closed).toBe(2);
});

test("the command takes exactly the two flags", async () => {
  const out: string[] = [];
  const control = { version: "9.0.0", out: (text: string) => out.push(text), err: () => undefined, isTTY: false, stopRequested: Promise.withResolvers<void>().promise };
  const env = { home: "/nowhere", values: {}, inherited: {} };
  for (const args of [[], ["--data", "/nowhere"], ["--data", "/nowhere", "--readable", "six"], ["--data", "/nowhere", "--readable", "6", "--extra"]])
    expect(await runHubCommand(["migrate", ...args], env, control)).toBe(2);
  expect(out).toEqual([]);
  expect(await runHubCommand(["migrate", "--data", "/nowhere", "--readable", "6"], env, control)).toBe(1);
  expect(out).toEqual(['{"ok":false,"error":"invalid_config"}\n']);
});

test("a hub that stops kills the program it is waiting for", async () => {
  const stopping = new AbortController();
  const waiting = createBunCommandRunner().exec("/usr/bin/tail", ["-f", "/dev/null"], { signal: stopping.signal });
  stopping.abort();
  const killed = await waiting;
  expect(killed.notFound).toBeUndefined();
  expect(killed.exitCode).toBe(137);
});
