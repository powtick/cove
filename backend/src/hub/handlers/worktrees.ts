// `_cove/worktree/*`, `_cove/repo/*`, `_cove/fs/search` and `_cove/request/get` (docs/architecture/api.md §1.4,
// §3.3). The list is the hub's cache of what nodes report; making and removing worktrees, listing branches and
// searching files are the node's work, handed to it over the control connection with the request id, so a lost
// answer can be settled when the node is back.
import type * as z from "zod";

import { CODE_USED_OPS, ERRORS, isErrorName, OPS, type OpParams, type OpResult, opMethod, worktreeNameFor } from "../../ops/index.js";
import { workspacePageAfter, workspacePageToken } from "../../ops/workspace-order.js";
import { PAGE_DEFAULT_LIMIT } from "../../shared/constants.js";
import { listDeviceIds } from "../db/repos/devices.js";
import { getRequest } from "../db/repos/requests.js";
import { codeUsed } from "../db/repos/tokens.js";
import { listedWorkspace, listWorkspaces, workspaceDevice, workspaceSessions, worktreeDevice } from "../db/repos/workspaces.js";
import { storedRefusal } from "../gateway/requests.js";
import { type Outcome, ok, refuse } from "../outcome.js";
import type { InFlightLaunches } from "../sessions/launches.js";
import { type Caller, type CallRequest, type Handled, type HandlerDeps, jsonObject, type NodeAnswer, type NodeDeps, type NodeOp } from "./context.js";

type Deps = HandlerDeps & NodeDeps;

/** A node's answer as the operation's outcome; the result is checked against the operation's schema at this boundary. */
export function nodeOutcome<R>(schema: z.ZodType<R>, answer: NodeAnswer, request?: CallRequest): Outcome<R> {
  switch (answer.kind) {
    case "unreachable":
      return refuse("host_unreachable");
    case "lost":
      return request === undefined ? refuse("host_unreachable") : refuse("result_unknown", { request_id: request.request_id });
    case "error": {
      const { name: _name, retryable: _retryable, ...fields } = answer.data;
      const name = isErrorName(answer.name) ? answer.name : "internal";
      return Object.keys(fields).length === 0 ? refuse(name) : refuse(name, fields);
    }
    case "ok": {
      const parsed = schema.safeParse(answer.result);
      return parsed.success ? ok(parsed.data) : refuse("internal");
    }
  }
}

/** Work handed to the node on `device`, its result checked against `result`. */
interface NodeWork<R> {
  readonly device: string;
  readonly op: NodeOp;
  readonly result: z.ZodType<R>;
  readonly params: object;
  readonly request?: CallRequest | undefined;
}

export async function forwardToNode<R>(deps: NodeDeps, work: NodeWork<R>): Promise<Outcome<Handled<R>>> {
  const out = nodeOutcome(work.result, await deps.nodes.call(work.device, work.op, jsonObject(work.params), work.request), work.request);
  return out.ok ? ok({ result: out.value }) : out;
}

export async function worktreeList(deps: Deps, params: OpParams<"worktree/list">): Promise<Outcome<Handled<OpResult<"worktree/list">>>> {
  const cursor = deps.cursor("worktrees");
  const all = await listDeviceIds(deps.db);
  const devices = params.device === undefined ? all : all.filter((d) => d === params.device);
  const after = workspacePageAfter(params.after);
  if (after === null) return refuse("invalid_params");
  const limit = params.limit ?? PAGE_DEFAULT_LIMIT;
  const rows = await listWorkspaces(deps.db, { devices, after, limit: limit + 1 });
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  return ok({ result: { items: items.map(listedWorkspace), cursor, ...(rows.length > limit && last !== undefined ? { next: workspacePageToken(last.device, last.position) } : {}) } });
}

