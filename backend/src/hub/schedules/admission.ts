// Which runs may go on (docs/architecture/schedules.md §2, §3), and since when the hub has been awake. Pure.
import { HUB_ASLEEP_AFTER_MS } from "../../shared/constants.js";
import type { OpenRuns } from "../db/repos/task-runs.js";
import type { PausedReason, TaskRow } from "../db/repos/tasks.js";

/** Whether a task's scheduled runs in the queue have to wait for the user to resume. A one-time task that is over still finishes its queue. */
export function isHeld(task: { readonly paused_reason: PausedReason | null }, domainPaused: boolean): boolean {
  return domainPaused || task.paused_reason === "event_limit" || task.paused_reason === "user" || task.paused_reason === "restored";
}

/** The queued runs that may start now, oldest first. One started by hand never waits for a paused schedule. */
export function startable(open: OpenRuns, maxRunning: number, held: boolean): string[] {
  const waiting = open.queued.filter((run) => !held || run.trigger === "manual");
  return waiting.slice(0, Math.max(0, maxRunning - open.running)).map((run) => run.id);
}

/** A new run starts at once when there is room and nothing is ahead of it. */
export function admitted(open: OpenRuns, maxRunning: number, held: boolean): "running" | "queued" {
  const ahead = open.queued.some((run) => !held || run.trigger === "manual");
  return open.running < maxRunning && !ahead ? "running" : "queued";
}

/** What becomes of a due time: it starts, waits, or is left out by a task that skips while its runs go on. */
export function whenDue(open: OpenRuns, task: Pick<TaskRow, "max_running" | "when_full">): "running" | "queued" | "skipped" {
  const state = admitted(open, task.max_running, false);
  return state === "queued" && task.when_full === "skip" ? "skipped" : state;
}

/**
 * Since when the hub has been awake. What was due before that is missed, however short the hub was gone. A gap
 * between two looks at the clock means its machine slept.
 */
export class Awake {
  #since: number;
  #last: number;

  constructor(start: Date) {
    this.#since = start.getTime();
    this.#last = this.#since;
  }

  /** Looks at the clock; returns since when the hub is awake. */
  look(now: Date): number {
    const at = now.getTime();
    if (at - this.#last > HUB_ASLEEP_AFTER_MS) this.#since = at;
    this.#last = at;
    return this.#since;
  }
}
