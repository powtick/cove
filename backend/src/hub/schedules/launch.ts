// Carrying out one run (docs/architecture/schedules.md §2): the same calls an app or the command line makes, with the
// task as the caller. The run's id is the request id and the message id, so asking twice opens one session and sends
// one message.
import { type FirstInput, type InputPart, type JsonObject, jsonEqual } from "@agent-bridge/protocol";

import { type OpParams, type TASK_RUN_REASONS, type TaskAction, TERMINAL_AGENT } from "../../ops/index.js";
import type { SqlDatabase, SqlRunner } from "../../platform/db.js";
import { getDevice } from "../db/repos/devices.js";
import { getNode } from "../db/repos/nodes.js";
import { sessionFacts } from "../db/repos/sessions.js";
import { attachmentParts } from "../db/repos/task-facts.js";
import type { TaskDefinition } from "../db/repos/tasks.js";
import { findWorktree, workspacePath } from "../db/repos/workspaces.js";
import type { Principal } from "../gateway/policy/index.js";
import { jsonObject } from "../handlers/context.js";
import { getProvider } from "../services/repo.js";
import { sessionSummary } from "../sessions/model.js";

type CreateAction = Extract<TaskAction, { kind: "create" }>;
type Reason = (typeof TASK_RUN_REASONS)[number];

export type Answer = { readonly ok: true; readonly session: string } | { readonly ok: false; readonly error: string };

/** The hub's ways out, as the gateway has them. */
export interface LaunchPorts {
  readonly db: SqlDatabase;
  /** `_cove/session/create`; the session's id. */
  readonly create: (as: Principal, params: OpParams<"session/create">) => Promise<Answer>;
  /** `_cove/session/resume`. */
  readonly resume: (as: Principal, params: OpParams<"session/resume">) => Promise<Answer>;
  /** ABP `session/prompt`. */
  readonly prompt: (as: Principal, params: JsonObject) => Promise<Answer>;
  /** Whether the node on this device runs a single command and reports its exit code. Absent while it is offline. */
  readonly takesCommand: (device: string) => boolean | undefined;
}

export interface Launch {
  readonly task: Pick<TaskDefinition, "name" | "action" | "triggers"> & { readonly id: string };
  readonly run: string;
  /** The session the task goes on in, and whether the hub is closing it. */
  readonly goesOnIn?: { readonly session: string; readonly closing: boolean } | undefined;
}

export async function launch(ports: LaunchPorts, { task, run, goesOnIn }: Launch): Promise<Answer> {
  const { action } = task;
  if (!(await allowsEventInput(ports.db, task, goesOnIn?.session))) return { ok: false, error: "invalid_params" };
  const as: Principal = { kind: "task", task: task.id, run };
  if (action.kind === "send") {
    const input = { input_id: run, parts: await messageParts(ports.db, action) };
    if ((await sessionFacts(ports.db, action.session))?.archived) return ports.resume(as, { session: action.session, request_id: run, first_input: input });
    return ports.prompt(as, jsonObject({ session: action.session, ...input, when_busy: "queue" }));
  }
  const parts = await messageParts(ports.db, action);
  const answer = goesOnIn && (await goOn(ports, as, goesOnIn, { input_id: run, parts }));
  if (answer && (answer.ok || !REPLACED.has(answer.error))) return answer;
  const command = isCommand(action);
  if (command && ports.takesCommand(action.device) === false) return { ok: false, error: "node_outdated" };
  const { device, agent, form, workspace, worktree, new_worktree, subdir, service, config } = action;
  return ports.create(as, {
    request_id: run,
    device,
    agent,
    title: task.name,
    place: new_worktree ? { new_worktree: { workspace } } : worktree === undefined ? { workspace } : { worktree },
    ...(form !== undefined && { form }),
    ...(subdir !== undefined && { subdir }),
    ...(service !== undefined && { service }),
    ...(command ? { form: "terminal", config: { command: action.prompt } } : { config, first_input: { input_id: run, parts } }),
  });
}

