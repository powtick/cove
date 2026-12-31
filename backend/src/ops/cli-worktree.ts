// The local CLI names a repository by a directory, as `cove create` does (agent-comms.md): the hub turns `cwd` into
// the workspace it is in, on the caller's device unless `device` names another, and bases a new branch on the
// directory's branch.
import * as z from "zod";

import { NodeAbsolutePathSchema } from "../shared/schemas/node.js";
import { Id } from "./types/index.js";
import { WORKTREE_OPS } from "./worktree.js";

/** Where the CLI runs: `cwd` as typed, and `local_cwd` with links resolved when `device` is named. */
export const CliCwdSchema = z.object({
  cwd: NodeAbsolutePathSchema,
  local_cwd: NodeAbsolutePathSchema.optional(),
  implicit_cwd: z.literal(true).optional(),
});
const CliHereSchema = CliCwdSchema.extend({ device: Id.optional() });
export type CliHere = z.infer<typeof CliHereSchema>;

export const CliRepoBranchesParamsSchema = WORKTREE_OPS["repo/branches"].params.omit({ workspace: true }).extend(CliHereSchema.shape);

export const CliWorktreeCreateParamsSchema = WORKTREE_OPS["worktree/create"].params.omit({ workspace: true }).extend(CliHereSchema.shape);

export const CliWorktreeRemoveParamsSchema = WORKTREE_OPS["worktree/remove"].params.extend(CliHereSchema.shape);
