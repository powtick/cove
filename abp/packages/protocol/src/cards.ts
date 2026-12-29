/**
 * The capabilities this version defines, by level, and the parameter
 * objects of those that have parameters. Each one has a card in
 * `spec/capabilities/`.
 */
import * as z from "zod";

import { PositiveSchema } from "./schema.js";
import { ConfigOptionSchema, SupportLevelSchema } from "./session.js";

/** Bridge capabilities, in `initialize`. */
export const BRIDGE_CAPABILITIES = ["bridge.sessions@1", "bridge.lifecycle@1", "bridge.import@1", "bridge.hosts@1", "bridge.hosted_store@1", "bridge.terminal_takeover@1"] as const;

/** Session capabilities, in `Session.capabilities`. */
export const SESSION_CAPABILITIES = [
  "session.meta@1",
  "session.adopt@1",
  "session.prompt@1",
  "session.queue@1",
  "session.queue_edit@1",
  "session.steering@1",
  "session.interrupt@1",
  "session.agent_message@1",
  "session.background_stop@1",
  "session.background_wake@1",
  "session.rewind@1",
  "session.fork@1",
  "session.config@1",
  "session.commands@1",
  "session.actions@1",
  "session.todos@1",
  "session.status@1",
  "status.background@1",
  "item.subagent@1",
  "item.monitor@1",
  "item.schedule@1",
  "stream.delta@1",
  "input.attachments@1",
  "input.mentions@1",
  "interaction.permission@1",
  "interaction.question@1",
  "interaction.plan_approval@1",
  "interaction.form@1",
  "interaction.dialog@1",
  "interaction.edit_input@1",
  "interaction.release@1",
  "item.full_content@1",
  "history.fold@1",
  "sync.filter@1",
  "terminal.view@1",
  "terminal.input@1",
] as const;

export const LifecycleParamsSchema = z
  .object({
    agents: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        config: z.array(ConfigOptionSchema).describe("Launch settings."),
        version: z.string().optional().describe("Version installed here, as the product found out."),
        support: SupportLevelSchema.optional(),
        unavailable: z
          .object({
            reasons: z.array(z.string()).describe("`not_installed`, `hook_missing`, `auth_required`, … (open)."),
            message: z.string().optional(),
          })
          .optional()
          .describe("Why a session cannot be created now."),
        external_auth: z
          .boolean()
          .optional()
          .describe("The product can supply credentials for this agent at launch: `session/create` with `external_auth: true` proceeds even when `unavailable.reasons` only names `auth_required`."),
        command: z.boolean().optional().describe("Takes a `command` launch setting: the session runs that one command and ends with it."),
      }),
    ),
  })
  .describe("Parameters of `bridge.lifecycle@1`: the agents a session can be created for.");
export type LifecycleParams = z.infer<typeof LifecycleParamsSchema>;

export const ImportParamsSchema = z
  .object({ agents: z.array(z.string()).describe("The agents whose history can be imported.") })
  .describe("Parameters of `bridge.import@1`: agents whose history can be imported.");
export type ImportParams = z.infer<typeof ImportParamsSchema>;

export const QueueParamsSchema = z
  .object({
    recall: z.enum(["last", "all"]).optional().describe("Native queue edit and promotion scope. Absent for a bridge-only queue."),
    joins: z.enum(["next_turn", "tool_boundary"]).optional().describe("When a queued prompt is read."),
    interrupt: z.enum(["send", "return"]).optional().describe("Where native queued prompts go on interrupt."),
  })
  .describe("Parameters of `session.queue@1`.");
export type QueueParams = z.infer<typeof QueueParamsSchema>;

export const SteeringParamsSchema = z
  .object({
    joins: z.enum(["immediate", "tool_boundary"]).describe("When steering joins the turn: right away, or at the next tool call boundary (else it becomes the next turn)."),
  })
  .describe("Parameters of `session.steering@1`.");
export type SteeringParams = z.infer<typeof SteeringParamsSchema>;

export const AgentMessageParamsSchema = z
  .object({
    while_running: z.enum(["queue", "reject"]).describe("Whether a running sub-agent can queue a message or the request is refused."),
  })
  .describe("Parameters of `session.agent_message@1`.");
export type AgentMessageParams = z.infer<typeof AgentMessageParamsSchema>;

