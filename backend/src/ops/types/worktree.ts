// Branches of a repository and what a new worktree checks out (api.md §3.3).
import * as z from "zod";

import { Id } from "./common.js";

export const RepoBranchSchema = z
  .object({
    name: z.string().describe("What `existing` takes: a local branch, or a remote one as `<remote>/<branch>`."),
    remote: z.string().optional().describe("Set on a remote branch. One with a local branch of the same name is listed only as that local branch."),
    worktree: Id.optional().describe("The worktree it is checked out in."),
  })
  .describe("A branch of a repository: local ones by name, then remote ones by name.");

/** What a worktree's name must match: it is the directory's name, and the default name of a new branch. */
export const WORKTREE_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export const WorktreeNameSchema = z.string().regex(WORKTREE_NAME_RE).describe("1–64 lower-case ASCII letters, digits, `-` or `_`, starting with a letter or digit.");

export const ExistingBranchSchema = z
  .strictObject({
    existing: z.string().min(1).describe("A local branch, or a remote one as `<remote>/<branch>`: that gets a local branch of the same name tracking it."),
  })
  .describe("Check out an existing branch.");

export const NewBranchSchema = z
  .strictObject({
    new: z.string().min(1).optional().describe("Default: the worktree's name."),
    base: z.string().min(1).optional().describe("Default: the repository's current branch."),
  })
  .describe("Make a new branch.");

// Both options are strict: an empty or misspelt `existing`, or `existing` beside `new`, is refused rather than read as
// a new branch.
export const WorktreeBranchSchema = z.union([ExistingBranchSchema, NewBranchSchema]).describe("The branch a new worktree checks out: an existing one, or a new one.");
export type WorktreeBranch = z.infer<typeof WorktreeBranchSchema>;

export const NewWorktreeSchema = z
  .object({
    workspace: Id,
    name: WorktreeNameSchema.optional().describe("Default: two words picked by the request id."),
    branch: WorktreeBranchSchema.optional().describe("Default: a new branch named after the worktree, from the repository's current branch."),
  })
  .describe("A worktree to make, in `<the device's worktree root>/<the repository's directory>/<name>`.");
export type NewWorktree = z.infer<typeof NewWorktreeSchema>;
