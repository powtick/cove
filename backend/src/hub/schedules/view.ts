// The scheduled tasks and runs clients see (docs/architecture/api.md §1.6): rows without what only the hub uses.
import type { CoveTask, TaskRun } from "../../ops/index.js";
import type { SqlRunner } from "../../platform/db.js";
import { type RunRow, runsOf, type TaskRuns } from "../db/repos/task-runs.js";
import type { TaskRow } from "../db/repos/tasks.js";

export function runView(run: RunRow): TaskRun {
  return {
    id: run.id,
    task: run.task_id,
    planned_at: run.planned_at,
    trigger: run.trigger,
    ...(run.event?.ids.at(-1) && { event: { title: run.event.title, id: run.event.ids.at(-1) ?? "", count: run.event.ids.length } }),
    state: run.state,
    ...(run.reason !== null && { reason: run.reason }),
    ...(run.session_id !== null && { session: run.session_id }),
    ...(run.summary !== null && { summary: run.summary }),
    ...(run.exit_code !== null && { exit_code: run.exit_code }),
    ...(run.started_at !== null && { started_at: run.started_at }),
    ...(run.finished_at !== null && { finished_at: run.finished_at }),
  };
}

function taskView(task: TaskRow, runs: TaskRuns | undefined): CoveTask {
  const failedAt = runs?.failed_at ?? null;
  return {
    id: task.id,
    name: task.name,
    triggers: [...task.triggers],
    paused: task.paused_reason !== null,
    ...(task.paused_reason !== null && { paused_reason: task.paused_reason }),
    action: task.action,
    max_running: task.max_running,
    when_full: task.when_full,
    close_session: task.close_session,
    report: task.report,
    same_session: task.same_session,
    created_at: task.created_at,
    updated_at: task.updated_at,
    created_by: task.created_by,
    updated_by: task.updated_by,
    ...(task.next_at !== null && { next_at: task.next_at }),
    ...(runs?.last && { last_run: runView(runs.last) }),
    recent_runs: runs?.recent.map(runView) ?? [],
    queued: runs?.queued ?? 0,
    unseen_failure: failedAt !== null && (task.failure_seen_at === null || failedAt > task.failure_seen_at),
    version: task.version,
  };
}

export async function taskViews(db: SqlRunner, tasks: readonly TaskRow[]): Promise<CoveTask[]> {
  if (tasks.length === 0) return [];
  const runs = await runsOf(
    db,
    tasks.map((task) => task.id),
  );
  return tasks.map((task) => taskView(task, runs.get(task.id)));
}
