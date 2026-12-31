// CLI output formatting (JSON when piped or `--json`, aligned table/summary on interactive TTY) and exit codes.

import type { JsonValue } from "@agent-bridge/protocol";
import type * as z from "zod";
import { cardRef } from "../ops/cli-answer.js";
import { ERROR_GUIDE, type GuideError, REQUEST_ID_PLACEHOLDER, SESSION_PLACEHOLDER } from "../ops/cli-errors.js";
import { exitCodeOf } from "../ops/index.js";
import { sessionName } from "../ops/session.js";
import type { NodeErrorSchema } from "../shared/schemas/node.js";
import type { WaitItem } from "./wait.js";

export type CliError = z.infer<typeof NodeErrorSchema>;

export interface OutputMode {
  readonly json: boolean;
  readonly isTTY: boolean;
}

export function shouldUseJson(mode: OutputMode): boolean {
  return mode.json || !mode.isTTY;
}

export function cliExitCodeOf(error: CliError): number {
  return exitCodeOf(error.name);
}

function isRecord(value: unknown): value is Record<string, JsonValue> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function stringifyCell(value: unknown): string {
  if (value === undefined || value === null) return "-";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value);
}

function renderTable(headers: readonly string[], rows: readonly (readonly string[])[]): string {
  if (rows.length === 0) return "(empty)\n";
  const widths = headers.map((h, col) => Math.max(h.length, ...rows.map((r) => (r[col] ?? "").length)));
  const fmt = (cells: readonly string[]) =>
    cells
      .map((c, col) => c.padEnd(widths[col] ?? c.length))
      .join("  ")
      .trimEnd();
  return `${[fmt(headers), ...rows.map(fmt)].join("\n")}\n`;
}

function formatSessionRow(item: Record<string, JsonValue>): readonly string[] {
  const summary = isRecord(item.summary) ? item.summary : {};
  const id = stringifyCell(summary.id);
  const status = stringifyCell(summary.status);
  const agent = stringifyCell(summary.agent);
  const device = stringifyCell(item.device);
  const title = stringifyCell(summary.title ?? "");
  return [id, sessionName(summary.ext) ?? "", status, agent, device, title];
}

function formatDeviceRow(item: Record<string, JsonValue>): readonly string[] {
  return [stringifyCell(item.id), stringifyCell(item.name), stringifyCell(item.platform), item.online === true ? "online" : "offline", item.is_hub === true ? "hub" : "node"];
}

/** `worktree/list`: one row per worktree, under the project it belongs to. */
function formatWorktreeRows(workspace: Record<string, JsonValue>): (readonly string[])[] {
  if (workspace.kind === "dir") return [[stringifyCell(workspace.id), stringifyCell(workspace.name), "", "", stringifyCell(workspace.path)]];
  const worktrees = Array.isArray(workspace.worktrees) ? workspace.worktrees.filter(isRecord) : [];
  return worktrees.map((tree) => [stringifyCell(workspace.id), stringifyCell(workspace.name), stringifyCell(tree.name), stringifyCell(tree.branch ?? ""), stringifyCell(tree.path)]);
}

function formatTaskRow(item: Record<string, JsonValue>): readonly string[] {
  const last = isRecord(item.last_run) ? item.last_run : {};
  const state = item.paused === true ? "paused" : last.state === "running" ? "running" : "on";
  const event = Array.isArray(item.triggers) ? item.triggers.find((x) => isRecord(x) && x.kind === "event") : undefined;
  const next = isRecord(event) && Array.isArray(event.types) ? String(event.plugin) + ":" + event.types.join(",") : item.next_at;
  return [stringifyCell(item.id), stringifyCell(item.name), state, stringifyCell(next), stringifyCell(last.state), stringifyCell(item.queued)];
}

function formatRunRow(item: Record<string, JsonValue>): readonly string[] {
  const detail = [isRecord(item.event) ? String(item.event.id) + " " + String(item.event.title) : undefined, item.reason ?? item.summary].filter(Boolean).join(" · ");
  return [stringifyCell(item.id), stringifyCell(item.planned_at), stringifyCell(item.state), stringifyCell(item.session), stringifyCell(detail)];
}

function formatBranchRow(item: Record<string, JsonValue>): readonly string[] {
  return [stringifyCell(item.name), stringifyCell(item.remote ?? ""), stringifyCell(item.worktree ?? "")];
}

