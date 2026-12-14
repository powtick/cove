// The list and detail projections shared with the in-memory hub. Session state remains ABP's.
import { type BackgroundTask, type Item, KnownToolContentSchema, knownItemBody, type SessionState, type SubagentInfo } from "@agent-bridge/protocol";
import { MONITOR_EVENT_MAX_CHARS, TASK_OUTPUT_MAX_CHARS } from "../shared/constants.js";
import type { CoveSession } from "./types/session.js";

export function isTaskGroupKind(kind: string): boolean {
  return kind !== "subagent" && kind !== "monitor" && kind !== "schedule";
}

export function taskFailed(task: BackgroundTask): boolean {
  return task.status === "failed" || (task.status !== "cancelled" && isTaskGroupKind(task.kind) && task.exit_code !== undefined && task.exit_code !== 0);
}

function unfinishedRoot(item: SubagentInfo | BackgroundTask): boolean {
  return !item.parent && !item.ended_at && item.status !== "completed" && item.status !== "cancelled" && item.status !== "failed";
}

/** Count known rows, including foreground agents. ABP's total covers tasks alone, even on partial snapshots. */
function activeRootCount({ background, subagents = [] }: SessionState): number {
  const roots = new Set<string>();
  const tracked = new Set<string>();
  for (const task of background?.tasks ?? []) {
    if (task.kind === "subagent") tracked.add(task.id);
    if (unfinishedRoot(task) && !task.exit_code) roots.add(task.id);
  }
  // Both sources must agree a tracked agent is still a root. Only untracked agents add a row.
  for (const agent of subagents) {
    if (!unfinishedRoot(agent) || (agent.depth ?? 1) !== 1) roots.delete(agent.id);
    else if (!tracked.has(agent.id)) roots.add(agent.id);
  }
  for (const task of background?.ended ?? []) roots.delete(task.id);
  return roots.size;
}

export function backgroundSummary(state: SessionState, waiting: boolean): CoveSession["background"] {
  const { background, subagents = [] } = state;
  if (!background && !subagents.length) return undefined;
  const count = activeRootCount(state);
  if (waiting) return { count, status: "waiting" };
  if (count > 0) return { count, status: "running" };
  if (background?.ended?.some(taskFailed) || background?.tasks?.some(taskFailed) || subagents.some((a) => a.status === "failed")) return { count, status: "failed" };
  return { count };
}

export function backgroundTask(state: SessionState, id: string): BackgroundTask | undefined {
  const work = state.background;
  return work?.tasks?.find((t) => t.id === id) ?? work?.ended?.find((t) => t.id === id);
}

function commandOutput(task: BackgroundTask, item: Item): string | undefined {
  const body = knownItemBody(item.body);
  if (body?.type !== "tool_call") return undefined;
  const commands = body.content?.filter((block) => block.type === "command") ?? [];
  // A shared call can contain the combined outputs of several commands. A launch receipt is not command output.
  if (!commands.length) return body.output?.text;
  const matches = commands.filter((c) => task.command === undefined || ("command" in c && c.command === task.command));
  if (matches.length !== 1) return undefined;
  const parsed = KnownToolContentSchema.safeParse(matches[0]);
  return parsed.success && parsed.data.type === "command" ? parsed.data.output?.text : undefined;
}

export function taskLines(task: BackgroundTask, item?: Item): string[] {
  const text = (item && commandOutput(task, item)) || task.last_line;
  if (!text) return [];
  const tail = text
    .slice(-TASK_OUTPUT_MAX_CHARS)
    .replace(/^[\uDC00-\uDFFF]/u, "")
    .replace(/\r?\n$/, "");
  return tail.split(/\r?\n/).reverse();
}

export function monitorText(text: string): string {
  return text.slice(0, MONITOR_EVENT_MAX_CHARS).replace(/[\uD800-\uDBFF]$/u, "");
}