/** What says that an archived session cannot go on: the run opens a new one. Anything else would stop that one too. */
const REPLACED: ReadonlySet<string> = new Set(["not_found", "not_resumable", "location_required", "launch_failed", "file_exists", "branch_exists", "git_failed"]);

/** Writes to the session the task goes on in; one in the archive is resumed with the message. */
async function goOn(ports: LaunchPorts, as: Principal, { session, closing }: NonNullable<Launch["goesOnIn"]>, first: FirstInput): Promise<Answer> {
  const facts = await sessionFacts(ports.db, session);
  if (!facts) return { ok: false, error: "not_found" };
  if (facts.archived) return ports.resume(as, { request_id: `${first.input_id}/resume`, session, first_input: first });
  // On its way to the archive: whatever is sent to it now is lost.
  if (closing) return { ok: false, error: "not_live" };
  return ports.prompt(as, jsonObject({ session, ...first, when_busy: "queue" }));
}

/** Answers of a session on its way into the archive or out of it: a moment later it can be resumed or written to. */
export const MOVING: ReadonlySet<string> = new Set(["archived", "not_live", "already_live"]);

/** Event data must go through a message input. Check the effective definition on save and
 * again before dispatch, including restored tasks and a reused session. */
export async function allowsEventInput(db: SqlRunner, { triggers, action }: Pick<TaskDefinition, "triggers" | "action">, continued?: string): Promise<boolean> {
  if (!triggers.some((trigger) => trigger.kind === "event")) return true;
  return acceptsMessages(db, action, continued);
}
export async function acceptsMessages(db: SqlRunner, action: TaskAction, continued?: string) {
  if (action.kind === "create" && (isCommand(action) || action.config.command !== undefined)) return false;
  const target = action.kind === "send" ? action.session : continued;
  if (!target) return true;
  const summary = await sessionSummary(db, target);
  return summary !== undefined && summary.agent.id !== TERMINAL_AGENT;
}

/** Whether the task runs a command in a terminal instead of giving an agent a message. */
export function isCommand(action: TaskAction): boolean {
  return action.kind === "create" && action.agent === TERMINAL_AGENT;
}

/** Whether its runs have a session one can go on in. */
export function opensConversation(action: TaskAction): boolean {
  return action.kind === "create" && !isCommand(action);
}

/** Whether both start a session the same way: then it can go on after the change. */
export function startsAlike(a: TaskAction, b: TaskAction): boolean {
  const start = ({ prompt: _prompt, attachments: _attachments, ...rest }: TaskAction) => jsonObject(rest);
  return jsonEqual(start(a), start(b));
}

async function messageParts(db: SqlDatabase, action: TaskAction): Promise<InputPart[]> {
  return [{ type: "text", text: action.prompt }, ...(await attachmentParts(db, action.attachments))];
}

const SAME: Readonly<Record<string, Reason>> = {
  archived: "session_closed",
  not_live: "session_closed",
  already_live: "session_closed",
  unknown_session: "session_closed",
  service_not_for_agent: "service_removed",
  // The message may have arrived before the node went away, but nothing here can tell.
  result_unknown: "host_unreachable",
};

/** Why a launch failed, as the run records it: known names, else the error itself. */
export async function failureReason(db: SqlDatabase, action: TaskAction, error: string): Promise<string> {
  if (error !== "not_found") return SAME[error] ?? error;
  return action.kind === "send" ? "session_closed" : missing(db, action);
}

/** What of the task's target is gone. */
async function missing(db: SqlDatabase, action: CreateAction): Promise<Reason> {
  const node = await getNode(db, action.device);
  if (!node || node.removed_at !== null || !(await getDevice(db, action.device))) return "device_removed";
  if (action.service !== undefined && !(await getProvider(db, action.service))) return "service_removed";
  const place = action.worktree === undefined ? await workspacePath(db, action.device, action.workspace) : await findWorktree(db, action.device, action.worktree);
  return place === undefined ? "workspace_gone" : "launch_failed";
}