function formatDoctorRow(item: Record<string, JsonValue>): readonly string[] {
  return [stringifyCell(item.scope), stringifyCell(item.name), item.ok === true ? "ok" : "fail", stringifyCell(item.reason ?? "")];
}

function formatGenericItemRow(item: Record<string, JsonValue>, keys: readonly string[]): readonly string[] {
  return keys.map((k) => stringifyCell(item[k]));
}

function textList(value: JsonValue | undefined): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

/** `session/read`: the last reply, recent turns with what was asked, and the terminal screen when asked for. */
function formatRead(result: Record<string, JsonValue>, wholeTurns: boolean): string {
  const lines: string[] = [];
  const screen = isRecord(result.screen) ? result.screen : undefined;
  if (screen !== undefined) lines.push(...textList(screen.lines));
  const turns = Array.isArray(result.turns) ? result.turns.filter(isRecord) : [];
  for (const turn of turns) {
    if (wholeTurns || turns.length > 1) {
      if (lines.length > 0) lines.push("");
      for (const text of textList(turn.user)) lines.push(`> ${text.replaceAll("\n", "\n> ")}`);
    }
    lines.push(...textList(turn.replies));
  }
  return lines.length === 0 ? "(empty)\n" : `${lines.join("\n")}\n`;
}

function formatTopicRow(item: Record<string, JsonValue>): readonly string[] {
  return ["id", "name", "main_session", "open", "waiting", "closed"].map((key) => stringifyCell(item[key]));
}

/** `topic/get`: the topic's name, then its sessions, each under the one that sent it out. */
function formatTopic(result: Record<string, JsonValue>): string {
  const topic = isRecord(result.topic) ? result.topic : {};
  const sessions = Array.isArray(result.sessions) ? result.sessions.filter(isRecord) : [];
  const depth = new Map<string, number>();
  const rows = sessions.map((session) => {
    const level = typeof session.parent === "string" ? (depth.get(session.parent) ?? 0) + 1 : 0;
    depth.set(stringifyCell(session.id), level);
    const place = [session.device, session.repo, session.branch].map((part) => stringifyCell(part ?? ""));
    return [
      stringifyCell(session.id),
      `${"  ".repeat(level)}${stringifyCell(session.title ?? session.name)}`,
      session.main === true ? "main" : "",
      stringifyCell(session.status),
      stringifyCell(session.agent),
      ...place,
    ];
  });
  const dirs: string[] = [];
  if (isRecord(topic.home)) dirs.push(`Home: ${topic.home.device_name}  ${topic.home.path ?? "(pending)"}`);
  if (Array.isArray(topic.repos))
    for (const r of topic.repos.filter(isRecord)) dirs.push(`${r.workspace}  ${r.name}  ${r.device_name}  ${r.path}  ${r.note ?? ""}${r.removed ? " (removed)" : ""}`.trimEnd());
  return `${[stringifyCell(topic.name), ...dirs].join("\n")}\n${renderTable(["SESSION", "TITLE", "ROLE", "STATUS", "AGENT", "DEVICE", "REPO", "BRANCH"], rows)}`;
}

function formatOpTable(op: string, result: Record<string, JsonValue>): string | undefined {
  if (op === "doctor/run" && Array.isArray(result.checks)) {
    const rows = result.checks.filter(isRecord).map(formatDoctorRow);
    return renderTable(["SCOPE", "CHECK", "STATE", "REASON"], rows);
  }
  if (op === "topic/get") return formatTopic(result);
  if (op === "session/task_output" || op === "session/monitor_events") return undefined;
  if (!Array.isArray(result.items)) return undefined;
  const records = result.items.filter(isRecord);
  if (op === "session/list") return renderTable(["SESSION", "NAME", "STATUS", "AGENT", "DEVICE", "TITLE"], records.map(formatSessionRow));
  if (op === "device/list") return renderTable(["DEVICE", "NAME", "PLATFORM", "STATE", "ROLE"], records.map(formatDeviceRow));
  if (op === "worktree/list") return renderTable(["WORKSPACE", "PROJECT", "WORKTREE", "BRANCH", "PATH"], records.flatMap(formatWorktreeRows));
  if (op === "task/list") return renderTable(["TASK", "NAME", "STATE", "NEXT", "LAST", "QUEUED"], records.map(formatTaskRow));
  if (op === "topic/list") return renderTable(["TOPIC", "NAME", "MAIN", "OPEN", "WAITING", "CLOSED"], records.map(formatTopicRow));
  if (op === "task/runs") return renderTable(["RUN", "PLANNED", "STATE", "SESSION", "DETAIL"], records.map(formatRunRow));
  if (op === "repo/branches") return renderTable(["BRANCH", "REMOTE", "WORKTREE"], records.map(formatBranchRow));
  if (records.length === 0) return "(empty)\n";
  const keys = Object.keys(records[0] ?? {}).slice(0, 6);
  return renderTable(
    keys.map((k) => k.toUpperCase()),
    records.map((r) => formatGenericItemRow(r, keys)),
  );
}

