// The job runner over `jobs` on a real (in-process) database, with the clock and timers moved by the test: due rows
// run, recurring ones come back, failures back off and give up at their deadline, other hubs' kinds are left
// alone; and what the M1 jobs delete.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";

import { PostgresAbpStore } from "../../src/hub/db/abp-store/store.js";
import { startBackup } from "../../src/hub/db/repos/backups.js";
import { getJobByKey, insertJob, type JobRow } from "../../src/hub/db/repos/jobs.js";
import { insertToken } from "../../src/hub/db/repos/tokens.js";
import { ensureDailyBackup, ensureRecurringJobs, jobHandlers } from "../../src/hub/jobs/handlers.js";
import { JOB_KINDS, type JobKind, RETRY, retryAfter, SINGLE_KEY } from "../../src/hub/jobs/kinds.js";
import { type JobHandler, type JobHandlers, type JobOutcome, JobRunner } from "../../src/hub/jobs/runner.js";
import { AUDIT_KEEP_DAYS, CLEANUP_BATCH, CLEANUP_INTERVAL_MS, FAILED_JOB_KEEP_MS, JOB_RETRY_FIRST_MS } from "../../src/shared/constants.js";
import { now, standard } from "../contract/fixtures.js";
import { seedHub } from "../contract/hub-fixture.js";
import { openSchemaDatabase, type TestDatabase } from "../db/database.js";
import { FakeScheduler } from "./support/fakes.js";

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
const START = Date.parse(now);

const cleanup = new AsyncDisposableStack();
let harness: TestDatabase;
let clockMs = START;
let nextId = 1;
const clock = { now: () => new Date(clockMs) };
const newId = (): string => `0190a8f0-0000-7000-b000-${(nextId++).toString(16).padStart(12, "0")}`;
let scheduler: FakeScheduler;
let errors: string[];

beforeAll(async () => {
  harness = cleanup.use(await openSchemaDatabase());
});

afterAll(() => cleanup.disposeAsync());

beforeEach(async () => {
  await harness.db.query("delete from jobs");
  clockMs = START;
  scheduler = new FakeScheduler(() => clockMs);
  errors = [];
});

/** Handlers that record what ran; each kind's behaviour can be replaced. */
function recording(overrides: Partial<Record<JobKind, JobHandler>> = {}): { readonly handlers: JobHandlers; readonly ran: string[] } {
  const ran: string[] = [];
  const later: JobHandler = async (job) => {
    ran.push(job.kind);
    return { kind: "again", at: new Date(clockMs + CLEANUP_INTERVAL_MS) };
  };
  const handlers: JobHandlers = {
    backup_daily: overrides.backup_daily ?? later,
    cleanup_uploads: overrides.cleanup_uploads ?? later,
    cleanup_requests: overrides.cleanup_requests ?? later,
    cleanup_tokens: overrides.cleanup_tokens ?? later,
    cleanup_audit: overrides.cleanup_audit ?? later,
    cleanup_terminal_log: overrides.cleanup_terminal_log ?? later,
    cleanup_migration_backups: overrides.cleanup_migration_backups ?? later,
  };
  return { handlers, ran };
}

function runner(handlers: JobHandlers): JobRunner {
  return new JobRunner({ db: harness.db, clock, scheduler, handlers, onError: (task) => errors.push(task) });
}

/** Moves the clock and lets the timers that came due, and the passes they started, run. */
async function advance(r: JobRunner, ms: number): Promise<void> {
  clockMs += ms;
  scheduler.runDue();
  await r.idle();
}

async function job(kind: JobKind): Promise<JobRow | undefined> {
  return getJobByKey(harness.db, kind, SINGLE_KEY);
}

async function add(kind: JobKind, at: number, deadline?: number): Promise<void> {
  const row = { id: newId(), kind, dedupe_key: SINGLE_KEY, params: {}, run_at: new Date(at), ...(deadline === undefined ? {} : { deadline_at: new Date(deadline) }) };
  await insertJob(harness.db, row, clock.now());
}

