// `cove hub migrate`: the hub that is about to be replaced runs this on the new program, and goes on serving meanwhile
// (docs/architecture/deployment.md “Install, upgrade and uninstall”). The two programs are different versions, and any
// later version can follow this one, so what passes between them is fixed: these two flags in, one JSON line out as
// `ReportSchema` reads it. A later version may only add optional fields to the line.
import { readFile } from "node:fs/promises";
import * as z from "zod";
import type { CommandRunner } from "../../platform/process.js";
import { HUB_UPDATE_MIGRATION_MS } from "../../shared/constants.js";
import type { Logger } from "../../shared/log.js";
import { loadSchemaFiles, SCHEMA_RANGE } from "../db/migrations/load.js";
import { migrateOnline } from "../db/online.js";
import { makeBackups } from "./backups.js";
import type { HubPaths } from "./layout.js";
import type { HubMachine } from "./start.js";

const ReportSchema = z.union([
  z.object({ ok: z.literal(true), applied: z.array(z.number()), backup: z.string().optional() }),
  z.object({ ok: z.literal(false), error: z.string().regex(/^[a-z_]{1,64}$/) }),
]);
type Report = z.infer<typeof ReportSchema>;

/** The new program's side. */
export async function migrateBesideHub(
  options: { readonly paths: HubPaths; readonly databaseUrl: string; readonly version: string; readonly readable: number; readonly env: Readonly<Record<string, string>> },
  machine: HubMachine,
): Promise<Report> {
  const { paths, databaseUrl, version, readable, env } = options;
  const id = (await readFile(paths.hubId, "utf8")).trim();
  const db = machine.openDatabase(databaseUrl);
  try {
    const backups = makeBackups({ paths, machine, db, hub: { id, version }, databaseUrl, env, onChanged: () => undefined, onError: () => undefined });
    const result = await migrateOnline(db, {
      files: loadSchemaFiles(),
      clock: machine.clock,
      readable,
      backup: (recorded, hasDomain) => backups.backupBesideHub(recorded, hasDomain),
      pause: (ms) => new Promise((resolve) => machine.scheduler.scheduleOnce(resolve, ms)),
    });
    if (!result) return { ok: true, applied: [] };
    if (!result.ok) return { ok: false, error: result.refusal.error };
    const { applied, backup } = result.report;
    return { ok: true, applied: [...applied], ...(backup !== undefined && { backup }) };
  } finally {
    await db.close();
  }
}

/** The running hub's side: `program` is the new version, not yet in its place. */
export async function runMigration(
  program: string,
  options: {
    readonly dataDir: string;
    readonly databaseUrl: string;
    readonly env: Readonly<Record<string, string>>;
    readonly runner: CommandRunner;
    readonly log: Logger;
    readonly signal: AbortSignal;
  },
): Promise<{ readonly ok: true } | { readonly ok: false; readonly error: string }> {
  const { dataDir, databaseUrl, env, runner, log, signal } = options;
  // The address holds the database password: it goes into the environment, where no process list shows it.
  const done = await runner.exec(program, ["hub", "migrate", "--data", dataDir, "--readable", String(SCHEMA_RANGE.max)], {
    env: { ...env, COVE_DATABASE_URL: databaseUrl },
    timeoutMs: HUB_UPDATE_MIGRATION_MS,
    signal,
  });
  const report = readReport(done.stdout);
  if (!report?.ok) {
    const error = report?.error ?? (done.timedOut ? "migration_timed_out" : "migration_failed");
    log.error("online_migration_failed", { error, exit_code: done.exitCode });
    return { ok: false, error };
  }
  if (report.applied.length > 0) log.info("schema_migrated", { online: true, applied: report.applied, backup: report.backup });
  return { ok: true };
}

function readReport(stdout: string): Report | undefined {
  try {
    return ReportSchema.safeParse(JSON.parse(stdout.trim().split("\n").at(-1) ?? "")).data;
  } catch {
    return undefined;
  }
}
