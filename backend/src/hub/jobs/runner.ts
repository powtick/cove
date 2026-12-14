// The hub's one background worker over `jobs` (docs/architecture/storage.md “Hub to-do table”): one timer, for the
// earliest pending row; due rows taken in small batches; each row's handler run, then the row deleted (done),
// moved to its next run (recurring), retried after the kind's backoff, or marked failed. Passes never overlap; a
// wake during a pass makes one more pass after it. After a restart it carries on with whatever the table holds.
import type { Scheduler, TimerHandle } from "../../platform/clock.js";
import type { SqlDatabase } from "../../platform/db.js";
import type { Clock } from "../../shared/clock.js";
import { FAILED_JOB_KEEP_MS, JOB_BATCH, JOB_MAX_SLEEP_MS, JOB_RETRY_FIRST_MS } from "../../shared/constants.js";
import { deleteFailedJobs, deleteJob, dueJobs, failJob, type JobRow, nextJobAt, rescheduleJob, retryJob } from "../db/repos/jobs.js";
import { type HandledKind, JOB_KINDS, RETRY, type RecurringKind, retryAfter } from "./kinds.js";

/** `done`: delete the row. `again`: keep it, due at `at` (recurring jobs, and a cleanup that has more to do). */
export type JobOutcome = { readonly kind: "done" } | { readonly kind: "again"; readonly at: Date };

/** Runs one row. Throwing is a failure the kind's retry rule handles; running a row twice must be harmless. */
export type JobHandler = (job: JobRow) => Promise<JobOutcome>;

export type JobHandlers = Readonly<Record<RecurringKind, JobHandler>>;

export interface JobRunnerDeps {
  readonly db: SqlDatabase;
  readonly clock: Clock;
  readonly scheduler: Scheduler;
  readonly handlers: Partial<Record<HandledKind, JobHandler>>;
  readonly onError: (task: string, error: unknown) => void;
}

export class JobRunner {
  readonly #deps: JobRunnerDeps;
  readonly #kinds: HandledKind[];
  #timer: TimerHandle | undefined;
  #chain: Promise<void> = Promise.resolve();
  #queued = false;
  #stopped = false;

  constructor(deps: JobRunnerDeps) {
    this.#deps = deps;
    this.#kinds = Object.values(JOB_KINDS).filter((kind): kind is HandledKind => Object.hasOwn(deps.handlers, kind));
  }

  /** Looks at the table now: something was written, a device came online, or the timer went off. */
  wake(): void {
    if (this.#stopped || this.#queued) return;
    this.#queued = true;
    this.#chain = this.#chain.then(() => this.#turn());
  }

  /** Includes passes requested by a handler during the current pass. */
  async idle(): Promise<void> {
    let pass: Promise<void>;
    do {
      pass = this.#chain;
      await pass;
    } while (pass !== this.#chain);
  }

  /** No more passes; waits for the one running. */
  async stop(): Promise<void> {
    this.#stopped = true;
    this.#timer?.cancel();
    this.#timer = undefined;
    await this.#chain;
  }

  async #turn(): Promise<void> {
    this.#queued = false;
    if (this.#stopped) return;
    try {
      await this.#pass();
      const next = await nextJobAt(this.#deps.db, this.#kinds);
      const wait = next === undefined ? JOB_MAX_SLEEP_MS : next.getTime() - this.#deps.clock.now().getTime();
      this.#arm(Math.max(0, Math.min(JOB_MAX_SLEEP_MS, wait)));
    } catch (error) {
      // The database went away mid-pass: look again a little later.
      this.#deps.onError("jobs", error);
      this.#arm(JOB_RETRY_FIRST_MS);
    }
  }

  /** Every due row once; a row a handler moved to "now" again waits for the next pass. */
  async #pass(): Promise<void> {
    const { db, clock } = this.#deps;
    const now = clock.now();
    await deleteFailedJobs(db, this.#kinds, new Date(now.getTime() - FAILED_JOB_KEEP_MS));
    const ran = new Set<string>();
    for (;;) {
      const batch = await dueJobs(db, this.#kinds, now, JOB_BATCH);
      const fresh = batch.filter((j) => !ran.has(j.id));
      for (const job of fresh) {
        ran.add(job.id);
        await this.#run(job);
      }
      if (fresh.length === 0 || batch.length < JOB_BATCH) return;
    }
  }

  async #run(job: JobRow): Promise<void> {
    const { db, clock, handlers } = this.#deps;
    const kind = this.#kinds.find((name) => name === job.kind);
    if (!kind) return;
    const handler = handlers[kind];
    if (!handler) return;
    let outcome: JobOutcome;
    try {
      outcome = await handler(job);
    } catch (error) {
      this.#deps.onError(`job ${kind}`, error);
      const now = clock.now();
      const attempts = job.attempts + 1;
      const failure = { attempts, error: errorName(error) };
      const decision = retryAfter(RETRY[kind], attempts, now.getTime(), job.deadline_at === null ? null : Date.parse(job.deadline_at));
      if (decision.give_up) await failJob(db, job.id, failure, now);
      else await retryJob(db, job.id, { ...failure, at: new Date(decision.at_ms) }, now);
      return;
    }
    if (outcome.kind === "done") await deleteJob(db, job.id);
    else await rescheduleJob(db, job.id, outcome.at, clock.now(), job.run_at);
  }

  #arm(waitMs: number): void {
    this.#timer?.cancel();
    this.#timer = this.#stopped ? undefined : this.#deps.scheduler.scheduleOnce(() => this.wake(), waitMs);
  }
}

/** The fixed name kept on the row: the error's own name, else `internal`. */
function errorName(error: unknown): string {
  return error instanceof Error && error.name !== "Error" ? error.name : "internal";
}
