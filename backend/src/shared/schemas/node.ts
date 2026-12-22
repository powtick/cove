// Device identity, errors and command payloads shared with local platform and CLI code.
import { ErrorDataSchema, TimestampSchema } from "@agent-bridge/protocol";
import * as z from "zod";
import { NODE_LOCAL_FORMAT_VERSION } from "../constants.js";
import { isAbsolutePathAnyPlatform } from "../path-forms.js";
import { InstallKindSchema, PlatformSchema } from "./device.js";

import { CoveWorkspaceSchema } from "./workspace.js";

/** An absolute path in either node syntax (POSIX `/...` or Windows drive/UNC); the node resolves it natively. */
export const NodeAbsolutePathSchema = z.string().min(1).refine(isAbsolutePathAnyPlatform, { message: "must be an absolute path on the node" });

export const RepoDiscoverParamsSchema = z.object({ cwd: NodeAbsolutePathSchema });
export const RepoDiscoverResultSchema = RepoDiscoverParamsSchema.extend({ workspace: CoveWorkspaceSchema });

const Id = z.string().min(1);
const Version = z.string().min(1).describe("Semantic version of `cove`.");

/** Errors on this connection: an ABP error name plus the fields that error carries. */
export const NodeErrorSchema = ErrorDataSchema.loose();
export type NodeError = z.infer<typeof NodeErrorSchema>;

/** Local node process record shared by the node and service installer. */
export const NodeRunSchema = z.object({
  format: z.literal(NODE_LOCAL_FORMAT_VERSION),
  pid: z.int().positive(),
  started_at: TimestampSchema,
  stopped_at: TimestampSchema.optional(),
});

/** Device facts the node reports in `hello` and when joining (`POST /node/join`). */
export const NodeFactsSchema = z.object({
  node_version: Version,
  hostname: z.string(),
  platform: PlatformSchema,
  arch: z.string(),
  os_version: z.string(),
  model: z.string().optional(),
  hardware_id: z.string().optional().describe("macOS hardware UUID, Linux machine-id or Windows MachineGuid; absent when unreadable."),
  install: InstallKindSchema,
});

export const AgentSetupParamsSchema = z.object({
  kind: z.enum(["install", "update", "login"]),
  agent: Id,
  session: Id.optional().describe("Allocated by the hub, so early login hints can be routed before the setup reply."),
});
export type AgentSetupParams = z.infer<typeof AgentSetupParamsSchema>;

/**
 * `worktree/discard`: a session failed to start in a worktree just made for it; the node takes the worktree away
 * again if nothing has touched it since (api.md §3.2).
 */
export const WorktreeDiscardParamsSchema = z.object({ made_by: Id.describe("The request id of the `worktree/create` step that made it.") });
export const WorktreeDiscardResultSchema = z.object({
  discarded: z.boolean().describe("false: it was touched, or the node no longer knows what it started from, so it stays."),
});
