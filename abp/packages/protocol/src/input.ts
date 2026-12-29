import * as z from "zod";

import { ExtSchema, TimestampSchema } from "./common.js";
import { CounterSchema, type OpenEnum, openEnum } from "./schema.js";

/**
 * One part of an input. Strict on purpose: an input is something to carry
 * out, so a part this version does not know makes the request invalid.
 */
export const InputPartSchema = z
  .discriminatedUnion("type", [
    z.object({ type: z.literal("text"), text: z.string() }).describe("Text."),
    z
      .object({ type: z.literal("file"), path: z.string().describe("Path relative to the workspace root.") })
      .describe("A reference to a workspace file (`input.mentions@1`); the adapter writes it the agent's way (`@path`)."),
    z
      .object({
        type: z.literal("image"),
        ref: z.string().describe("Opaque reference from the product's upload."),
        mime: z.string(),
        name: z.string().optional(),
      })
      .describe("An image (`input.attachments@1`)."),
    z
      .object({
        type: z.literal("attachment"),
        ref: z.string().describe("Opaque reference from the product's upload."),
        name: z.string(),
        mime: z.string().optional(),
      })
      .describe("Another file (`input.attachments@1`)."),
  ])
  .describe("One part of an input. Parts of unknown types are refused with `invalid_params`.");
export type InputPart = z.infer<typeof InputPartSchema>;

/** The text of an input: its text parts joined by newlines. */
export function inputText(parts: readonly InputPart[]): string {
  return parts.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("\n");
}

/** Input states this version knows. */
export const INPUT_STATES = ["queued", "sending", "delivered", "failed", "unknown", "cancelled"] as const;
export type InputState = OpenEnum<(typeof INPUT_STATES)[number]>;
export const InputStateSchema = openEnum(
  INPUT_STATES,
  "`queued` (waiting in the agent or held by the bridge), `sending` (being typed, or typed and waiting for the agent's record), `delivered` (the agent recorded it; final), `failed` (before anything reached the terminal; kept pending when retryable), `unknown` (typed but never confirmed; never sent again automatically), `cancelled` (withdrawn from the queue, or no longer tracked; final).",
  "unknown",
);

/** A failed prompt awaiting an explicit retry stays in the snapshot. */
export function inputFinal(state: InputState, retryable = false): boolean {
  return state === "delivered" || (state === "failed" && !retryable) || state === "cancelled";
}

/** Input kinds kept as pending inputs. */
export const PENDING_INPUT_KINDS = ["prompt", "steer"] as const;

export const PendingInputSchema = z
  .object({
    id: z.string().describe("The client's `input_id`."),
    rev: CounterSchema,
    kind: openEnum(PENDING_INPUT_KINDS, "`prompt` (a new turn; also slash commands and agent actions that type into the agent) or `steer` (into the running turn).", "prompt"),
    parts: z.array(InputPartSchema).describe("What is typed. A slash command is the text `/name args`."),
    state: InputStateSchema,
    retryable: z.boolean().optional().describe("This failed prompt can be put back at the head of the queue with input/resume. Nothing reached the terminal."),
    position: CounterSchema.optional().describe("Place in the combined queue, from 1; only while `queued`."),
    native: z.boolean().optional().describe("The agent owns this input. Never type it again while the process lives."),
    returned: z.boolean().optional().describe("An interrupt returned this cancelled input to the composer."),
    item: z.string().optional().describe("The user message it became, once delivered."),
    error: z.object({ name: z.string(), message: z.string() }).optional().describe("For `failed` and `unknown`: why."),
    created_at: TimestampSchema,
    updated_at: TimestampSchema,
    ext: ExtSchema.optional().describe("Extension data of the request that sent it, verbatim."),
  })
  .describe("An input the bridge accepted, until it is over. Only the bridge changes it.");
export type PendingInput = z.infer<typeof PendingInputSchema>;

export const InputReceiptSchema = z
  .object({
    input_id: z.string(),
    state: InputStateSchema.describe("`queued` or `sending` when newly accepted; for a repeated `input_id`, the current state."),
    item: z.string().optional().describe("The user message, once delivered."),
    now_refused: z.object({ name: z.string(), message: z.string() }).optional().describe("The input was queued because immediate steering was unavailable."),
    replayed: z.boolean().describe("True when the same `input_id` was sent before; this is the existing receipt and nothing was typed."),
    ext: ExtSchema.optional().describe("Extension data of the input, verbatim."),
  })
  .describe("Answer to an input method: the input was accepted (stored), not yet delivered. Later changes arrive as `input_updated`.");
export type InputReceipt = z.infer<typeof InputReceiptSchema>;

/** A first input sent with `session/create`, `session/resume` or `session/fork`. */
export const FirstInputSchema = z
  .object({
    input_id: z.string(),
    parts: z.array(InputPartSchema).min(1),
    ext: ExtSchema.optional(),
  })
  .describe("An input to send once the agent is ready.");
export type FirstInput = z.infer<typeof FirstInputSchema>;
