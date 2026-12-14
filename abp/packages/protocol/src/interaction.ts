import * as z from "zod";

import { ExtSchema, TimestampSchema } from "./common.js";
import { ItemSourceSchema, ToolContentSchema, ToolKindSchema } from "./item.js";
import { JsonObjectSchema, JsonValueSchema } from "./json.js";
import { CounterSchema, type OpenEnum, openEnum } from "./schema.js";

/** Interaction kinds this version knows. */
export const INTERACTION_KINDS = ["permission", "question", "plan_approval", "form", "dialog", "auth"] as const;
export type InteractionKind = OpenEnum<(typeof INTERACTION_KINDS)[number]>;
export const InteractionKindSchema = openEnum(
  INTERACTION_KINDS,
  "What the agent waits for: `permission` to run a tool call, an answer to a `question`, `plan_approval`, a `form`, another on-screen `dialog` (trust a folder, review hooks, …), or `auth` (sign in).",
  "dialog",
);

/** Interaction states this version knows. */
export const INTERACTION_STATES = ["pending", "resolving", "resolved", "cancelled", "expired"] as const;
export type InteractionState = OpenEnum<(typeof INTERACTION_STATES)[number]>;
export const InteractionStateSchema = openEnum(
  INTERACTION_STATES,
  "`pending` (waiting for an answer), `resolving` (an answer is being handed to the agent), `resolved`, `cancelled` (the turn was interrupted, the agent stopped waiting, the session ended, or it was dismissed at the terminal), `expired` (the agent's own wait ran out). Unknown values count as over.",
);

/** Whether an interaction still waits for an answer. */
export function interactionOpen(state: InteractionState): boolean {
  return state === "pending" || state === "resolving";
}

/** Answer routes this version knows. */
export const ANSWER_ROUTES = ["client", "terminal"] as const;
export const AnswerRouteSchema = openEnum(ANSWER_ROUTES, "Where an interaction can be answered from: a `client`, or the `terminal`.");

/** Option kinds this version knows. */
export const OPTION_KINDS = ["allow_once", "allow_session", "allow_always", "deny", "deny_always", "cancel", "other"] as const;
export type OptionKind = OpenEnum<(typeof OPTION_KINDS)[number]>;
export const OptionKindSchema = openEnum(OPTION_KINDS, "What choosing an option means. `cancel` may also interrupt the turn (see `description`). Unknown kinds are never taken as approval.", "other");

export const InteractionOptionSchema = z
  .object({
    id: z.string().describe("Derived from the normalized option text, so the same option keeps its id when shown again."),
    label: z.string().describe("Text as shown."),
    kind: OptionKindSchema,
    description: z.string().optional(),
    persists: z.boolean().optional().describe("Choosing it writes the user's or project's configuration; a client must say so and send `allow_persist`."),
    requires_text: z.boolean().optional().describe("Choosing it needs a text in `reason` (for example what to change in a plan)."),
    next_mode: z.string().optional().describe("For plan approval: the permission mode entered after approving."),
  })
  .describe("One choice of an interaction.");
export type InteractionOption = z.infer<typeof InteractionOptionSchema>;

export const QuestionSchema = z
  .object({
    id: z.string(),
    header: z.string().optional().describe("Short label."),
    text: z.string().describe("The question."),
    mode: openEnum(["single", "multi", "text"], "Pick one option, several, or answer in text.", "text"),
    options: z
      .array(
        z.object({
          id: z.string(),
          label: z.string(),
          description: z.string().optional(),
          recommended: z.boolean().optional(),
        }),
      )
      .optional(),
    allow_other: z.boolean().optional().describe("Text may be given besides the options."),
    required: z.boolean().optional().describe("Default true."),
    secret: z.boolean().optional().describe("Do not echo the answer."),
    placeholder: z.string().optional(),
  })
  .describe("One question of a `question` interaction.");
export type Question = z.infer<typeof QuestionSchema>;

export const FormFieldSchema = z
  .object({
    id: z.string(),
    label: z.string(),
    description: z.string().optional(),
    type: openEnum(["string", "number", "integer", "boolean", "choice", "multi_choice"], "Field type.", "string"),
    required: z.boolean().optional(),
    choices: z
      .array(z.object({ value: z.string(), label: z.string().optional() }))
      .optional()
      .describe("For `choice` and `multi_choice`."),
    default: JsonValueSchema.optional(),
    min: z.number().optional().describe("Lowest number, or shortest length of a string or selection."),
    max: z.number().optional().describe("Highest number, or longest length of a string or selection."),
    format: openEnum(["email", "uri", "date", "date-time"], "Format hint for strings.").optional(),
    secret: z.boolean().optional(),
  })
  .describe("One field of a `form` interaction.");
export type FormField = z.infer<typeof FormFieldSchema>;

