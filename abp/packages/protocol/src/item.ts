import * as z from "zod";

import { TurnWakeSchema } from "./background.js";
import { ActorSchema, BoundedSchema, ExtSchema, PathSchema, TimestampSchema } from "./common.js";
import { JsonObjectSchema, JsonValueSchema } from "./json.js";
import { CounterSchema, type OpenEnum, openEnum } from "./schema.js";

/** Item source: which decoder made an entry, and from which raw records. */
export const ItemSourceSchema = z
  .object({
    decoder: z.string().describe("Decoder that produced the entry, for example `claude-code/terminal`."),
    decoder_version: z.string().describe("Version of that decoder."),
    channel: z.string().describe("Raw channel the entry mainly rests on (`transcript`, `hook`, `screen`, …)."),
    records: z.array(z.int().nonnegative()).optional().describe("`raw_seq` of the raw records it was derived from."),
  })
  .describe("Where a timeline entry came from. Entries are derived data: from the raw records and the decoder version they can be recomputed.");
export type ItemSource = z.infer<typeof ItemSourceSchema>;

// ------------------------------------------------------------------ tool calls

/** Tool kinds this version knows. */
export const TOOL_KINDS = ["read", "edit", "delete", "move", "search", "execute", "fetch", "web_search", "task", "monitor", "schedule", "todo", "plan", "question", "think", "other"] as const;
export type ToolKind = OpenEnum<(typeof TOOL_KINDS)[number]>;
export const ToolKindSchema = openEnum(
  TOOL_KINDS,
  "Normalized tool kind. In particular, `execute` runs a command, `task` starts a sub-agent, `monitor` watches a stream and `schedule` arranges prompt delivery.",
  "other",
);

/** Tool call statuses this version knows. */
export const TOOL_STATUSES = ["pending", "running", "completed", "failed", "denied", "cancelled", "unknown"] as const;
export type ToolStatus = OpenEnum<(typeof TOOL_STATUSES)[number]>;
export const ToolStatusSchema = openEnum(
  TOOL_STATUSES,
  "Tool call status: `pending` (waiting for approval or not started), `running`, `completed`, `failed`, `denied` (approval refused), `cancelled` (interrupted), `unknown` (over without a result record). Unknown values count as `running` while the item is not final, `unknown` once it is.",
);

/** To-do entry statuses this version knows. */
export const TODO_STATUSES = ["pending", "in_progress", "completed", "cancelled", "failed", "skipped"] as const;

export const TodoEntrySchema = z
  .object({
    id: z.string().optional().describe("Entry id, when the agent gives one."),
    text: z.string().describe("What to do."),
    status: openEnum(TODO_STATUSES, "Entry status.", "pending"),
    active_text: z.string().optional().describe("How to say it while in progress (`Running the tests`)."),
  })
  .describe("One entry of a to-do list.");
export type TodoEntry = z.infer<typeof TodoEntrySchema>;

/** Diff change kinds this version knows. */
export const DIFF_CHANGES = ["add", "modify", "delete", "move"] as const;

/** Tool content blocks this version knows, tagged by `type`. */
export const KnownToolContentSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("text"), text: BoundedSchema }).describe("Plain text output."),
  z
    .object({
      type: z.literal("diff"),
      path: PathSchema,
      change: openEnum(DIFF_CHANGES, "What happened to the file.", "modify"),
      old_path: PathSchema.optional().describe("Previous path, for `move`."),
      patch: BoundedSchema.optional().describe("Unified diff, when it can be computed."),
      old_text: BoundedSchema.optional().describe("Replaced text, when only a fragment is known."),
      new_text: BoundedSchema.optional().describe("New text, when only a fragment is known."),
    })
    .describe("A change to one file."),
  z
    .object({
      type: z.literal("command"),
      command: z.string().describe("Command line."),
      exit_code: z.int().optional().describe("Exit status, as the agent recorded it."),
      output: BoundedSchema.optional().describe("Combined output."),
      cwd: PathSchema.optional().describe("Working directory."),
    })
    .describe("A command that was run."),
  z
    .object({
      type: z.literal("matches"),
      items: z
        .array(
          z.object({
            path: PathSchema.optional(),
            line: z.int().optional(),
            title: z.string().optional(),
            url: z.string().optional(),
            preview: z.string().optional(),
          }),
        )
        .describe("Search hits or web results."),
    })
    .describe("Search or web results."),
  z.object({ type: z.literal("todo"), entries: z.array(TodoEntrySchema) }).describe("A to-do list as written by the call."),
  z.object({ type: z.literal("image"), mime: z.string().optional(), ref: z.string().optional().describe("Opaque reference, never a local path.") }).describe("An image."),
  z.object({ type: z.literal("session"), session: z.string().describe("Session id.") }).describe("A sub-agent bridged as a session of its own."),
]);
export type KnownToolContent = z.infer<typeof KnownToolContentSchema>;