export function pendingCards(result: JsonValue): JsonValue[] {
  return isRecord(result) && Array.isArray(result.interactions)
    ? result.interactions.filter(isRecord).map((card) => (typeof card.id === "string" && typeof card.occurrence === "string" ? { ...card, request: cardRef(card.id, card.occurrence) } : card))
    : [];
}

/** Formats a successful operation result for stdout. */
export function formatCliSuccess(op: string, result: JsonValue, mode: OutputMode, params?: JsonValue): string {
  result = eventDetails(op, result);
  if (op === "session/get" && isRecord(result)) result = { ...result, interactions: pendingCards(result) };
  if (shouldUseJson(mode) || op === "plugin/events" || op === "plugin/get") return `${JSON.stringify(result, null, 2)}\n`;
  if (isRecord(result)) {
    if (op === "session/read") return formatRead(result, isRecord(params) && params.latest !== true);
    const table = formatOpTable(op, result);
    if (table !== undefined) return table;
  }
  return `${JSON.stringify(result, null, 2)}\n`;
}

/** The reply texts of the newest turn in a `session/read` result; none when that turn produced no text. */
export function replyOfNewestTurn(result: JsonValue): string | undefined {
  if (!isRecord(result) || !Array.isArray(result.turns)) return undefined;
  const turn = result.turns.filter(isRecord).at(-1);
  if (turn === undefined) return undefined;
  const replies = textList(turn.replies);
  return replies.length === 0 ? undefined : replies.join("\n");
}

/** One session the CLI waited on, plus the reply read after it settled. */
export type CliWaitItem = WaitItem & { readonly reply?: string; readonly interactions?: JsonValue[] };

/** One session closed by `cove close <session>...`: its outcome. */
export type CliCloseItem = { readonly session: string; readonly ok: true } | { readonly session: string; readonly ok: false; readonly error: CliError };

function waitItemJson(item: CliWaitItem): JsonValue {
  return {
    session: item.session,
    state: item.state,
    ...(item.turn === undefined ? {} : { turn: item.turn }),
    pending_interactions: item.pending_interactions,
    pending_inputs: item.pending_inputs,
    ...(item.interactions && { interactions: item.interactions }),
    ...(item.reply === undefined ? {} : { reply: item.reply }),
  };
}

/** `id state turn (still running)` on one line, then the reply when there is one. */
function waitHead(id: string, state: string, item: CliWaitItem, timedOut: boolean): string {
  const turn = item.turn === undefined ? "" : ` ${item.turn}`;
  const timeout = timedOut ? " (still running)" : "";
  const cards = item.interactions?.map((card) => JSON.stringify(card)).join("\n");
  return `${id} ${state}${turn}${timeout}${cards ? "\n" + cards : ""}${item.reply === undefined ? "" : `\n${item.reply}`}\n`;
}

function stringField(record: Record<string, JsonValue> | undefined, key: string): string | undefined {
  const value = record?.[key];
  return typeof value === "string" ? value : undefined;
}

/** `send --wait`: the message receipt and what the wait saw, or the receipt line and reply on a terminal. */
export function formatSendWait(receipt: JsonValue, item: CliWaitItem, timedOut: boolean, mode: OutputMode): string {
  if (shouldUseJson(mode)) return `${JSON.stringify({ input: receipt, wait: waitItemJson(item), timed_out: timedOut }, null, 2)}\n`;
  const input = isRecord(receipt) ? receipt : undefined;
  return waitHead(stringField(input, "input_id") ?? item.session, item.state, item, timedOut);
}

