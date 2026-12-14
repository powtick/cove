import { knownItemBody } from "@agent-bridge/protocol";
import { backgroundTask, isTaskGroupKind, monitorText, taskLines } from "../../ops/background.js";
import type { OpParams, OpResult } from "../../ops/index.js";
import { pageToken, readPageToken } from "../../ops/page-token.js";
import type { SqlRunner } from "../../platform/db.js";
import { PAGE_DEFAULT_LIMIT } from "../../shared/constants.js";
import { hostedItem, hostedState, monitorItems } from "../db/abp-store/background.js";
import { type Outcome, ok, refuse } from "../outcome.js";
import type { Handled } from "./context.js";

function cursor(after: string | undefined, scope: string[], size: number) {
  if (after === undefined) return [];
  const parts = readPageToken(after, scope.length + size);
  if (!parts || !scope.every((value, i) => value === parts[i])) return null;
  const keys = parts.slice(scope.length);
  if (!keys.every((k) => /^\d+$/.test(k) && Number.isSafeInteger(Number(k)))) return null;
  return keys.map(Number);
}

export async function taskOutput(db: SqlRunner, p: OpParams<"session/task_output">): Promise<Outcome<Handled<OpResult<"session/task_output">>>> {
  const hosted = await hostedState(db, p.session);
  const task = hosted && backgroundTask(hosted.state, p.task);
  if (!hosted || !task || !isTaskGroupKind(task.kind)) return refuse("unknown_task");
  const item = task.tool_call ? await hostedItem(db, p.session, hosted.epoch, task.tool_call) : undefined;
  const scope = [p.session, String(hosted.epoch), task.id, String(item?.rev ?? 0)];
  const key = cursor(p.after, scope, 1);
  if (!key) return refuse("invalid_params");
  const start = key[0] ?? 0;
  const lines = taskLines(task, item);
  const end = start + (p.limit ?? PAGE_DEFAULT_LIMIT);
  return ok({ result: { items: lines.slice(start, end), ...(end < lines.length && { next: pageToken([...scope, String(end)]) }) } });
}

export async function monitorEvents(db: SqlRunner, p: OpParams<"session/monitor_events">): Promise<Outcome<Handled<OpResult<"session/monitor_events">>>> {
  const hosted = await hostedState(db, p.session);
  const task = hosted && backgroundTask(hosted.state, p.task);
  if (!hosted || task?.kind !== "monitor") return refuse("unknown_task");
  const scope = [p.session, String(hosted.epoch), task.id];
  const key = cursor(p.after, scope, 2);
  if (!key) return refuse("invalid_params");
  const limit = p.limit ?? PAGE_DEFAULT_LIMIT;
  const rows = await monitorItems(db, p, hosted.epoch, key, limit + 1);
  const result: OpResult<"session/monitor_events"> = { items: [] };
  for (const { item } of rows.slice(0, limit)) {
    const body = knownItemBody(item.body);
    if (body?.type === "background_event") result.items.push({ id: item.id, at: item.created_at, seq: body.seq, text: monitorText(body.text) });
  }
  const last = rows[limit - 1];
  if (rows.length > limit && last) result.next = pageToken([...scope, ...last.key.map(String)]);
  if (!p.after && !rows.length && task.last_event_text) result.items.push({ at: task.last_event_at, text: monitorText(task.last_event_text) });
  return ok({ result });
}