/** A worktree the caller did not name gets two words picked by the request id, the same on every retry. */
export async function worktreeCreate(deps: Deps, _caller: Caller, params: OpParams<"worktree/create">, request?: CallRequest): Promise<Outcome<Handled<OpResult<"worktree/create">>>> {
  const device = await workspaceDevice(deps.db, params.workspace);
  if (device === undefined) return refuse("not_found");
  const named = { ...params, name: params.name ?? worktreeNameFor(params.request_id) };
  return forwardToNode(deps, { device, op: "worktree/create", result: OPS["worktree/create"].result, params: named, request });
}

export async function repoBranches(deps: Deps, params: OpParams<"repo/branches">): Promise<Outcome<Handled<OpResult<"repo/branches">>>> {
  const device = await workspaceDevice(deps.db, params.workspace);
  if (device === undefined) return refuse("not_found");
  return forwardToNode(deps, { device, op: "repo/branches", result: OPS["repo/branches"].result, params });
}

export async function repoMove(deps: Deps, params: OpParams<"repo/move">): Promise<Outcome<Handled<OpResult<"repo/move">>>> {
  const device = await workspaceDevice(deps.db, params.workspace);
  if (device === undefined) return refuse("not_found");
  return forwardToNode(deps, { device, op: "repo/move", result: OPS["repo/move"].result, params });
}

export async function repoRemove(deps: Deps & { launches: InFlightLaunches }, params: OpParams<"repo/remove">): Promise<Outcome<Handled<OpResult<"repo/remove">>>> {
  const device = await workspaceDevice(deps.db, params.workspace);
  if (device === undefined) return refuse("not_found");
  if (!deps.live.node(device)?.online) return refuse("host_unreachable");
  // A launch can finish after the SQL snapshot or start while the query is in flight.
  const pending = deps.launches.pendingIn(device, params.workspace);
  const sessions = (await workspaceSessions(deps.db, device, params.workspace)) || pending || deps.launches.pendingIn(device, params.workspace);
  if (sessions > 0) return refuse("repo_has_sessions", { sessions });
  return forwardToNode(deps, { device, op: "repo/remove", result: OPS["repo/remove"].result, params });
}

export async function worktreeRemove(deps: Deps, _caller: Caller, params: OpParams<"worktree/remove">): Promise<Outcome<Handled<OpResult<"worktree/remove">>>> {
  const device = await worktreeDevice(deps.db, params.worktree);
  if (device === undefined) return refuse("not_found");
  return forwardToNode(deps, { device, op: "worktree/remove", result: OPS["worktree/remove"].result, params });
}

/** `fs/search` runs on the session's device; the gateway resolved and authorized the session. */
export async function fsSearch(deps: Deps, device: string, params: OpParams<"fs/search">): Promise<Outcome<Handled<OpResult<"fs/search">>>> {
  return forwardToNode(deps, { device, op: "fs/search", result: OPS["fs/search"].result, params });
}

const CODE_ISSUE_METHODS = new Set(Object.keys(CODE_USED_OPS).map(opMethod));

export async function requestGet(deps: HandlerDeps, caller: Caller, params: OpParams<"request/get">): Promise<Outcome<Handled<OpResult<"request/get">>>> {
  const row = await getRequest(deps.db, caller.scope, params.request_id);
  if (row === undefined) return refuse("not_found");
  const base = { state: row.state, op: row.op };
  if (row.state === "done" && caller.client && CODE_ISSUE_METHODS.has(row.op)) {
    const used = await codeUsed(deps.db, { client: caller.client, request_id: params.request_id }, deps.clock.now());
    return ok({ result: { ...base, ...(used !== undefined && { code_used: used }) } });
  }
  if (row.state === "done") return ok({ result: { ...base, ...(row.result === null ? {} : { result: row.result }) } });
  if (row.state !== "failed") return ok({ result: base });
  const failure = storedRefusal(row.result);
  if (failure.ok) return ok({ result: base });
  const error = { name: failure.error, retryable: ERRORS[failure.error].retryable, ...failure.data };
  return ok({ result: { ...base, error } });
}
