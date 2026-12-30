// A session as the session list shows it, and where a new one runs (api.md §1.6, §3.2).
import { SessionSummarySchema, TimestampSchema } from "@agent-bridge/protocol";
import * as z from "zod";

import { CoveActorSchema } from "./actor.js";
import { Id } from "./common.js";
import { ServiceSwitchReasonSchema } from "./switch-reason.js";
import { NewWorktreeSchema } from "./worktree.js";

export const COVE_EXT = "_cove";
/** SessionSummary.ext._cove.origin on a terminal acquired from its running agent. */
export const ADOPTED_ORIGIN = "adopted";

export const PendingSwitchSchema = z
  .object({ service: Id.nullable().describe("`null`: the agent's own subscription."), model: z.string().optional(), effort: z.string().optional() })
  .describe("A subscription or provider selection with its model and effort.");

export const ServiceSwitchReceiptSchema = z
  .object({
    id: Id,
    at: TimestampSchema,
    input_id: Id.describe("The prompt that triggered the switch. A failed switch does not submit this input."),
    target: PendingSwitchSchema,
    outcome: z.enum(["switched", "failed"]),
    reason: ServiceSwitchReasonSchema.optional(),
    restored: PendingSwitchSchema.optional().describe("The previous selection if the hub confirmed it is still in effect."),
  })
  .describe("One service switch in the session history. A successful switch also stamps the triggering input.");
export type ServiceSwitchReceipt = z.infer<typeof ServiceSwitchReceiptSchema>;

export const CoveSessionSchema = z
  .object({
    summary: SessionSummarySchema,
    background: z
      .object({
        count: z.int().nonnegative().describe("Known unfinished top-level items, including foreground sub-agents."),
        status: z
          .enum(["waiting", "failed", "running"])
          .optional()
          .describe("Waiting for an agent interaction, otherwise running while any outer item is live, otherwise failed if a failure is known."),
      })
      .optional(),
    device: Id,
    created_by: CoveActorSchema,
    origin: z.object({ task: Id, run: Id }).optional().describe("The scheduled task run that opened it."),
    service: Id.optional(),
    worktree: z.object({ id: Id, path: z.string(), branch: z.string().optional() }).optional().describe("The directory it was opened in."),
    branch_gone: z.boolean().describe("The worktree's branch was deleted."),
    opened_at: TimestampSchema.describe("Opened or resumed; active sessions are listed by it."),
    archived_at: TimestampSchema.optional().describe("Archived sessions are listed by it, newest first."),
    seen_at: TimestampSchema.optional().describe("How far the caller has seen; later activity makes it “to review”."),
    pending_switch: PendingSwitchSchema.optional(),
    home_topic: Id.optional().describe("Topic whose home this session runs in, including dissolved topics."),
    home_name: z.string().optional().describe("Current topic name or last name at dissolution."),
    topic: Id.optional().describe("The topic it is in. One that is not in `topic/list` any more counts as none."),
    replaced_by: Id.optional().describe("The session that took over from it as the main one of its topic."),
  })
  .describe("One entry of `_cove/session/list`.");
export type CoveSession = z.infer<typeof CoveSessionSchema>;

export const PlaceSchema = z
  .union([
    z.object({ worktree: Id }).describe("An existing worktree."),
    z.object({ new_worktree: NewWorktreeSchema }).describe("A new worktree; the hub makes it first."),
    z.object({ workspace: Id }).describe("A plain directory (not a git repository)."),
  ])
  .describe("Where a new session runs.");
export type Place = z.infer<typeof PlaceSchema>;
