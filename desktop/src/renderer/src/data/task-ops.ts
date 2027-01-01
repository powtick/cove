// What the automations page asks of the hub (docs/architecture/api.md §3.7). The subscribed tasks are authoritative:
// a write only answers whether it went through.
import type { OpResult } from "@cove/backend/ops";
import type { Rule, Run, Task, TaskAction, TaskFile } from "../shared";
import { call } from "./cove";
import type { HubDataRuntime } from "./hub";
import { CoveError } from "./link";
import { readyLinkFor } from "./session-actions";
import { hubActionOf, runOf } from "./tasks";
import { scoped } from "./view";

export interface SavedTask {
  /** The one being changed, as it was read. */
  readonly was?: Pick<Task, "id" | "version"> | undefined;
  readonly name: string;
  readonly rule: Rule;
  readonly event?: Task["event"];
  readonly tz: string;
  readonly parallel: number;
  readonly full: Task["full"];
  readonly closes: boolean;
  readonly same: boolean;
  readonly quiet: boolean;
  readonly action: TaskAction;
}

/** Makes a task or saves one over; its scoped id. */
export async function saveTaskOp(
  runtime: HubDataRuntime,
  hubId: string,
  { was, name, rule, event, tz, parallel, full, closes, same, quiet, action }: SavedTask,
  files: readonly TaskFile[],
  requestId: string,
): Promise<string> {
  const link = runtime.link(hubId);
  if (!link?.ready) throw new CoveError("not_connected");
  const set = {
    name,
    triggers: event ? [{ kind: "event" as const, ...event }] : [{ kind: "schedule" as const, rule, timezone: tz }],
    action: hubActionOf(action, files),
    max_running: same || action.kind === "send" ? 1 : parallel,
    when_full: full,
    close_session: closes && action.kind === "new",
    same_session: same,
    report: !quiet,
  };
  const { task } = was
    ? await call(link, "task/update", { task: readyLinkFor(runtime, was.id).id, changes: set, explicit_change: true, account_selection: true, version: was.version ?? 1 })
    : await call(link, "task/create", { request_id: requestId, ...set });
  return scoped(hubId, task.id);
}

export async function pauseTaskOp(runtime: HubDataRuntime, id: string, paused: boolean): Promise<void> {
  const { link, id: task } = readyLinkFor(runtime, id);
  await call(link, paused ? "task/pause" : "task/resume", { task });
}

export async function runTaskOp(runtime: HubDataRuntime, id: string, requestId: string): Promise<void> {
  const { link, id: task } = readyLinkFor(runtime, id);
  await call(link, "task/run", { request_id: requestId, task });
}

export async function cancelRunOp(runtime: HubDataRuntime, run: string): Promise<void> {
  const { link, id } = readyLinkFor(runtime, run);
  await call(link, "task/cancel_run", { run: id });
}

/** The copy's scoped id. */
export async function duplicateTaskOp(runtime: HubDataRuntime, id: string, requestId: string): Promise<string> {
  const { link, hubId, id: task } = readyLinkFor(runtime, id);
  return scoped(hubId, (await call(link, "task/duplicate", { request_id: requestId, task })).task.id);
}

export async function deleteTaskOp(runtime: HubDataRuntime, id: string): Promise<void> {
  const { link, id: task } = readyLinkFor(runtime, id);
  await call(link, "task/delete", { task });
}

export async function seeTaskOp(runtime: HubDataRuntime, id: string): Promise<void> {
  const { link, id: task } = readyLinkFor(runtime, id);
  await call(link, "task/mark_seen", { task });
}

/** Pauses every task of a domain, or lets them go on, each with its own pause as it was. */
export async function holdDomainOp(runtime: HubDataRuntime, hubId: string, paused: boolean): Promise<void> {
  const link = runtime.link(hubId);
  if (!link?.ready) throw new CoveError("not_connected");
  const current = runtime.store.getState().domains[hubId]?.data.domain?.settings.automations;
  if (!current) throw new CoveError("not_found");
  await call(link, "domain/update_settings", { key: "automations", value: { paused }, version: current.version });
}

export interface RunPage {
  readonly runs: readonly Run[];
  readonly next?: string | undefined;
}

export async function readRunsOp(runtime: HubDataRuntime, id: string, after?: string): Promise<RunPage> {
  const { link, hubId, id: task } = readyLinkFor(runtime, id);
  const page: OpResult<"task/runs"> = await call(link, "task/runs", { task, ...(after === undefined ? {} : { after }) });
  return { runs: page.items.map((run) => runOf(hubId, run)), next: page.next };
}

/** A newer first page over what was read: the older runs read before stay behind it. */
export function refreshedRuns(before: RunPage | undefined, first: RunPage): RunPage {
  const last = first.runs.at(-1)?.id;
  const at = before?.runs.findIndex((run) => run.id === last) ?? -1;
  return before && at >= 0 && first.next !== undefined ? { runs: [...first.runs, ...before.runs.slice(at + 1)], next: before.next } : first;
}

/** The next times of a rule. The hub computes them; one that never comes has none. */
export async function previewRuleOp(runtime: HubDataRuntime, hubId: string, rule: Rule, timezone: string): Promise<readonly string[]> {
  const link = runtime.link(hubId);
  if (!link?.ready) throw new CoveError("not_connected");
  return (await call(link, "task/preview", { rule, timezone })).next;
}
