// M7/M2b file panel and repository forwarding handlers (`fs/browse`, `repo/add`, `fs/list`, `fs/read`,
// `fs/write`, `fs/trash`, `fs/git_status`, `fs/git_diff`; docs/architecture/api.md §3.3, files.md).
//
// Like `worktrees.ts`, the gateway has already authenticated the caller and checked the operation.
// who may call it (`gateway/policy/`), validated params against `ops/`, claimed `request_id` (`fs/write`), and
// records the audit entry for `audit: true` operations (`repo/add`, `fs/write`, `fs/trash`).

import { NodeBrowseResultSchema } from "../../ops/fs.js";
import { OPS, type OpParams, type OpResult } from "../../ops/index.js";
import { FS_CHUNK_BYTES, FS_LEGACY_EDIT_MAX_BYTES } from "../../shared/constants.js";
import { isWindowsPlatform, joinPathFor, pathComparisonKey } from "../../shared/path-forms.js";
import { getDevice } from "../db/repos/devices.js";
import { workspacesAtPaths } from "../db/repos/workspaces.js";
import { type Outcome, ok } from "../outcome.js";
import type { Caller, CallRequest, Handled, HandlerDeps, NodeDeps } from "./context.js";
import { forwardToNode } from "./worktrees.js";

/** `_cove/fs/browse` (`audit: false`). */
export async function fsBrowse(deps: NodeDeps & Pick<HandlerDeps, "db">, _caller: Caller, params: OpParams<"fs/browse">, devicePlatform?: string): Promise<Outcome<Handled<OpResult<"fs/browse">>>> {
  const out = await forwardToNode(deps, { device: params.device, op: "fs/browse", result: NodeBrowseResultSchema, params });
  if (!out.ok) return out;
  const { drives, ...page } = out.value.result;
  const platform = devicePlatform ?? (await getDevice(deps.db, params.device))?.platform ?? "linux";
  const entries = page.items.map(({ name, is_repo, real_path }) => ({ name, is_repo, path: real_path ?? joinPathFor(platform, page.path, name) }));
  const roots = isWindowsPlatform(platform) ? drives : undefined;
  const paths = [page.path, ...entries.map((entry) => entry.path), ...(roots?.map((drive) => drive.real_path ?? drive.path) ?? [])];
  const known = await workspacesAtPaths(deps.db, params.device, paths, platform);
  function project(path: string) {
    const id = known.get(pathComparisonKey(platform, path));
    return id === undefined ? {} : { workspace: id };
  }
  const items = entries.map(({ name, is_repo, path }) => ({ name, is_repo, ...project(path) }));
  const marked = roots?.map(({ path, real_path }) => ({ path, ...project(real_path ?? path) }));
  return ok({ result: { ...page, ...project(page.path), items, ...(marked === undefined ? {} : { drives: marked }) } });
}

/** `_cove/repo/add` (`audit: true`). */
export function repoAdd(deps: NodeDeps, _caller: Caller, params: OpParams<"repo/add">): Promise<Outcome<Handled<OpResult<"repo/add">>>> {
  return forwardToNode(deps, { device: params.device, op: "repo/add", result: OPS["repo/add"].result, params });
}

/** `_cove/fs/list` (`audit: false`); gateway resolved `device` from `params.session`. */
export function fsList(deps: NodeDeps, device: string, params: OpParams<"fs/list">): Promise<Outcome<Handled<OpResult<"fs/list">>>> {
  return forwardToNode(deps, { device, op: "fs/list", result: OPS["fs/list"].result, params });
}

/** `_cove/fs/read` (`audit: false`). */
export async function fsRead(deps: NodeDeps, device: string, params: OpParams<"fs/read">): Promise<Outcome<Handled<OpResult<"fs/read">>>> {
  // Even a client requesting the entire edit limit must get a reply that fits a single frame.
  const read = params.length && params.length > FS_CHUNK_BYTES ? { ...params, length: FS_CHUNK_BYTES } : params;
  const out = await forwardToNode(deps, { device, op: "fs/read", result: OPS["fs/read"].result, params: read });
  if (!out.ok) return out;
  const result = out.value.result;
  return ok({ result: { ...result, fs_edit_max_bytes: result.fs_edit_max_bytes ?? FS_LEGACY_EDIT_MAX_BYTES } });
}

export function fsWriteChunk(deps: NodeDeps, device: string, params: OpParams<"fs/write_chunk">): Promise<Outcome<Handled<OpResult<"fs/write_chunk">>>> {
  return forwardToNode(deps, { device, op: "fs/write_chunk", result: OPS["fs/write_chunk"].result, params });
}

/**
 * `_cove/fs/write` (`audit: true`): forwards the caller's `request_id` in both params
 * and `CallRequest` so the node deduplicates retries and settles `unknown` on reconnect; `file_changed`
 * carries `current_version` untouched via `nodeOutcome`.
 */
export function fsWrite(deps: NodeDeps, device: string, params: OpParams<"fs/write">, request?: CallRequest): Promise<Outcome<Handled<OpResult<"fs/write">>>> {
  return forwardToNode(deps, { device, op: "fs/write", result: OPS["fs/write"].result, params, request });
}

/** `_cove/fs/trash` (`audit: true`). */
export function fsTrash(deps: NodeDeps, device: string, params: OpParams<"fs/trash">): Promise<Outcome<Handled<OpResult<"fs/trash">>>> {
  return forwardToNode(deps, { device, op: "fs/trash", result: OPS["fs/trash"].result, params });
}

/** `_cove/fs/git_status` (`audit: false`). */
export function fsGitStatus(deps: NodeDeps, device: string, params: OpParams<"fs/git_status">): Promise<Outcome<Handled<OpResult<"fs/git_status">>>> {
  return forwardToNode(deps, { device, op: "fs/git_status", result: OPS["fs/git_status"].result, params });
}

/** `_cove/fs/git_diff` (`audit: false`). */
export function fsGitDiff(deps: NodeDeps, device: string, params: OpParams<"fs/git_diff">): Promise<Outcome<Handled<OpResult<"fs/git_diff">>>> {
  return forwardToNode(deps, { device, op: "fs/git_diff", result: OPS["fs/git_diff"].result, params });
}
