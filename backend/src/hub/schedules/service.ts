// Scheduled tasks while the hub runs (docs/architecture/schedules.md §2, §3): what is due starts or joins its task's
// queue, a started run is carried out and followed to its end, and an end makes room for the next. Every decision
// about a task is taken in a transaction that holds its row; nothing here keeps state a restart would lose.
import { type EventEnvelope, knownEvent, type PendingInput } from "@agent-bridge/protocol";

import { eventOf, type PluginEvent, scheduleOf, type TaskAction, TERMINAL_AGENT } from "../../ops/index.js";
import type { Scheduler } from "../../platform/clock.js";
import type { SqlRunner } from "../../platform/db.js";
import { TASK_ANSWER_LATE_MS, TASK_DEVICE_GRACE_MS, TASK_DEVICE_RETRY_MS, TASK_LAUNCH_LOST_MS, TASK_RUNS_KEPT, TASK_SESSION_GRACE_MS, TASK_SESSION_RETRY_MS } from "../../shared/constants.js";
import { errorCodeForLog } from "../../shared/log.js";
import { deleteJobByKey, insertJob, type JobRow } from "../db/repos/jobs.js";
import { letterDelivery } from "../db/repos/letter.js";
import { turnReplies } from "../db/repos/notifications.js";
import { sentMessage } from "../db/repos/plugin-deliveries.js";
import { sessionFacts } from "../db/repos/sessions.js";
import { readSettings } from "../db/repos/settings.js";
import { latestMatch } from "../db/repos/task-events.js";
import { messageArrived, type RunTurn, runTurn, turnOfItem } from "../db/repos/task-facts.js";
import * as runs from "../db/repos/task-runs.js";
import { getTask, goOnIn, lockTask, setSchedule, type TaskRow } from "../db/repos/tasks.js";
import { JOB_KINDS } from "../jobs/kinds.js";
import type { JobOutcome } from "../jobs/runner.js";
import { type Outcome, ok, refuse } from "../outcome.js";
import { sessionSummary } from "../sessions/model.js";
import { firstSentence, replyTurn } from "../sessions/reply.js";
import { starterOf, turnMessages } from "../sessions/starter.js";
import { Awake, admitted, isHeld, startable, whenDue } from "./admission.js";
import { type ClosePorts, Closer } from "./closing.js";
import { type Admissions, actionForRun, admitEvents } from "./events.js";
import { allowsEventInput, failureReason, type LaunchPorts, launch, MOVING } from "./launch.js";
import { exitResult, inputResult, type Settled, turnResult } from "./outcome.js";
import { nextRun } from "./rule.js";

/** A run that tells its own end, and again when its answer came late. */
export interface RunNotice {
  readonly task: string;
  readonly run: runs.RunRow;
}

export interface SchedulesDeps extends LaunchPorts, ClosePorts {
  readonly scheduler: Scheduler;
  readonly newId: () => string;
  readonly publish: (tasks: readonly string[], changed: readonly string[]) => Promise<void>;
  readonly notify: (notice: RunNotice) => Promise<void>;
  /** The table of due times changed. */
  readonly wake: () => void;
}

const DONE: JobOutcome = { kind: "done" };
const STILL_RUNNING = "still_running";

export class Schedules {
  readonly #deps: SchedulesDeps;
  readonly #boot: number;
  readonly #awake: Awake;
  readonly #closer: Closer;
  /** Runs whose launch this process is carrying out. */
  readonly #launching = new Set<string>();
  /** The runs going on in a session: its events are only looked at while there are any. */
  readonly #following = new Map<string, Set<string>>();
  /** The last run that ended well in a session, and its turn: the answer can still change. */
  readonly #answered = new Map<string, { readonly run: string; readonly turn: string; readonly told: boolean; readonly until: number }>();
  readonly #work = new Set<Promise<void>>();
  #events: Promise<void> = Promise.resolve();
  #closed = false;

  constructor(deps: SchedulesDeps) {
    this.#deps = deps;
    const now = deps.clock.now();
    this.#boot = now.getTime();
    this.#awake = new Awake(now);
    this.#closer = new Closer(deps);
  }

  /** Every hub tick: a machine that slept is noticed by the clock having jumped. */
  look(): void {
    this.#awake.look(this.#deps.clock.now());
  }

  close(): void {
    this.#closed = true;
  }

