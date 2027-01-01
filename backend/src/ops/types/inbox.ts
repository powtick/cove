// What waits for the person, one entry each (docs/architecture/inbox.md).
import { openEnum, TimestampSchema } from "@agent-bridge/protocol";
import * as z from "zod";

import { PushBodySchema } from "../../shared/schemas/push.js";
import { Id, Version } from "./common.js";

export const InboxEntrySchema = z
  .object({
    id: Id,
    kind: openEnum(["pending", "error", "done"], "What it is about: a request, something that failed, or work that ended."),
    state: openEnum(["open", "later", "done"], "`open`, put off for `later`, or ticked off (`done`: only in the answer that says so, the list leaves it out)."),
    version: Version,
    session: Id.optional().describe("The session it is about; absent for a run that has none."),
    task: Id.optional().describe("The scheduled task whose run it is about."),
    topic: Id.optional().describe("The topic its session is in."),
    request: z.string().describe("The interaction, turn, message or run it is about; with `occurrence`, as in a notification."),
    occurrence: z.string(),
    plugin: Id.optional(),
    plugin_account: z.string().optional(),
    plugin_name: z.string().optional(),
    plugin_icon: z.string().optional(),
    event: z
      .object({ type: Id, actor: z.string().optional(), source: z.string().optional(), test: z.boolean(), count: z.int().positive() })
      .optional()
      .describe("The latest event in this group, identified by request."),
    interaction_kind: z.string().optional().describe("Of a request: the kind of card."),
    waits: z.boolean().describe("The agent stands still until it is answered, so it cannot be ticked off."),
    background: PushBodySchema.shape.background,
    reason: z.string().optional().describe("Why a run failed (`TaskRun.reason`)."),
    preview: z.string().optional().describe("The question, what a permission is asked for, the first sentence of the reply, or what went wrong, as written."),
    title: z.string().describe("The session's title, or the task's name."),
    device: z.string().optional().describe("The name of the device it is on."),
    agent: z.string().optional().describe("The agent's id."),
    at: TimestampSchema.describe("When it happened; the list is in this order, newest first."),
    seen: z.boolean().describe("The person has looked at it since."),
  })
  .describe("One matter that waits for the person.");
export type InboxEntry = z.infer<typeof InboxEntrySchema>;
