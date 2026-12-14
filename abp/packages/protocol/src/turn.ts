import * as z from "zod";

import { TurnWakeSchema } from "./background.js";
import { ActorSchema, ExtSchema, OperationRequestSchema, TimestampSchema } from "./common.js";
import { type OpenEnum, openEnum } from "./schema.js";

/** Turn statuses this version knows. */
export const TURN_STATUSES = ["running", "completed", "interrupted", "failed", "unknown"] as const;
export type TurnStatus = OpenEnum<(typeof TURN_STATUSES)[number]>;
export const TurnStatusSchema = openEnum(
  TURN_STATUSES,
  "Turn status: `running`; `completed`, `interrupted` or `failed` when there is evidence of how it ended (a hook, an OSC report, an end record); `unknown` when it ended without such evidence. Unknown values count as `unknown` with `ended_at`, `running` without.",
);

export const TurnUsageSchema = z
  .object({
    input_tokens: z.int().nonnegative().optional(),
    output_tokens: z.int().nonnegative().optional(),
    cache_read_tokens: z.int().nonnegative().optional(),
    cache_write_tokens: z.int().nonnegative().optional(),
    reasoning_tokens: z.int().nonnegative().optional(),
    completeness: openEnum(["complete", "partial", "unavailable"], "Whether this is all of the turn's usage.", "partial"),
    cost: z
      .object({ amount: z.number().nonnegative(), currency: z.string() })
      .optional()
      .describe("Cost as the agent reported it. ABP never estimates; a product's own estimate goes into `Turn.ext`."),
  })
  .describe("Token usage of a turn.");
export type TurnUsage = z.infer<typeof TurnUsageSchema>;

export const TurnSchema = z
  .object({
    id: z.string().describe("Turn id: the native one when there is one, else derived by the decoder."),
    pos: z.int().nonnegative().describe("Sort key: the `seq` of the `turn_started` event in this epoch. Set by the bridge."),
    initiator: ActorSchema.describe("Who started the turn: the user, or `system` for a background task waking the agent."),
    wake: TurnWakeSchema.optional().describe("The background notification that started this turn, when known."),
    input: z.string().optional().describe("The client input that started it, when matched."),
    status: TurnStatusSchema,
    started_at: TimestampSchema,
    ended_at: TimestampSchema.optional(),
    interrupt: OperationRequestSchema.optional().describe("The first interrupt requested for this turn. Its status still comes from the agent."),
    stop_reason: z.string().optional().describe("Why the agent stopped: `end_turn`, `max_tokens`, `refusal`, `cancelled`, `error`, … (open)."),
    error: z.object({ name: z.string(), message: z.string() }).optional().describe("For `failed`: why."),
    usage: TurnUsageSchema.optional(),
    duration_ms: z.int().nonnegative().optional().describe("Duration as the agent recorded it; never computed from timestamps."),
    ext: ExtSchema.optional().describe("Extension data: the `ext` of the client input that started the turn."),
  })
  .describe("One cycle of input and the agent's work on it. Every item belongs to one.");
export type Turn = z.infer<typeof TurnSchema>;