/** A tool content block this version does not know, kept verbatim. */
export const UnknownToolContentSchema = z.object({ type: z.string() }).catchall(JsonValueSchema);
export type UnknownToolContent = z.infer<typeof UnknownToolContentSchema>;

export const ToolContentSchema = z
  .union([KnownToolContentSchema, UnknownToolContentSchema])
  .describe("A normalized result block of a tool call, tagged by `type`. Receivers skip types they do not know.");
export type ToolContent = KnownToolContent | UnknownToolContent;

/** Sub-agent statuses this version knows. */
export const SUBAGENT_STATUSES = ["running", "completed", "failed", "cancelled", "unknown"] as const;

export const SubagentInfoSchema = z
  .object({
    id: z.string().describe("Sub-agent id."),
    name: z.string().optional().describe("Name supplied by the agent. Names may repeat."),
    type: z.string().optional().describe("Agent type, separate from the display name."),
    status: openEnum(SUBAGENT_STATUSES, "Sub-agent status.", "unknown").optional(),
    started_at: TimestampSchema.optional(),
    ended_at: TimestampSchema.optional(),
    duration_ms: z.int().nonnegative().optional().describe("Duration reported by the agent."),
    last_activity_at: TimestampSchema.optional(),
    current_step: z.string().optional().describe("Latest known step."),
    result: z.string().optional().describe("Result reported by the sub-agent."),
    parent: z.string().optional().describe("The direct parent's sub-agent id. Absent at the root."),
    depth: z.int().positive().optional().describe("Nesting depth, starting at 1 for direct children of the main agent."),
    session: z.string().optional().describe("The sub-agent's own session, when it is bridged as one."),
  })
  .describe("A sub-agent in the session index or on the tool call that started it.");
export type SubagentInfo = z.infer<typeof SubagentInfoSchema>;

const ToolCallBodySchema = z
  .object({
    type: z.literal("tool_call"),
    call_id: z.string().describe("Native call id; adapters derive one from the position when the agent has none."),
    name: z.string().describe("Native tool name."),
    kind: ToolKindSchema,
    title: z.string().describe("One-line title: `Run npm test`, `Edit src/a.ts`."),
    status: ToolStatusSchema,
    input: JsonValueSchema.default(null).describe("Tool input, verbatim; `null` when only the result is known."),
    locations: z
      .array(z.object({ path: PathSchema, line: z.int().optional() }))
      .optional()
      .describe("Files the call touches."),
    content: z.array(ToolContentSchema).optional().describe("Normalized result blocks."),
    output: BoundedSchema.optional().describe("Verbatim output, when it cannot be normalized."),
    error: z.string().optional().describe("Why it failed."),
    interaction: z.string().optional().describe("The approval interaction of this call."),
    subagent: SubagentInfoSchema.optional().describe("For `task`: the sub-agent."),
    mcp: z.object({ server: z.string(), tool: z.string() }).optional().describe("For MCP tools: server and tool."),
    background: z.boolean().optional().describe("Started in the background."),
    started_at: TimestampSchema.optional(),
    ended_at: TimestampSchema.optional(),
    duration_ms: z.int().nonnegative().optional().describe("Duration as the agent recorded it."),
  })
  .describe("A tool call. A result that arrives later updates the same item (`rev` + 1).");

// ------------------------------------------------------------------ item bodies

/** Attachment kinds this version knows. */
export const ATTACHMENT_KINDS = ["image", "file"] as const;

export const AttachmentSchema = z
  .object({
    kind: openEnum(ATTACHMENT_KINDS, "Attachment kind.", "file"),
    name: z.string().optional().describe("Display name."),
    mime: z.string().optional(),
    ref: z.string().optional().describe("Opaque reference, never a local path. Attachments decoded from raw records are `raw:<raw_seq>:<index>`; without one only the name is shown."),
  })
  .describe("A reference to an attached image or file.");
export type Attachment = z.infer<typeof AttachmentSchema>;

/** Routes a user message took. */
export const DELIVERY_ROUTES = ["prompt", "steer", "queued"] as const;
/** Where a user message came from. */
export const MESSAGE_ORIGINS = ["client", "terminal", "agent", "system"] as const;

