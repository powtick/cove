// Repositories and worktrees on a device (docs/architecture/api.md §3.3). The hub hands them to the node.
import * as z from "zod";

import { CoveWorkspaceSchema, WorktreeSchema } from "../shared/schemas/workspace.js";
import { defineOp } from "./define.js";
import { Empty, Id, NewWorktreeSchema, page, pageParams, RepoBranchSchema, RequestId, watchedPage } from "./types/index.js";

/** Selecting an existing worktree for `create --worktree` or `worktree rm`. */
export const WORKTREE_LOOKUP_ERRORS = ["not_found", "not_a_repo", "conflict"] as const;

export const WORKTREE_OPS = {
  "worktree/list": defineOp({
    description: "Repositories and directories with their worktrees, by device and then by position in the node's registry.",
    params: z.object({ device: Id.optional(), ...pageParams }),
    result: watchedPage(CoveWorkspaceSchema),
    callers: ["client", "cli"],
    paged: true,
    topic: "worktrees",
    milestone: "M1",
    audit: false,
  }),
  "worktree/create": defineOp({
    description: "Makes a worktree on a new branch, or on an existing local or remote one.",
    params: NewWorktreeSchema.extend({ request_id: RequestId }),
    result: z.object({ worktree: WorktreeSchema }),
    errors: ["file_exists", "branch_exists", "branch_checked_out", "not_a_repo", "git_failed", "host_unreachable"],
    callers: ["client", "cli"],
    milestone: "M1",
    audit: true,
  }),
  "worktree/remove": defineOp({
    description: "Removes a worktree; never deletes its branch. With uncommitted changes it needs `force`.",
    params: z.object({ worktree: Id, force: z.boolean().optional() }),
    result: Empty,
    errors: [...WORKTREE_LOOKUP_ERRORS, "host_unreachable", "is_main_worktree", "worktree_has_sessions", "uncommitted_changes", "git_failed"],
    callers: ["cli"],
    milestone: "M1",
    audit: true,
  }),
  "repo/branches": defineOp({
    description: "Local and remote branches of a repository, with the worktree each is checked out in. `query` keeps names containing it, ignoring case.",
    params: z.object({ workspace: Id, query: z.string().optional(), ...pageParams }),
    result: page(RepoBranchSchema),
    errors: ["not_a_repo", "host_unreachable"],
    callers: ["client", "cli"],
    paged: true,
    milestone: "M1",
    audit: false,
  }),
  "repo/move": defineOp({
    description: "Moves a project before another on the same device, or to the end when before is omitted.",
    params: z.object({ workspace: Id, before: Id.optional() }),
    result: Empty,
    errors: ["host_unreachable"],
    callers: ["client", "cli"],
    milestone: "M1",
    audit: true,
  }),
  "repo/remove": defineOp({
    description: "Unregisters a project on its device, keeping its directory, worktrees and archived sessions.",
    params: z.object({ workspace: Id }),
    result: Empty,
    errors: ["repo_has_sessions", "host_unreachable"],
    callers: ["client", "cli"],
    milestone: "M1",
    audit: true,
  }),
  "repo/add": defineOp({
    description: "Registers a directory on a device as a workspace. With create, makes only the final folder under an existing parent.",
    params: z.object({ device: Id, path: z.string().min(1), create: z.boolean().optional() }),
    result: z.object({ workspace: CoveWorkspaceSchema }),
    errors: ["file_exists", "path_denied", "host_unreachable"],
    callers: ["client", "cli"],
    milestone: "M7",
    audit: true,
  }),
} as const;