/** `create --wait`: the creation result with the first turn's outcome added. */
export function formatCreateWait(created: JsonValue, item: CliWaitItem, timedOut: boolean, mode: OutputMode): string {
  if (shouldUseJson(mode)) {
    const result = isRecord(created) ? { ...created, wait: waitItemJson(item), timed_out: timedOut } : { create: created, wait: waitItemJson(item), timed_out: timedOut };
    return `${JSON.stringify(result, null, 2)}\n`;
  }
  const session = isRecord(created) && isRecord(created.session) ? created.session : undefined;
  return waitHead(stringField(session, "id") ?? item.session, item.state, item, timedOut);
}

/** `cove wait`: one block per session, with the turn's outcome and the reply when it produced one. */
export function formatWaitItems(items: readonly CliWaitItem[], timedOut: boolean, mode: OutputMode): string {
  if (shouldUseJson(mode)) return `${JSON.stringify({ items: items.map(waitItemJson), timed_out: timedOut }, null, 2)}\n`;
  if (items.length === 0) return "(empty)\n";
  return `${items.map((item) => waitHead(item.session, item.state, item, timedOut && !item.settled).replace(/\n$/, "")).join("\n\n")}\n`;
}

function hasGuidance(name: string): name is GuideError {
  return Object.hasOwn(ERROR_GUIDE, name);
}

function errorHint(error: CliError): string | undefined {
  if (!hasGuidance(error.name)) return;
  const action = ERROR_GUIDE[error.name][1];
  const data = isRecord(error.data) ? error.data : error;
  const request = error.request_id ?? data.request_id;
  const { session } = data;
  const named = typeof session === "string" ? action.replace(SESSION_PLACEHOLDER, () => session) : action;
  return typeof request === "string" ? named.replace(REQUEST_ID_PLACEHOLDER, () => request) : named;
}

function errorText(error: CliError): string {
  const detail = error.message ? `: ${error.message}` : "";
  const data = isRecord(error.data) ? error.data : error;
  const reasons = Array.isArray(data.reasons) ? data.reasons.filter((reason) => typeof reason === "string") : [];
  const fields = [data.agent, data.device, ...reasons].filter((value) => typeof value === "string");
  const context = fields.length ? ` (${fields.join(", ")})` : "";
  const hint = errorHint(error);
  return `${error.name}${detail}${context}${hint ? `\nhint: ${hint}` : ""}\n`;
}

/** `cove close <session>...`: what happened to each session, in the order given. */
export function formatCloseItems(items: readonly CliCloseItem[], mode: OutputMode): string {
  if (shouldUseJson(mode)) return `${JSON.stringify({ items: items.map((item) => (item.ok ? item : { ...item, hint: errorHint(item.error) })) }, null, 2)}\n`;
  return items.map((item) => (item.ok ? `${item.session} closed\n` : `${item.session} failed: ${errorText(item.error)}`)).join("");
}

/** Formats a structured CLI error for stderr. */
export function formatCliError(error: CliError, mode: OutputMode): string {
  if (shouldUseJson(mode)) return `${JSON.stringify({ error, hint: errorHint(error) }, null, 2)}\n`;
  return `cove: ${errorText(error)}`;
}

function eventDetails(op: string, result: JsonValue): JsonValue {
  if (!isRecord(result)) return result;
  if (op === "plugin/events" && Array.isArray(result.items)) return { ...result, items: result.items.filter(isRecord).map((e) => ({ ...e, in_inbox: !!e.entry, delivered_to: e.session ?? null })) };
  if (op !== "plugin/get" || !isRecord(result.manifest)) return result;
  const m = result.manifest;
  const rows = (x: JsonValue | undefined) => (Array.isArray(x) ? x.filter(isRecord) : []);
  const tasks = rows(result.automations);
  const rules = rows(result.inbox);
  return {
    ...result,
    manifest: {
      ...m,
      tools: rows(m.tools).map((t) => ({ ...t, confirm: t.confirm === true })),
      events: rows(m.events).map((e) => ({ ...e, in_inbox: rules.some((r) => r.type === e.type), automations: tasks.filter((t) => Array.isArray(t.types) && t.types.includes(e.type ?? "")) })),
    },
  };
}
