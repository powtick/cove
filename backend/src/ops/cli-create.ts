// The local CLI may leave launch defaults to the authenticated node and address a place by directory.
import * as z from "zod";

import { NodeAbsolutePathSchema } from "../shared/schemas/node.js";
import { SESSION_OPS } from "./session.js";
import { Id, NewWorktreeSchema, PlaceSchema } from "./types/index.js";

/** A place by the CLI's directory: there, in a worktree of its repository by name, or in a new one. */
const CliPlaceSchema = z.object({
  cwd: NodeAbsolutePathSchema,
  local_cwd: NodeAbsolutePathSchema.optional(),
  worktree: z.string().min(1).optional().describe("A worktree of the directory's repository, by name or id."),
  new_worktree: NewWorktreeSchema.omit({ workspace: true }).optional().describe("Made in the directory's repository; a new branch is based on the directory's branch."),
});

export const CliCreateParamsSchema = SESSION_OPS["session/create"].params.extend({
  device: Id.optional(),
  agent: Id.optional(),
  // A CLI place first: the app's `{ worktree }` would also match a CLI place that names one, dropping its `cwd`.
  place: z.union([CliPlaceSchema, PlaceSchema]),
});