describe("the runner", () => {
  test("runs what is due, moves recurring rows to their next run, and wakes for the earliest", async () => {
    await add(JOB_KINDS.cleanup_requests, START);
    await add(JOB_KINDS.backup_daily, START + 10 * MINUTE_MS);
    const { handlers, ran } = recording();
    const r = runner(handlers);
    r.wake();
    await r.idle();
    expect(ran).toEqual(["cleanup_requests"]);
    expect((await job("cleanup_requests"))?.run_at).toBe(new Date(START + CLEANUP_INTERVAL_MS).toISOString());
    await advance(r, 10 * MINUTE_MS - 1);
    expect(ran).toEqual(["cleanup_requests"]);
    await advance(r, 1);
    expect(ran).toEqual(["cleanup_requests", "backup_daily"]);
    await r.stop();
  });

  test("a failure keeps its error name and backs off, doubling; the next success clears it", async () => {
    await add(JOB_KINDS.cleanup_tokens, START);
    let failing = true;
    const { handlers } = recording({
      cleanup_tokens: async () => {
        if (failing) throw Object.assign(new Error("full"), { name: "disk_full" });
        return { kind: "again", at: new Date(clockMs + CLEANUP_INTERVAL_MS) };
      },
    });
    const r = runner(handlers);
    r.wake();
    await r.idle();
    expect(await job("cleanup_tokens")).toMatchObject({ attempts: 1, last_error: "disk_full", run_at: new Date(START + JOB_RETRY_FIRST_MS).toISOString() });
    await advance(r, JOB_RETRY_FIRST_MS);
    expect(await job("cleanup_tokens")).toMatchObject({ attempts: 2, run_at: new Date(START + 3 * JOB_RETRY_FIRST_MS).toISOString() });
    failing = false;
    await advance(r, 2 * JOB_RETRY_FIRST_MS);
    expect(await job("cleanup_tokens")).toMatchObject({ attempts: 0, last_error: null, state: "pending" });
    expect(errors).toEqual(["job cleanup_tokens", "job cleanup_tokens"]);
    await r.stop();
  });

  test("a row past its deadline gives up, stays for diagnostics, then goes", async () => {
    await add(JOB_KINDS.cleanup_audit, START, START + JOB_RETRY_FIRST_MS / 2);
    const { handlers } = recording({
      cleanup_audit: async () => {
        throw new Error("no");
      },
    });
    const r = runner(handlers);
    r.wake();
    await r.idle();
    expect(await job("cleanup_audit")).toMatchObject({ state: "failed", attempts: 1, last_error: "internal" });
    await advance(r, FAILED_JOB_KEEP_MS + 1);
    expect(await job("cleanup_audit")).toBeUndefined();
    await r.stop();
  });

  test("a row moved to now runs again on the next pass, not in a loop", async () => {
    await add(JOB_KINDS.cleanup_uploads, START);
    let runs = 0;
    const { handlers } = recording({
      cleanup_uploads: async () => {
        runs++;
        return { kind: "again", at: runs < 3 ? new Date(clockMs) : new Date(clockMs + CLEANUP_INTERVAL_MS) };
      },
    });
    const r = runner(handlers);
    r.wake();
    await r.idle();
    expect(runs).toBe(1);
    await advance(r, 0);
    await advance(r, 0);
    expect(runs).toBe(3);
    await advance(r, 0);
    expect(runs).toBe(3);
    await r.stop();
  });

  test("maintenance leaves the job kinds other owners run alone", async () => {
    await add("push_send", START);
    await add("update_round", START);
    const round = await job("update_round");
    const { handlers, ran } = recording();
    const r = runner(handlers);
    r.wake();
    await r.idle();
    expect(ran).toEqual([]);
    expect(await job("push_send")).toMatchObject({ state: "pending", attempts: 0 });
    expect(await job("update_round")).toEqual(round);
    await r.stop();
  });

  test("without a domain there is no backup_daily row yet", async () => {
    await ensureRecurringJobs({ db: harness.db, clock, newId, localOffset: () => 0 });
    expect(await job("cleanup_uploads")).toMatchObject({ state: "pending", run_at: now });
    expect(await job("backup_daily")).toBeUndefined();
  });

  test("retry rules: recurring kinds never give up; a deadline ends the retries", () => {
    expect(retryAfter(RETRY.backup_daily, 50, 0, null)).toEqual({ give_up: false, at_ms: RETRY.backup_daily.max_ms });
    expect(retryAfter({ first_ms: 10, max_ms: 100, attempts: 3 }, 3, 0, null)).toEqual({ give_up: true });
    expect(retryAfter({ first_ms: 10, max_ms: 100 }, 2, 0, 20)).toEqual({ give_up: true });
    expect(retryAfter({ first_ms: 10, max_ms: 100 }, 2, 0, 21)).toEqual({ give_up: false, at_ms: 20 });
  });
});

