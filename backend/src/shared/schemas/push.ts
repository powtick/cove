import { InteractionKindSchema } from "@agent-bridge/protocol";
import * as z from "zod";

const Id = z.string().min(1);

export const AppleTeamIdSchema = z.string().regex(/^[A-Z0-9]{10}$/);
export const AppleBundleIdSchema = z.string().regex(/^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/);

export const ApnsConfigSchema = z.object({
  team_id: AppleTeamIdSchema,
  key_id: z.string().regex(/^[A-Z0-9]{10}$/),
  bundle_id: AppleBundleIdSchema,
});
export type ApnsConfig = z.infer<typeof ApnsConfigSchema>;

/** The authenticated routing fields shared by alerts, replacements and withdrawals. */
export const PushLocationSchema = z.object({ domain: Id, session: Id, request: Id, occurrence: Id });
export type PushLocation = z.infer<typeof PushLocationSchema>;

export const PushKindSchema = z.enum(["pending", "done", "error"]);
export type PushKind = z.infer<typeof PushKindSchema>;

export const PushBodySchema = z.object({
  event: z
    .object({ plugin: Id, count: z.int().positive(), entry: Id.optional(), type: Id.optional() })
    .optional()
    .describe("Plugin name and event type or count. Open the inbox when there is no single entry."),
  agent: Id.optional().describe("The session agent id."),
  interaction_kind: InteractionKindSchema.optional().describe("The kind of the pending interaction."),
  background: z
    .object({
      task: Id.describe("ID of the failed item or the sub-agent asking for input."),
      kind: Id.describe("ABP background kind, including subagent."),
      root_agent: Id.optional().describe("Outermost agent to open, including the target itself for a direct sub-agent."),
    })
    .optional(),
  task: z
    .object({ id: Id, reason: z.string().optional().describe("Why the run failed, a `TaskRun.reason`.") })
    .optional()
    .describe("A scheduled task's run that no session event tells about: a command that ended, or a launch that failed. `session` is the run's session, or the task when it has none."),
  title: z.string(),
  device: z.string(),
  preview: z.string().optional(),
});
export type PushBody = z.infer<typeof PushBodySchema>;

export const PushMessageSchema = PushLocationSchema.extend({
  id: Id,
  kind: PushKindSchema,
  action: z.enum(["posted", "updated", "withdrawn"]),
  previous_id: Id.optional(),
  key_id: Id,
  sealed: z.object({ ephemeral_key: z.string(), salt: z.string(), nonce: z.string(), ciphertext: z.string() }).optional(),
});
export type PushMessage = z.infer<typeof PushMessageSchema>;
