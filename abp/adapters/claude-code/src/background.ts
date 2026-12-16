import type { BackgroundWork } from "@agent-bridge/adapter";
import { type BackgroundTask, type JsonObject, type JsonValue, millisFromTimestamp, type TurnWake, tryTimestampFromMillis } from "@agent-bridge/protocol";
import { num, obj, str, type TaskNotification } from "./records.js";

export function launched(work: BackgroundWork, tool: { id: string; name: string; input: JsonValue; started_at: string; actor: { id?: string | undefined } }, result: JsonObject): boolean {
  const monitor = tool.name === "Monitor";
  const id = monitor ? str(result.taskId) : str(result.backgroundTaskId);
  if (!id) return false;
  const input = obj(tool.input);
  const description = str(input?.description);
  const command = str(input?.command);
  const timeout = num(result.timeoutMs);
  const expires = timeout !== undefined && Number.isSafeInteger(timeout) ? tryTimestampFromMillis(millisFromTimestamp(tool.started_at) + timeout) : undefined;
  work.start(id, {
    kind: monitor ? "monitor" : "shell",
    tool_call: tool.id,
    started_at: tool.started_at,
    description,
    label: description ?? command,
    command,
    parent: tool.actor.id,
    stoppable: !tool.actor.id,
    ...(monitor && { events: work.task(id)?.events ?? 0, ...(expires && { expires_at: expires }) }),
  });
  return true;
}

/** TaskStop can take a teammate name and return the resolved task id. */
export function stoppedTaskId(input: JsonValue, result: JsonObject): string | undefined {
  const request = obj(input);
  return str(result.task_id) ?? str(request?.task_id) ?? str(request?.shell_id);
}

export function taskSnapshot(work: BackgroundWork, t: JsonObject, at: string): void {
  const id = str(t.id);
  if (!id) return;
  const existing = work.task(id);
  const kind = t.type === "subagent" || t.type === "monitor" ? t.type : t.type === "shell" || t.type === "bash" ? "shell" : (existing?.kind ?? "task");
  const description = str(t.description);
  work.start(id, {
    kind,
    ...(description && { description, label: description }),
    ...(str(t.command) && { command: str(t.command) }),
    stoppable: kind !== "task" && !existing?.parent,
    ...(!existing && { incomplete: true }),
  });
  const status = outcome(str(t.status));
  if (status) work.end(id, status, at);
}

function outcome(status: string | undefined) {
  return status === "completed" || status === "failed" ? status : status === "killed" || status === "stopped" ? "cancelled" : undefined;
}

/** Stops can precede delivery. A child's completion can leave the parent queue without any parent delivery. */
export function queuedTaskEnd(work: BackgroundWork, n: TaskNotification, at: string): void {
  if (!n.task || !n.tool_use || n.event !== undefined) return;
  const task = work.task(n.task);
  if (!task || task.tool_call !== n.tool_use || (task.kind !== "shell" && task.kind !== "monitor")) return;
  const status = outcome(n.status);
  if (status && (task.parent || status === "cancelled")) receive(work, n, at);
}

export function originOf(work: BackgroundWork, n: TaskNotification, event: string): TurnWake {
  const task = n.task;
  const kind = task && (work.task(task) ?? work.ended(task))?.kind;
  if (task && (kind === "subagent" || work.child(task))) return { kind: "subagent", task, agent: task, event };
  return { kind: kind === "monitor" || n.event !== undefined ? "monitor" : "background", task, event };
}

/** Expiry is a lifecycle notification. Only actual stream deliveries take a sequence number. */
export function receive(work: BackgroundWork, n: TaskNotification, at: string, stale = false) {
  const expired = n.event?.startsWith("[Monitor expired after ");
  const status = expired ? "completed" : outcome(n.status);
  const text = n.event || n.summary || n.result || "Task notification";
  let seq: number | undefined;
  if (n.task && !stale) {
    const task = work.task(n.task);
    if (task?.kind === "monitor" && n.event && !expired) {
      seq = (task.events ?? 0) + 1;
      work.start(n.task, { kind: "monitor", events: seq, last_event_text: text, last_event_at: at });
    }
    if (status) {
      const detail: Partial<BackgroundTask> = {};
      const exit = /exit code (-?\d+)\)?$/.exec(n.summary ?? "");
      if (exit && Number.isSafeInteger(Number(exit[1]))) detail.exit_code = Number(exit[1]);
      work.end(n.task, status, at, detail);
    }
  }
  return { status, text, seq } as const;
}
