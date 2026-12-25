// Carrying out one run (docs/architecture/schedules.md §2): the same calls an app or the command line makes, with the
// task as the caller. The run's id is the request id and the message id, so asking twice opens one session and sends
// one message.
import type { InputPart, JsonObject } from "@agent-bridge/protocol";

import type { OpParams, TASK_RUN_REASONS, TaskAction } from "../../ops/index.js";
import type { SqlDatabase } from "../../platform/db.js";
import { getDevice } from "../db/repos/devices.js";
import { getNode } from "../db/repos/nodes.js";
import { attachmentParts } from "../db/repos/task-facts.js";
import { findWorktree, workspacePath } from "../db/repos/workspaces.js";
import type { Principal } from "../gateway/policy/index.js";
import { jsonObject } from "../handlers/context.js";
import { getProvider } from "../services/repo.js";

/** The agent id of a plain terminal: its message is a command. */
export const TERMINAL_AGENT = "shell";

type CreateAction = Extract<TaskAction, { kind: "create" }>;
type Reason = (typeof TASK_RUN_REASONS)[number];

export type Answer = { readonly ok: true; readonly session: string } | { readonly ok: false; readonly error: string };

/** The hub's ways out, as the gateway has them. */
export interface LaunchPorts {
  readonly db: SqlDatabase;
  /** `_cove/session/create`; the session's id. */
  readonly create: (as: Principal, params: OpParams<"session/create">) => Promise<Answer>;
  /** ABP `session/prompt`. */
  readonly prompt: (as: Principal, params: JsonObject) => Promise<Answer>;
  /** Whether the node on this device runs a single command and reports its exit code. Absent while it is offline. */
  readonly takesCommand: (device: string) => boolean | undefined;
}

export interface Launch {
  readonly task: { readonly id: string; readonly name: string; readonly action: TaskAction };
  readonly run: string;
}

export async function launch(ports: LaunchPorts, { task, run }: Launch): Promise<Answer> {
  const { action } = task;
  const as: Principal = { kind: "task", task: task.id, run };
  if (action.kind === "send") {
    return ports.prompt(as, jsonObject({ session: action.session, input_id: run, parts: await messageParts(ports.db, action), when_busy: "queue" }));
  }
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
    ...(command ? { form: "terminal", config: { command: action.prompt } } : { config, first_input: { input_id: run, parts: await messageParts(ports.db, action) } }),
  });
}

/** Whether the task runs a command in a terminal instead of giving an agent a message. */
export function isCommand(action: TaskAction): boolean {
  return action.kind === "create" && action.agent === TERMINAL_AGENT;
}

async function messageParts(db: SqlDatabase, action: TaskAction): Promise<InputPart[]> {
  return [{ type: "text", text: action.prompt }, ...(await attachmentParts(db, action.attachments))];
}

const SAME: Readonly<Record<string, Reason>> = {
  archived: "session_closed",
  not_live: "session_closed",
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