export const AnswerSchema = z
  .object({
    question: z.string().describe("`Question.id`."),
    options: z.array(z.string()).optional().describe("Chosen option ids: one for `single`, any number for `multi`."),
    text: z.string().optional().describe("Free text."),
  })
  .describe("The answer to one question.");
export type Answer = z.infer<typeof AnswerSchema>;

export const InteractionSubjectSchema = z
  .object({
    tool: z.string().optional().describe("Native tool name."),
    kind: ToolKindSchema.optional(),
    summary: z.string().optional().describe("One line: the command, path or URL."),
    input: JsonValueSchema.optional().describe("Parameters to approve (may be cut short; sensitive fields masked by the adapter)."),
    diff: ToolContentSchema.optional().describe("The change to a file, when known."),
    plan: z.string().optional().describe("For plan approval: the plan (Markdown)."),
    reason: z.string().optional().describe("Why the agent asks."),
    warning: z.string().optional().describe("A risk the agent points out."),
  })
  .describe("What an interaction asks to approve.");
export type InteractionSubject = z.infer<typeof InteractionSubjectSchema>;

/** Resolution outcomes this version knows. */
export const RESOLUTION_OUTCOMES = ["allowed", "denied", "answered", "cancelled", "unknown"] as const;
/** Who settled an interaction. */
export const RESOLUTION_ROUTES = ["client", "terminal", "agent", "timeout", "unknown"] as const;
/** Known reasons for cancelling a pending interaction. */
export const RESOLUTION_CANCEL_REASONS = ["interrupted", "session_closed", "host_removed", "turn_ended"] as const;

export const ResolutionSchema = z
  .object({
    outcome: openEnum(RESOLUTION_OUTCOMES, "How it ended.", "unknown"),
    cancel_reason: openEnum(RESOLUTION_CANCEL_REASONS, "Why a pending interaction was cancelled.").optional(),
    option: z.string().optional().describe("Chosen option id."),
    answers: z.array(AnswerSchema).optional().describe("Answers to questions."),
    values: JsonObjectSchema.optional().describe("Form values by field id."),
    reason: z.string().optional().describe("Reason for a refusal, or feedback."),
    by: z.object({ route: openEnum(RESOLUTION_ROUTES, "Where the decision came from.", "unknown") }).describe("Which route decided. Who it was is the product's business (`ext`)."),
    default: z.boolean().optional().describe("Nobody answered: a fallback, not a person's decision. Never recorded as a refusal."),
    edited: z.boolean().optional().describe("Approved with edited parameters (`interaction/approve_edited`)."),
    at: TimestampSchema,
    ext: ExtSchema.optional().describe("Extension data of the answer that settled it, verbatim; kept when the agent's record corrects the resolution."),
  })
  .describe("How an interaction was settled. A later authoritative record from the agent may correct it (`rev` + 1).");
export type Resolution = z.infer<typeof ResolutionSchema>;

export const InteractionSchema = z
  .object({
    id: z.string().describe("Interaction id, from the decoder."),
    occurrence: z.string().describe("This showing of the interaction. Changes whenever it is shown again or its options change; answers must carry it."),
    rev: CounterSchema.describe("Version, from 1."),
    turn: z.string().describe("Turn it belongs to."),
    kind: InteractionKindSchema,
    title: z.string().describe("One-line title."),
    prompt: z.string().describe("What is asked; also the fallback rendering."),
    tool_call: z.string().optional().describe("The tool call item it approves."),
    subject: InteractionSubjectSchema.optional(),
    options: z.array(InteractionOptionSchema).default([]).describe("Choices (permission, plan approval, dialog)."),
    questions: z.array(QuestionSchema).optional().describe("Questions (question)."),
    fields: z.array(FormFieldSchema).optional().describe("Fields (form)."),
    state: InteractionStateSchema,
    answerable: z.array(AnswerRouteSchema).describe('Where it can be answered from now. Empty: it can only be looked at. Without `client`, show "answer in the terminal".'),
    expires_at: TimestampSchema.optional().describe("When the agent itself stops waiting (for display only)."),
    on_expire: openEnum(["deny", "allow", "ask_terminal", "unknown"], "What the agent does then.").optional(),
    person_only: z.boolean().optional().describe("The agent wants a person to answer, not automation or another agent. ABP does not check it; products may."),
    subagent: z
      .object({ id: z.string(), name: z.string().optional() })
      .optional()
      .describe("The requesting sub-agent from the session index. Use the hook agent_id when present and omit uncertain attribution."),
    resolution: ResolutionSchema.optional(),
    created_at: TimestampSchema,
    source: ItemSourceSchema,
  })
  .describe("Something the agent waits on until someone answers. Always visible; capabilities decide whether a client can answer it.");
export type Interaction = z.infer<typeof InteractionSchema>;