const UserMessageBodySchema = z
  .object({
    type: z.literal("user_message"),
    text: z.string().describe("What the user wrote, without the agent's own wrapping and injected context."),
    attachments: z.array(AttachmentSchema).optional(),
    input_id: z.string().optional().describe("The client input this message delivered, when matched (local terminal typing has none)."),
    delivery: openEnum(DELIVERY_ROUTES, "Route it took: `prompt` (started a turn), `steer` (joined the running turn), `queued` (waited and started the next turn). Absent when unknown.").optional(),
    origin: openEnum(
      MESSAGE_ORIGINS,
      "Who entered it: `client` (an ABP client), `terminal` (typed locally), `agent` (another agent, as recorded by the agent itself), `system` (injected, for example a background task waking the agent).",
      "terminal",
    ),
    from: z
      .object({ session: z.string().optional(), agent: z.string().optional(), name: z.string().optional() })
      .optional()
      .describe("For `origin: agent`: which agent or session it came from, as the agent's own records say."),
  })
  .describe("A user message.");

const AgentMessageBodySchema = z
  .object({
    type: z.literal("agent_message"),
    text: z.string().describe("Markdown."),
    delivery: openEnum(["async"], "An async message is delivered during work and never ends the turn.").optional(),
    questions: z
      .array(
        z.object({
          title: z.string().min(1).describe("The question as displayed to the user."),
          options: z.array(z.string()).optional().describe("Suggested answers. Free text is always allowed."),
        }),
      )
      .optional()
      .describe("Non-blocking questions on an async message, answered through ordinary input."),
    phase: openEnum(["commentary", "final"], "Progress notes or the final answer. Absent when the agent does not tell them apart.").optional(),
  })
  .describe("Text from the agent.");

const ReasoningBodySchema = z
  .object({
    type: z.literal("reasoning"),
    text: z.string().optional().describe("Reasoning text, as far as available."),
    summary: z.boolean().describe("`text` is a summary, not the original."),
    redacted: z.boolean().optional().describe("There was reasoning but its text is not available."),
    tokens: z.int().nonnegative().optional(),
    duration_ms: z.int().nonnegative().optional(),
  })
  .describe("The agent's reasoning.");

const PlanDocumentBodySchema = z
  .object({
    type: z.literal("plan_document"),
    text: z.string().describe("Markdown."),
    path: PathSchema.optional().describe("Where the agent wrote the plan as a file."),
    status: openEnum(["proposed", "approved", "rejected", "superseded"], "Plan status.", "proposed").optional(),
  })
  .describe("A plan written in plan mode (not a to-do list).");

const CompactionBodySchema = z
  .object({
    type: z.literal("compaction"),
    trigger: openEnum(["manual", "auto"], "What started it.", "auto"),
    tokens_before: z.int().nonnegative().optional(),
    tokens_after: z.int().nonnegative().optional(),
  })
  .describe("The context was compacted.");

/** Boundary kinds this version knows. */
export const BOUNDARY_KINDS = ["clear", "resume", "fork", "rewind", "native_changed"] as const;

const BoundaryBodySchema = z
  .object({
    type: z.literal("boundary"),
    kind: openEnum(BOUNDARY_KINDS, "What happened: context `clear`ed, `resume` of an older native session, `fork`, `rewind`, or the native id changed for another reason.", "native_changed"),
    native_id: z.string().optional().describe("Native id after the boundary."),
  })
  .describe("A divider on the timeline.");

const ConfigChangedBodySchema = z
  .object({
    type: z.literal("config_changed"),
    key: z.string().describe("Config option id: `model`, `effort`, `mode`, …"),
    from: z.string().optional(),
    to: z.string(),
  })
  .describe("A config option changed.");

const NoticeBodySchema = z
  .object({
    type: z.literal("notice"),
    level: openEnum(["info", "warning"], "Severity.", "info"),
    name: z.string().optional().describe("Stable name: `hook_error`, `command_output`, `interrupted`, … (open)."),
    text: z.string(),
  })
  .describe("Something to show on the timeline, for example the output of a local command.");

const ErrorBodySchema = z
  .object({
    type: z.literal("error"),
    name: z.string().describe("`api_error`, `overloaded`, `rate_limited`, `usage_limit`, `auth`, `context_full`, `refusal`, `internal`, … (open)."),
    message: z.string(),
    retryable: z.boolean().optional(),
    resets_at: TimestampSchema.optional().describe("For usage limits: when it resets, when it can be expressed in UTC."),
    resets_text: z.string().optional().describe("The reset time as shown, when it cannot be converted."),
    ends_turn: z.boolean().optional().describe("Whether the error ended the turn. Default true."),
  })
  .describe("An error from the agent.");

