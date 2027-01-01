// Scheduled tasks as the screens draw them (design/fixtures/schedule.js) and as the hub keeps them. Pure.
import { type CoveTask, eventOf, type TaskAction as HubAction, type Rule, scheduleOf, type TaskRun } from "@cove/backend/ops";
import { agentIdOf, agentOf } from "../../../shared/agents";
import type { Run, Task, TaskAction, TaskFile } from "../shared";
import type { HubData } from "./hub";
import { scoped, unscoped } from "./view";

const STATES: readonly Run["state"][] = ["queued", "running", "ok", "failed", "stopped", "skipped"];

export function runOf(hubId: string, run: TaskRun): Run {
  const { started_at, finished_at } = run;
  return {
    id: scoped(hubId, run.id),
    at: run.planned_at,
    // A state from a newer hub says nothing here but that the run is over.
    state: STATES.find((state) => state === run.state) ?? "stopped",
    ...(run.event && { event: run.event }),
    by: run.trigger === "event" ? "event" : run.trigger === "manual" ? "manual" : "schedule",
    ...(run.reason !== undefined && { reason: run.reason }),
    ...(run.summary !== undefined && { note: run.summary }),
    ...(run.exit_code !== undefined && { exit: run.exit_code }),
    ...(run.session !== undefined && { session: scoped(hubId, run.session) }),
    ...(started_at && finished_at && { took: Math.max(0, Math.round((Date.parse(finished_at) - Date.parse(started_at)) / 1000)) }),
  };
}

function actionOf(hubId: string, action: HubAction): TaskAction {
  const { prompt } = action;
  const attachments = action.attachments.map(({ ref, as, name }) => ({ ref, as, name: name ?? ref }));
  if (action.kind === "send") return { kind: "send", session: scoped(hubId, action.session), ...(action.topic && { topic: scoped(hubId, action.topic) }), prompt, attachments };
  return {
    kind: "new",
    agent: agentOf(action.agent),
    machine: scoped(hubId, action.device),
    project: action.workspace,
    ...(action.worktree !== undefined && { worktree_id: action.worktree }),
    ...(action.subdir !== undefined && { subdir: action.subdir }),
    own: action.new_worktree,
    ...(action.service !== undefined && { service: action.service }),
    config: action.config,
    prompt,
    attachments,
  };
}

/** A task without a schedule comes from a newer hub: it reads as a time this version cannot say. */
const UNKNOWN_RULE: Rule = { kind: "cron", expr: "" };

function taskOf(hubId: string, task: CoveTask): Task {
  const schedule = scheduleOf(task.triggers);
  const event = eventOf(task.triggers);
  const { recent_runs: recent, last_run: last } = task;
  // The latest run that started can be older than the records that came with the task.
  const runs = last && !recent.some((run) => run.id === last.id) ? [...recent, last] : recent;
  return {
    id: scoped(hubId, task.id),
    domain: hubId,
    name: task.name,
    ...(event && { event: { plugin: event.plugin, types: event.types, account: event.account, unavailable: event.unavailable, sources: event.sources } }),
    rule: schedule?.rule ?? UNKNOWN_RULE,
    tz: schedule?.timezone ?? "UTC",
    paused: task.paused,
    action: actionOf(hubId, task.action),
    parallel: task.max_running,
    full: task.when_full === "skip" ? "skip" : "queue",
    closes: task.close_session === true,
    same: task.same_session === true,
    quiet: task.report === false,
    runs: runs.map((run) => runOf(hubId, run)),
    queued: task.queued,
    failed: task.unseen_failure,
    ...(task.next_at !== undefined && { next: task.next_at }),
    version: task.version,
  };
}

const shown = new WeakMap<CoveTask, Task>();

/** Every domain's tasks, oldest first. One the hub did not change is the same object as before. */
export function tasksOf(hub: HubData): Task[] {
  return hub.order.flatMap((hubId) =>
    Object.values(hub.domains[hubId]?.data.tasks ?? {})
      .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id))
      .map((task) => {
        const known = shown.get(task) ?? taskOf(hubId, task);
        shown.set(task, known);
        return known;
      }),
  );
}

/** The domains whose tasks are all paused. */
export function heldDomains(hub: HubData): string[] {
  return hub.order.filter((hubId) => hub.domains[hubId]?.data.domain?.settings.automations?.value.paused === true);
}

/** What a task does, as the hub takes it; its files are uploaded by then. */
export function hubActionOf(action: TaskAction, files: readonly TaskFile[]): HubAction {
  const { prompt } = action;
  const attachments = files.flatMap(({ ref, as = "attachment" }) => (ref === undefined ? [] : [{ ref, as }]));
  if (action.kind === "send")
    return { kind: "send", session: unscoped(action.session)?.id ?? action.session, ...(action.topic && { topic: unscoped(action.topic)?.id ?? action.topic }), prompt, attachments };
  const { worktree_id, subdir, service, own } = action;
  return {
    kind: "create",
    device: unscoped(action.machine)?.id ?? action.machine,
    agent: agentIdOf(action.agent),
    workspace: action.project,
    ...(worktree_id !== undefined && !own && { worktree: worktree_id }),
    ...(subdir !== undefined && { subdir }),
    new_worktree: own,
    ...(service !== undefined && { service }),
    config: action.config,
    prompt,
    attachments,
  };
}
