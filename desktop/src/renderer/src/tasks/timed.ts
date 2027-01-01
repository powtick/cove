import { nextRuns, type Task } from "../shared";

/** A sample with its next run, as the hub keeps it on each task. */
export function timed({ next: _next, ...task }: Task, now: string): Task {
  const [next] = task.paused || task.event ? [] : nextRuns(task.rule, task.tz, now, 1);
  return { ...task, ...(next !== undefined && { next }) };
}
