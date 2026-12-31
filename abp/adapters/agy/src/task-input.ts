import { type InputContext, type InputStrategy, refuse, stopInTaskMenu } from "@agent-bridge/adapter";
import type { BackgroundTask } from "@agent-bridge/protocol";
import { nativeTask } from "./background.js";

/** The task picker lowercases its shortcut labels in 1.6.7. */
export const KILL_TASK_HINT = /\bk (?:Kill Task|kill task)\b/;

export function stopTask(ctx: InputContext, request: { task: BackgroundTask } | { all: true }): InputStrategy {
  if (!("task" in request) || request.task.parent) return refuse("task_not_stoppable");
  const { task } = request;
  const target = nativeTask(task.id);
  const background = ctx.session.state.background;
  if (!target || background?.incomplete) return refuse("invalid_target");

  // One Agent Backgrounded list covers commands and schedules. Step numbers
  // increase across both kinds, including when the printed times tie.
  const tasks = background?.tasks ?? [];
  const steps = new Set<number>();
  let position = 0;
  for (const other of tasks) {
    const row = nativeTask(other.id);
    if (other.incomplete || row?.conversation !== target.conversation || steps.has(row.step)) return refuse("invalid_target");
    steps.add(row.step);
    if (row.step > target.step) position++;
  }
  const ids = tasks.map((t) => t.id);
  if (!ids.includes(task.id)) return refuse("invalid_target");
  return stopInTaskMenu(ids, position, {
    key: "k",
    blocked: (lines) => lines.includes("Task Details"),
    commandReady: (lines, draft) => lines.includes("> /tasks View background tasks") && draft.length > 1 && "/tasks".startsWith(draft),
    view(lines) {
      const start = lines.lastIndexOf("Tasks");
      if (start < 0) return;
      const panel = lines.slice(start + 1);
      if (!panel.some((line) => KILL_TASK_HINT.test(line))) return;
      const rows = panel.flatMap((line) => {
        const match = /^(> )?● (\[\d\d:\d\d:\d\d\] .+ (running|completed|cancelled|failed))$/.exec(line);
        return match ? [{ selected: !!match[1], text: match[2]!, running: match[3] === "running" }] : [];
      });
      return { rows, actionable: panel.includes("Agent Backgrounded") };
    },
  });
}