describe("the M1 jobs", () => {
  beforeAll(async () => {
    await seedHub(harness.db, standard);
  });

  const real = (overrides: { daily?: () => Promise<Date>; pruneMigrations?: () => Promise<void>; cleanup?: () => Promise<{ uploads: number; files: number }> } = {}) =>
    jobHandlers({
      db: harness.db,
      clock,
      backups: { daily: overrides.daily ?? (async () => new Date(clockMs + DAY_MS)), pruneMigrations: overrides.pruneMigrations ?? (async () => undefined) },
      uploads: { cleanup: overrides.cleanup ?? (async () => ({ uploads: 0, files: 0 })) },
    });
  const row = (kind: JobKind): JobRow => ({
    id: "x",
    kind,
    dedupe_key: SINGLE_KEY,
    params: {},
    run_at: now,
    deadline_at: null,
    attempts: 0,
    last_error: null,
    state: "pending",
    created_at: now,
    updated_at: now,
  });

  test("the cleanups' rows exist from the start; backup_daily's once the domain is set up, at the next 3 a.m.", async () => {
    await harness.db.query("delete from jobs");
    await ensureRecurringJobs({ db: harness.db, clock, newId, localOffset: () => 0 });
    const kinds = (await harness.db.query("select kind from jobs order by kind")).rows.map((r) => r.kind);
    expect(kinds).toEqual(["backup_daily", "cleanup_audit", "cleanup_migration_backups", "cleanup_requests", "cleanup_terminal_log", "cleanup_tokens", "cleanup_uploads"]);
    const daily = await job("backup_daily");
    expect(new Date(daily?.run_at ?? "").getUTCHours()).toBe(3);
    expect(await ensureDailyBackup({ db: harness.db, clock, newId, localOffset: () => 0 })).toBe(false);
  });

  test("backup_daily comes back when the backup service says", async () => {
    const at = new Date(START + 5 * DAY_MS);
    expect(await real({ daily: async () => at }).backup_daily(row("backup_daily"))).toEqual({ kind: "again", at });
  });

  test("cleanup_uploads waits while a backup runs, and runs again at once while its batches come back full", async () => {
    let cleaned = 0;
    const handlers = real({
      cleanup: async () => {
        cleaned++;
        return { uploads: CLEANUP_BATCH, files: 0 };
      },
    });
    expect(await handlers.cleanup_uploads(row("cleanup_uploads"))).toEqual({ kind: "again", at: new Date(clockMs) });
    await startBackup(harness.db, { id: "backup-running", trigger: "auto", path: "memory/running" }, clock.now());
    expect(await handlers.cleanup_uploads(row("cleanup_uploads"))).toEqual({ kind: "again", at: new Date(clockMs + CLEANUP_INTERVAL_MS) });
    expect(cleaned).toBe(1);
    await harness.db.query("delete from backups where id = 'backup-running'");
  });

  test("cleanup_terminal_log empties the terminal log and nothing else, but not while a backup runs", async () => {
    const store = new PostgresAbpStore(harness.db);
    const session = "terminal-log";
    await store.appendTerm(session, { seq: 1, at_ms: 1, kind: "output", bytes: new Uint8Array([1]) });
    await store.appendRaw(session, { seq: 1, channel: "hook", observed_at: now, data: { text: "{}" }, term_seq: 1 });
    const later: JobOutcome = { kind: "again", at: new Date(clockMs + CLEANUP_INTERVAL_MS) };
    const run = () => real().cleanup_terminal_log(row("cleanup_terminal_log"));

    await startBackup(harness.db, { id: "backup-running", trigger: "auto", path: "memory/running" }, clock.now());
    expect(await run()).toEqual(later);
    expect(await store.readTerm(session)).toHaveLength(1);
    await harness.db.query("delete from backups where id = 'backup-running'");

    expect(await run()).toEqual(later);
    expect(await store.readTerm(session)).toEqual([]);
    expect(await store.readRaw(session)).toHaveLength(1);
    expect(await run()).toEqual(later);
    // A node that has not been updated goes on where it was.
    await store.appendTerm(session, { seq: 2, at_ms: 2, kind: "output", bytes: new Uint8Array([2]) });
    expect((await store.head(session)).term_seq).toBe(2);
    expect(await run()).toEqual(later);
    expect((await store.head(session)).term_seq).toBe(0);
  });

  test("cleanup_migration_backups looks again after the interval", async () => {
    let pruned = 0;
    const handlers = real({
      pruneMigrations: async () => {
        pruned++;
      },
    });
    expect(await handlers.cleanup_migration_backups(row("cleanup_migration_backups"))).toEqual({ kind: "again", at: new Date(clockMs + CLEANUP_INTERVAL_MS) });
    expect(pruned).toBe(1);
  });

  test("cleanup_requests, cleanup_tokens and cleanup_audit delete only what is past its time", async () => {
    const at = (ms: number): string => new Date(ms).toISOString();
    for (const [id, expires] of [
      ["expired", START - 1],
      ["kept", START + 1],
    ] as const) {
      await harness.db.query("insert into requests (scope, request_id, op, params_hash, state, expires_at, created_at, updated_at) values ('jobs-test', $1, 'x', '\\x00', 'done', $2, $3, $3)", [
        id,
        at(expires),
        now,
      ]);
      await insertToken(harness.db, { id: `token-${id}`, kind: "node_join", secret_hash: new TextEncoder().encode(id), expires_at: new Date(expires) }, clock.now());
    }
    const keep = AUDIT_KEEP_DAYS * DAY_MS;
    for (const [id, when] of [
      ["audit-old", START - keep - 1],
      ["audit-new", START - keep + 1],
    ] as const) {
      await harness.db.query("insert into audit_log (id, at, actor, op, outcome) values ($1, $2, '{}'::jsonb, 'x', 'ok')", [id, at(when)]);
    }
    const handlers = real();
    const later: JobOutcome = { kind: "again", at: new Date(clockMs + CLEANUP_INTERVAL_MS) };
    expect(await handlers.cleanup_requests(row("cleanup_requests"))).toEqual(later);
    expect(await handlers.cleanup_tokens(row("cleanup_tokens"))).toEqual(later);
    expect(await handlers.cleanup_audit(row("cleanup_audit"))).toEqual(later);
    const left = async (sql: string): Promise<unknown[]> => (await harness.db.query(sql)).rows.map((r) => Object.values(r)[0]);
    expect(await left("select request_id from requests where scope = 'jobs-test'")).toEqual(["kept"]);
    expect(await left("select id from one_time_tokens where id like 'token-%'")).toEqual(["token-kept"]);
    expect(await left("select id from audit_log where id like 'audit-%'")).toEqual(["audit-new"]);
  });
});