export const BackgroundStopParamsSchema = z
  .object({
    per_task: z.array(z.enum(["shell", "subagent", "monitor", "schedule"])).describe("Kinds that can be stopped individually. Empty for a bulk-only adapter."),
    stop_all: z.boolean().describe("Can stop every background shell command together."),
  })
  .describe("Parameters of `session.background_stop@1`.");
export type BackgroundStopParams = z.infer<typeof BackgroundStopParamsSchema>;

export const AnswerParamsSchema = z
  .object({
    accepts_reason: z.boolean().optional().describe("A `reason` reaches the agent."),
    subagent_source: z.enum(["hook", "screen_only"]).optional().describe("Source of sub-agent attribution for permissions. Absent gives no guarantee."),
    multi_select: z.boolean().optional().describe("For questions: several options can be chosen."),
    multi_question: z.boolean().optional().describe("For questions: several questions at once."),
    free_text: z.boolean().optional().describe("For questions: free text answers."),
    skip_questions: z.boolean().optional().describe("For questions: `accept` may leave some questions of a set unanswered, as skipping them at the terminal does."),
  })
  .describe("Parameters of the `interaction.*@1` answer capabilities.");
export type AnswerParams = z.infer<typeof AnswerParamsSchema>;

export const AttachmentParamsSchema = z
  .object({
    images: z.boolean().describe("Image parts are accepted."),
    files: z.boolean().describe("Other file attachments are accepted."),
    image_formats: z.array(z.string()).optional().describe("MIME types accepted for `image` parts (e.g. `image/png`). Absent means any image MIME type."),
    file_formats: z.array(z.string()).optional().describe("MIME types accepted for `attachment` parts. Absent means any file type."),
    image_max_bytes: PositiveSchema.optional().describe("Largest `image` part, in bytes. Falls back to `max_bytes` when absent."),
    file_max_bytes: PositiveSchema.optional().describe("Largest `attachment` part, in bytes. Falls back to `max_bytes` when absent; when both are absent, the agent imposes no file size limit."),
    max_bytes: PositiveSchema.optional().describe("Default largest attachment, in bytes, when `image_max_bytes` or `file_max_bytes` is absent."),
    max_count: PositiveSchema.describe("The most attachments in one input."),
  })
  .describe("Parameters of `input.attachments@1`.");
export type AttachmentParams = z.infer<typeof AttachmentParamsSchema>;

export const RewindParamsSchema = z
  .object({ files: z.boolean().describe("The agent can restore files too, so the preview offers `restore` as well as `keep`.") })
  .describe("Parameters of `session.rewind@1`.");
export type RewindParams = z.infer<typeof RewindParamsSchema>;

export const ForkParamsSchema = z.object({ at_turn: z.boolean().describe("A fork can start from an earlier turn, not only from the latest one.") }).describe("Parameters of `session.fork@1`.");
export type ForkParams = z.infer<typeof ForkParamsSchema>;

/**
 * The parameter object of every capability that has one, by key; the others
 * take `{}`. Each is named in its card (`params_schema`), and `defineAgent`
 * checks what an adapter declares against it.
 */
export const CAPABILITY_PARAMS = {
  "bridge.lifecycle@1": LifecycleParamsSchema,
  "bridge.import@1": ImportParamsSchema,
  "session.queue@1": QueueParamsSchema,
  "session.steering@1": SteeringParamsSchema,
  "session.agent_message@1": AgentMessageParamsSchema,
  "session.background_stop@1": BackgroundStopParamsSchema,
  "session.rewind@1": RewindParamsSchema,
  "session.fork@1": ForkParamsSchema,
  "input.attachments@1": AttachmentParamsSchema,
  "interaction.permission@1": AnswerParamsSchema,
  "interaction.question@1": AnswerParamsSchema,
} as const satisfies Readonly<Partial<Record<(typeof BRIDGE_CAPABILITIES)[number] | (typeof SESSION_CAPABILITIES)[number], z.ZodObject>>>;
export type CapabilityWithParams = keyof typeof CAPABILITY_PARAMS;
/** The parameters of a capability that has some. */
export type CapabilityParamsOf<K extends CapabilityWithParams> = z.output<(typeof CAPABILITY_PARAMS)[K]>;