const CardBodySchema = z
  .object({
    type: z.literal("card"),
    kind: z.string().describe("`review`, `goal`, `_<ns>.<x>`, … (open). Unknown kinds render as a generic card."),
    title: z.string().optional(),
    text: z.string().describe("Markdown."),
    data: JsonObjectSchema.optional().describe("Structured details, interpreted by `kind`; clients may ignore them."),
    actions: z.array(z.string()).optional().describe("Agent actions offered on the card (`AgentAction.id`)."),
  })
  .describe("Output of an agent feature that has no type of its own.");

const InteractionRefBodySchema = z.object({ type: z.literal("interaction"), interaction: z.string().describe("Interaction id.") }).describe("Where an interaction sits on the timeline.");

const BackgroundEventBodySchema = TurnWakeSchema.omit({ event: true })
  .extend({
    type: z.literal("background_event"),
    text: z.string().describe("The visible notification, without agent-specific wrappers."),
    seq: z.int().positive().optional().describe("Monitor event number within this task, starting at 1."),
  })
  .describe("A background notification received in this turn, including the one that woke it.");

/** Item bodies this version knows, tagged by `type`. */
export const KnownItemBodySchema = z.discriminatedUnion("type", [
  UserMessageBodySchema,
  AgentMessageBodySchema,
  ReasoningBodySchema,
  ToolCallBodySchema,
  BackgroundEventBodySchema,
  PlanDocumentBodySchema,
  CompactionBodySchema,
  BoundaryBodySchema,
  ConfigChangedBodySchema,
  NoticeBodySchema,
  ErrorBodySchema,
  CardBodySchema,
  InteractionRefBodySchema,
]);
export type KnownItemBody = z.infer<typeof KnownItemBodySchema>;
export type UserMessageBody = z.infer<typeof UserMessageBodySchema>;

/** Item types this version knows. */
export const ITEM_TYPES = KnownItemBodySchema.options.map((o) => o.shape.type.value);

/** An item body this version does not know (or a malformed known one), kept verbatim. */
export const UnknownItemBodySchema = z.object({ type: z.string() }).catchall(JsonValueSchema).describe("An item type this version does not know, kept verbatim including its `type`.");
export type UnknownItemBody = z.infer<typeof UnknownItemBodySchema>;

export const ItemBodySchema = z.union([KnownItemBodySchema, UnknownItemBodySchema]).describe("Typed content of an item, tagged by `type`. Unknown types are kept verbatim and shown as `fallback`.");
export type ItemBody = KnownItemBody | UnknownItemBody;

/** The body as a known variant, or `undefined` for unknown and malformed bodies. */
export function knownItemBody(body: ItemBody): KnownItemBody | undefined {
  const parsed = KnownItemBodySchema.safeParse(body);
  return parsed.success ? parsed.data : undefined;
}

export const ItemSchema = z
  .object({
    id: z.string().describe("Item id, derived from native ids by the decoder: replaying the same records gives the same id."),
    turn: z.string().describe("Turn the item belongs to."),
    pos: z.int().nonnegative().describe("Sort key: the `seq` of the `item_added` event in this epoch. Set by the bridge; decoders leave it 0."),
    rev: CounterSchema.describe("Version, from 1; each update adds 1. Receivers keep the higher one."),
    parent: z.string().optional().describe("Parent item: items of a sub-agent hang under the call that started it."),
    actor: ActorSchema,
    created_at: TimestampSchema.describe("When it was produced (the agent's time, else when the bridge observed it)."),
    updated_at: TimestampSchema.optional(),
    final: z.boolean().describe("False while it still changes (a running tool call); true once settled."),
    hidden: z.boolean().optional().describe("Not shown by default (injected context, system reminders). Never true for a background_event."),
    fallback: z.string().describe("Plain-text rendering, for clients that do not understand `body`."),
    body: ItemBodySchema,
    source: ItemSourceSchema,
    ext: ExtSchema.optional().describe("Extension data. A user message delivering a client input carries that input's `ext`."),
  })
  .refine((item) => item.body.type !== "background_event" || !item.hidden, "A background event must be visible.")
  .meta({
    not: { type: "object", required: ["hidden"], properties: { hidden: { const: true }, body: { type: "object", properties: { type: { const: "background_event" } } } } },
  })
  .describe("One entry of the timeline.");
export type Item = z.infer<typeof ItemSchema>;