  /** Resolves once launches and events are done, with the launches those events led to. */
  async idle(): Promise<void> {
    let events: Promise<void>;
    do {
      events = this.#events;
      await events;
      await Promise.all(this.#work);
    } while (events !== this.#events || this.#work.size > 0);
  }

  /** Tasks have new due times: the job runner looks at them. */
  wake(): void {
    this.#deps.wake();
  }

  // ------------------------------------------------------------------ starting

  /** A `task_due` job. The row it belongs to may have been edited or paused meanwhile: then it is not this job's. */
  async due(job: JobRow): Promise<JobOutcome> {
    const { db, clock } = this.#deps;
    const now = clock.now();
    const awakeSince = this.#awake.look(now);
    const run = await db.transaction(async (tx) => {
      const paused = await domainPaused(tx);
      const task = await lockTask(tx, job.dedupe_key);
      if (task?.next_at !== job.run_at) return undefined;
      const missed = Date.parse(job.run_at) < awakeSince;
      const made = paused ? undefined : await this.#insertDue(tx, task, job.run_at, missed, now);
      const next = upcoming(task, now);
      await setSchedule(tx, task.id, { next_at: next, paused_reason: next === undefined ? "once_done" : null }, now);
      await this.schedule(tx, task.id, next, now);
      return made ?? null;
    });
    if (run !== undefined) await this.#deps.publish([job.dedupe_key], run ? [run.id] : []);
    if (run?.state === "running") this.#begin(run);
    return DONE;
  }

  /** Replaces the task's due time. The job gets a new id, so a runner still busy with the old one cannot touch it. */
  async schedule(tx: SqlRunner, task: string, at: Date | undefined, now: Date): Promise<void> {
    await deleteJobByKey(tx, JOB_KINDS.task_due, task);
    if (at !== undefined) await insertJob(tx, { id: this.#deps.newId(), kind: JOB_KINDS.task_due, dedupe_key: task, params: {}, run_at: at }, now);
  }

  admit(tx: SqlRunner, events: readonly PluginEvent[]) {
    return admitEvents(tx, events, this.#deps);
  }

  admitted(batch: Admissions) {
    if (!batch.tasks.length || this.#closed) return;
    this.#track("task_events", this.#publishEvents(batch));
  }

  async #publishEvents(batch: Admissions) {
    await this.#deps.publish(batch.tasks, batch.changed);
    for (const run of await runs.runsById(this.#deps.db, [...batch.start, ...batch.warn])) {
      if (run.state === "failed") await this.#tell(run, false, true);
      else this.#begin(run);
    }
  }

  /** Runs a task now, whatever its schedule says. */
  async runNow(id: string, eventId?: string): Promise<Outcome<runs.RunRow>> {
    const { db, clock } = this.#deps;
    const now = clock.now();
    const run = await db.transaction(async (tx) => {
      const paused = await domainPaused(tx);
      const task = await lockTask(tx, id);
      if (!task) return undefined;
      const filter = eventOf(task.triggers);
      if (!filter && eventId) return "invalid_params" as const;
      if (!(await allowsEventInput(tx, task))) return "invalid_params" as const;
      const event = filter ? await latestMatch(tx, filter, eventId) : undefined;
      if (filter && !event) return "no_matching_event" as const;
      const state = admitted(await runs.openRuns(tx, id), task.max_running, isHeld(task, paused));
      return this.#insert(tx, task, { event, trigger: "manual", planned_at: now.toISOString(), state }, now);
    });
    if (!run) return refuse("not_found");
    if (typeof run === "string") return refuse(run);
    if (run.state === "running") this.#begin(run);
    return ok(run);
  }

  async cancel(id: string): Promise<Outcome<runs.RunRow>> {
    const { db, clock } = this.#deps;
    const run = await runs.getRun(db, id);
    if (!run) return refuse("not_found");
    const cancelled = await db.transaction(async (tx) => {
      await lockTask(tx, run.task_id);
      return runs.endRun(tx, id, "queued", { state: "skipped", reason: "cancelled" }, clock.now());
    });
    return cancelled ? ok(cancelled) : refuse("run_started");
  }

  /** Starts what fits of a task's queue. */
  async drain(id: string): Promise<void> {
    const { db, clock } = this.#deps;
    const now = clock.now();
    const started = await db.transaction(async (tx) => {
      const paused = await domainPaused(tx);
      const task = await lockTask(tx, id);
      if (!task) return [];
      const rows: runs.RunRow[] = [];
      for (const next of startable(await runs.openRuns(tx, id), task.max_running, isHeld(task, paused))) {
        const row = await runs.startRun(tx, next, targetSession(task.action), now);
        if (row) rows.push(row);
      }
      return rows;
    });
    if (started.length === 0) return;
    await this.#deps.publish(
      [id],
      started.map((run) => run.id),
    );
    for (const run of started) this.#begin(run);
  }

  async drainAll(): Promise<void> {
    for (const task of await runs.tasksWithQueue(this.#deps.db)) await this.drain(task);
  }

  async #insertDue(tx: SqlRunner, task: TaskRow, at: string, missed: boolean, now: Date): Promise<runs.RunRow | undefined> {
    const run = { trigger: "schedule", planned_at: at } as const;
    if (missed) return this.#insert(tx, task, { ...run, state: "skipped", reason: "hub_offline" }, now);
    const state = whenDue(await runs.openRuns(tx, task.id), task);
    if (state !== "skipped") return this.#insert(tx, task, { ...run, state }, now);
    // However many times pass while one run goes on, they leave one record.
    return (await runs.leftOutSince(tx, task.id, STILL_RUNNING)) ? undefined : this.#insert(tx, task, { ...run, state, reason: STILL_RUNNING }, now);
  }

  #insert(
    tx: SqlRunner,
    task: TaskRow,
    run: { readonly event?: runs.EventRun | undefined; readonly trigger: runs.RunTrigger; readonly planned_at: string; readonly state: "queued" | "running" | "skipped"; readonly reason?: string },
    now: Date,
  ): Promise<runs.RunRow | undefined> {
    return runs.insertRun(tx, { id: this.#deps.newId(), task: task.id, session: run.event ? undefined : targetSession(task.action), ...run }, now);
  }

  #begin(run: runs.RunRow): void {
    if (this.#closed || this.#launching.has(run.id)) return;
    this.#launching.add(run.id);
    if (run.session_id !== null) this.#follow(run.session_id, run.id);
    this.#track(
      "task_launch",
      this.#carryOut(run)
        .catch((error: unknown) => {
          this.#deps.log.error("task_launch_failed", { task: run.task_id, run: run.id, code: errorCodeForLog(error) });
          return this.#settle(run, { state: "failed", reason: "launch_failed" });
        })
        .finally(() => this.#launching.delete(run.id)),
    );
  }

  async #carryOut(run: runs.RunRow): Promise<void> {
    const { db, clock, scheduler } = this.#deps;
    const task = await db.transaction(async (tx) => {
      const locked = await lockTask(tx, run.task_id);
      if (locked?.same_session) await runs.opensFor(tx, run.id);
      return locked;
    });
    if (!task) return;
    const known = task.same_session ? (task.session_id ?? undefined) : undefined;
    if (known !== undefined) this.#follow(known, run.id);
    const target = await actionForRun(this.#deps, task, run);
    if (!target.action) return this.#settle(run, { state: "failed", reason: target.error });
    const answer = await launch(this.#deps, {
      task: { ...task, action: target.action },
      run: run.id,
      goesOnIn: known === undefined ? undefined : { session: known, closing: this.#closer.isClosing(known) },
    });
    if (answer.ok) return this.#attach(run, answer.session);
    const now = clock.now();
    // Right after the hub started or woke, its devices are still connecting.
    if (answer.error === "host_unreachable" && now.getTime() < this.#awake.look(now) + TASK_DEVICE_GRACE_MS) {
      scheduler.scheduleOnce(() => this.#begin(run), TASK_DEVICE_RETRY_MS);
      return;
    }
    if (known !== undefined && MOVING.has(answer.error) && now.getTime() < Date.parse(run.started_at ?? run.created_at) + TASK_SESSION_GRACE_MS) {
      scheduler.scheduleOnce(() => this.#begin(run), TASK_SESSION_RETRY_MS);
      return;
    }
    // The session may still come up: the sweep finds it or gives up on it.
    if (answer.error === "result_unknown" && task.action.kind === "create") return;
    return this.#settle(run, { state: "failed", reason: await failureReason(db, task.action, answer.error) });
  }

  async #attach(run: runs.RunRow, session: string): Promise<void> {
    const attached = await this.#deps.db.transaction(async (tx) => {
      await lockTask(tx, run.task_id);
      if (run.event) await sentMessage(tx, run.id, session);
      await goOnIn(tx, run.task_id, run.id, session);
      return runs.attachSession(tx, run.id, session, this.#deps.clock.now());
    });
    if (!attached) return;
    this.#follow(session, run.id);
    await this.#deps.publish([run.task_id], [run.id]);
    await this.#observe(run.id);
  }

  // ------------------------------------------------------------------ following

  /** Events written to a session's timeline. */
  written(session: string, events: readonly EventEnvelope[]): void {
    const following = this.#following.get(session);
    const answered = this.#answered.get(session);
    if (!following && !answered) return;
    this.#afterEvents(async () => {
      for (const { event } of events) {
        const known = knownEvent(event);
        if (known?.type === "input_updated" && following?.has(known.input.id)) await this.#messageMoved(session, known.input);
      }
      if (events.some(({ event }) => event.type === "turn_updated")) for (const run of [...(this.#following.get(session) ?? [])]) await this.#observe(run);
      if (answered && events.some((event) => replyTurn(event) === answered.turn)) await this.#answerChanged(session, answered);
    });
  }

  /** A session's summary was written: its process may have ended. */
  summaryChanged(session: string): void {
    if (!this.#following.has(session)) return;
    this.#afterEvents(async () => {
      for (const run of [...(this.#following.get(session) ?? [])]) await this.#observe(run);
    });
  }

  /** Every minute, and at start: what no event brought here, or a hub that stopped left behind, is found by looking. */
  async sweep(): Promise<void> {
    const { db, clock } = this.#deps;
    const now = clock.now().getTime();
    for (const [session, { until }] of this.#answered) if (until < now) this.#answered.delete(session);
    for (const run of await runs.runningRuns(db)) {
      if (this.#launching.has(run.id)) continue;
      const session = run.session_id ?? (await runs.sessionMadeFor(db, run.id)) ?? (await runs.sessionWrittenTo(db, run));
      if (run.event && session === undefined) {
        this.#begin(run);
        continue;
      }
      if (session !== undefined && run.session_id === null) await this.#attach(run, session);
      else if (session !== undefined) {
        this.#follow(session, run.id);
        await this.#observe(run.id);
      }
      if (await this.#isLost(run, session, now)) await this.#settle(run, { state: "failed", reason: this.#startedBefore(run) ? "hub_restarted" : "launch_failed" });
    }
    await this.drainAll();
    this.#track("task_close", this.#closer.sweep());
  }

  /** Whether the launch left no trace: no session was made, or the message never reached the one it was for. */
  async #isLost(run: runs.RunRow, session: string | undefined, now: number): Promise<boolean> {
    if (now - Math.max(this.#boot, Date.parse(run.started_at ?? run.created_at)) < TASK_LAUNCH_LOST_MS) return false;
    if (session === undefined) return true;
    return run.session_id !== null && this.#startedBefore(run) && !(await messageArrived(this.#deps.db, session, run.id));
  }

  #startedBefore(run: runs.RunRow): boolean {
    return Date.parse(run.started_at ?? run.created_at) < this.#boot;
  }

  #follow(session: string, run: string): void {
    const following = this.#following.get(session) ?? new Set<string>();
    this.#following.set(session, following.add(run));
  }

  /** Reads how the run stands from its session, and ends it when that says so. */
  async #observe(id: string): Promise<void> {
    const { db, clock } = this.#deps;
    const run = await runs.getRun(db, id);
    if (run?.state !== "running" || run.session_id === null) return;
    const session = await sessionSummary(db, run.session_id);
    const created = (await runs.sessionMadeFor(db, id)) === run.session_id;
    const command = created && session?.agent.id === TERMINAL_AGENT;
    const receipt = !created && !run.turn_id ? await letterDelivery(db, run.session_id, id) : undefined;
    const rejected = receipt && inputResult(receipt.input);
    if (rejected) return this.#settle(run, rejected);
    const found = command ? undefined : await runTurn(db, receipt?.turn ? { ...run, turn_id: receipt.turn.id } : run, created);
    // One that was there before can still read as ended until its resumption is recorded: the archive says it is over.
    const ended = created || (await sessionFacts(db, run.session_id))?.archived;
    const result = (found && turnResult(found.turn, found.superseded)) ?? (session && ended ? exitResult(session, command) : undefined);
    if (found && found.turn.id !== run.turn_id) await runs.noteTurn(db, id, found.turn.id);
    if (!result) return;
    if (!found || result.state !== "ok") return this.#settle(run, result);
    const summary = await this.#answer(run.session_id, found.epoch, found.turn.id);
    const told = await this.#joined(run.session_id, found);
    this.#answered.set(run.session_id, { run: id, turn: found.turn.id, told, until: clock.now().getTime() + TASK_ANSWER_LATE_MS });
    await this.#settle(run, { ...result, summary, told });
  }

  /** Who joined in the turn is told by its session. */
  async #joined(session: string, { epoch, turn }: RunTurn): Promise<boolean> {
    const messages = await turnMessages(this.#deps.db, session, epoch, [turn.id]);
    return starterOf(turn, messages.get(turn.id) ?? []) === "person";
  }

  async #answer(session: string, epoch: number, turn: string): Promise<string | undefined> {
    return firstSentence((await turnReplies(this.#deps.db, session, epoch, [turn])).get(turn));
  }

  async #messageMoved(session: string, input: PendingInput): Promise<void> {
    const { db } = this.#deps;
    const run = await runs.getRun(db, input.id);
    if (run?.state !== "running") return;
    const result = inputResult(input);
    if (result) return this.#settle(run, result);
    const turn = input.item === undefined ? undefined : await turnOfItem(db, session, input.item);
    if (turn !== undefined) {
      await runs.noteTurn(db, run.id, turn);
      await this.#observe(run.id);
    }
  }

  /** The last message can be written after the turn ended. */
  async #answerChanged(session: string, { run, turn, told }: { readonly run: string; readonly turn: string; readonly told: boolean }): Promise<void> {
    const { db, clock, publish } = this.#deps;
    const epoch = (await db.query<{ epoch: number }>("select epoch from abp_sessions where session = $1", [session])).rows[0]?.epoch;
    const summary = epoch === undefined ? undefined : await this.#answer(session, epoch, turn);
    const changed = summary === undefined ? undefined : await runs.setSummary(db, run, summary, clock.now());
    if (!changed) return;
    await publish([changed.task_id], [run]);
    await this.#tell(changed, told, (await getTask(db, changed.task_id))?.report);
  }

  /** Ends a run once, tells about it, and lets the next one of its task start. */
  async #settle(run: runs.RunRow, result: Settled): Promise<void> {
    const { db, clock, publish } = this.#deps;
    const { ended, report } = await db.transaction(async (tx) => {
      const task = await lockTask(tx, run.task_id);
      return { ended: await runs.endRun(tx, run.id, "running", { ...result, closes: result.state === "ok" && task?.close_session }, clock.now()), report: task?.report };
    });
    for (const [session, following] of this.#following) if (following.delete(run.id) && following.size === 0) this.#following.delete(session);
    if (!ended) return;
    await publish([run.task_id], [run.id]);
    await this.#tell(ended, result.told === true, report);
    await this.drain(run.task_id);
  }

  /** What the person interrupted needs no telling; what went well is told if the task says so. */
  async #tell(run: runs.RunRow, told: boolean, report: boolean | undefined): Promise<void> {
    if (told || run.state === "stopped" || (run.state === "ok" && report === false)) return;
    await this.#deps.notify({ task: run.task_id, run });
  }

  async cleanup(limit: number): Promise<number> {
    return runs.deleteOldRuns(this.#deps.db, TASK_RUNS_KEPT, limit);
  }

  // ------------------------------------------------------------------ work of its own

  #afterEvents(work: () => Promise<void>): void {
    this.#events = this.#events.then(work).catch((error: unknown) => this.#deps.log.error("task_follow_failed", { code: errorCodeForLog(error) }));
  }

  #track(task: string, work: Promise<void>): void {
    const tracked = work.catch((error: unknown) => this.#deps.log.error(task, { code: errorCodeForLog(error) })).finally(() => this.#work.delete(tracked));
    this.#work.add(tracked);
  }
}

/** The task's next time after `now`; `undefined` once a one-time task is over. */
export function upcoming(task: Pick<TaskRow, "triggers">, now: Date): Date | undefined {
  const schedule = scheduleOf(task.triggers);
  return schedule && nextRun(schedule.rule, schedule.timezone, now);
}

function targetSession(action: TaskAction): string | undefined {
  return action.kind === "send" ? action.session : undefined;
}

async function domainPaused(tx: SqlRunner): Promise<boolean> {
  return (await readSettings(tx))?.automations.value.paused ?? false;
}
