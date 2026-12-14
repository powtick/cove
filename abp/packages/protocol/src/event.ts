import * as z from "zod";

import { CursorSchema, PathSchema } from "./common.js";
import { PendingInputSchema } from "./input.js";
import { InteractionSchema } from "./interaction.js";
import { ItemSchema, ToolKindSchema } from "./item.js";
import { JsonValueSchema } from "./json.js";
import { CounterSchema, SeqSchema, UInt16Schema } from "./schema.js";
import { SessionPatchSchema, SessionSchema, SessionStatusSchema, SessionSummarySchema } from "./session.js";
import { TurnSchema } from "./turn.js";

/** Events this version knows, tagged by `type`. */
export const KnownEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("session_updated"), patch: SessionPatchSchema }).describe("Top-level fields of the session changed (state, capabilities, config, …)."),
  z.object({ type: z.literal("turn_started"), turn: TurnSchema }).describe("A turn started."),
  z.object({ type: z.literal("turn_updated"), turn: TurnSchema }).describe("A turn changed (ended, usage arrived); replaces it."),
  z.object({ type: z.literal("item_added"), item: ItemSchema }).describe("A new item."),
  z.object({ type: z.literal("item_updated"), item: ItemSchema }).describe("An item changed; replaces it when `rev` is higher."),
  z.object({ type: z.literal("interaction_opened"), interaction: InteractionSchema }).describe("The agent waits on an interaction."),
  z
    .object({ type: z.literal("interaction_updated"), interaction: InteractionSchema })
    .describe("An interaction changed (settled, withdrawn, expired, answer routes changed); replaces it when `rev` is higher."),
  z.object({ type: z.literal("input_updated"), input: PendingInputSchema }).describe("A pending input changed."),
  z
    .object({
      type: z.literal("filtered"),
      event_type: z.string().describe("Type of the event left out."),
      item: z.string().optional().describe("The item it was about."),
    })
    .describe("Placeholder for an event this subscription filters out (`sync.filter@1`); it only advances the cursor."),
]);
export type KnownEvent = z.infer<typeof KnownEventSchema>;

/** An event this version does not know (or a malformed known one), kept verbatim. */
export const UnknownEventSchema = z
  .object({ type: z.string() })
  .catchall(JsonValueSchema)
  .describe("An event type this version does not know, kept verbatim. Receivers advance the cursor and change nothing.");
export type UnknownEvent = z.infer<typeof UnknownEventSchema>;

export const EventSchema = z.union([KnownEventSchema, UnknownEventSchema]).describe("A numbered event of a session's timeline, tagged by `type`. Unknown types are kept verbatim.");
export type Event = KnownEvent | UnknownEvent;

/** The event as a known variant, or `undefined` for unknown and malformed events. */
export function knownEvent(event: Event): KnownEvent | undefined {
  const parsed = KnownEventSchema.safeParse(event);
  return parsed.success ? parsed.data : undefined;
}

export const EventEnvelopeSchema = z
  .object({
    session: z.string(),
    epoch: CounterSchema.describe("Timeline generation."),
    seq: SeqSchema.min(1).describe("Event number within the epoch, from 1 and increasing by 1."),
    event: EventSchema,
  })
  .describe("Parameters of `session/event`: a numbered event.");
export type EventEnvelope = z.infer<typeof EventEnvelopeSchema>;

// ------------------------------------------------------------------ terminal plane

export const ControllerSchema = z
  .union([
    z.object({ kind: z.literal("local") }).describe("The product's local terminal window."),
    z.object({ kind: z.literal("client"), conn: z.string() }).describe("A remote client took control."),
    z.object({ kind: z.literal("none") }).describe("Nobody."),
    z.object({ kind: z.string() }).catchall(JsonValueSchema).describe("A kind this version does not know; treat as `none`."),
  ])
  .describe("Who decides the terminal size.");
export type Controller = { kind: "local" } | { kind: "client"; conn: string } | { kind: "none" };

export const TerminalInfoSchema = z
  .object({
    channel: UInt16Schema.describe("Frame channel within this connection."),
    writable: z.boolean().describe("The terminal is writable (the bridge holds a writable terminal). Not per connection."),
    cols: UInt16Schema,
    rows: UInt16Schema,
    controller: ControllerSchema,
  })
  .describe("How a client reaches a session's terminal plane.");
export type TerminalInfo = z.infer<typeof TerminalInfoSchema>;

export const TerminalStateSchema = z
  .object({
    channel: UInt16Schema,
    cols: UInt16Schema,
    rows: UInt16Schema,
    controller: ControllerSchema,
  })
  .describe("Parameters of `terminal/state`: the size or controller changed.");
export type TerminalState = z.infer<typeof TerminalStateSchema>;

export const TerminalInputDroppedSchema = z
  .object({
    channel: UInt16Schema,
    from: CounterSchema.describe("First dropped input frame (input frames are numbered per connection and channel, from 1)."),
    to: CounterSchema.describe("Last dropped input frame."),
    reason: z.string().describe("`local_input`, `not_writable`, `session_exited` (open)."),
  })
  .describe("Parameters of `terminal/input_dropped`: input frames that did not reach the terminal. Clients never send them again.");
export type TerminalInputDropped = z.infer<typeof TerminalInputDroppedSchema>;

// ------------------------------------------------------------------ snapshots

/** Reset reasons. A closed set: clients have one way to recover, the reason is for display. */
export const RESET_REASONS = ["epoch_changed", "rewound", "cursor_ahead", "cursor_expired", "gap", "unreadable"] as const;
export const ResetReasonSchema = z
  .enum(RESET_REASONS)
  .describe(
    "Why a client got a snapshot instead of a replay, or must resubscribe: `epoch_changed` (the timeline was rebuilt), `rewound` (the agent rewound), `cursor_ahead` (newer than the bridge's), `cursor_expired` (too old to replay), `gap` (the bridge lost events), `unreadable` (stored events could not be read).",
  );
export type ResetReason = z.infer<typeof ResetReasonSchema>;

export const TurnFoldSchema = z
  .object({
    turn: z.string(),
    hidden_items: z.int().nonnegative().describe("Items left out."),
    tool_counts: z.record(z.string(), z.int().nonnegative()).describe("Tool calls by kind."),
    tool_names: z.array(z.string()).optional().describe("Tool names used, at most 10."),
    changed_files: z.array(PathSchema).optional(),
    errors: z.int().nonnegative().optional().describe("Failed tool calls and error items."),
    reasoning: z.boolean().optional().describe("The turn had reasoning items."),
  })
  .describe("Summary of a folded turn (`history.fold@1`): only the user message, the last agent answer and interactions are kept.");
export type TurnFold = z.infer<typeof TurnFoldSchema>;

export const SessionSnapshotSchema = z
  .object({
    session: SessionSchema,
    cursor: CursorSchema.describe("Where the snapshot stands; events after it follow."),
    turns: z.array(TurnSchema).default([]).describe("The last `tail_turns` turns, oldest first; the newest is last."),
    items: z.array(ItemSchema).default([]).describe("Items of those turns, by `pos`."),
    interactions: z.array(InteractionSchema).default([]).describe("Interactions of those turns, plus every one still waiting for an answer wherever it is."),
    inputs: z.array(PendingInputSchema).default([]).describe("Every pending input (queued, sending, unknown or a retryable failure)."),
    has_more_before: z.boolean().describe("Older turns exist."),
    before: z.string().optional().describe("Token for `session/history`."),
    status: SessionStatusSchema.optional().describe("Latest transient status, for clients that declared `session.status@1`."),
    folds: z.array(TurnFoldSchema).optional().describe("With `fold`: summaries of the folded turns."),
  })
  .describe("A session's state at a cursor: the session object and the tail of its timeline.");
export type SessionSnapshot = z.infer<typeof SessionSnapshotSchema>;

export const SubscribeResultSchema = z
  .discriminatedUnion("mode", [
    z
      .object({ mode: z.literal("replay"), cursor: CursorSchema, terminal: TerminalInfoSchema.optional() })
      .describe("Missed events from `after` up to `cursor` follow as notifications, then `session/synced` (also after zero events)."),
    z
      .object({
        mode: z.literal("snapshot"),
        snapshot: SessionSnapshotSchema,
        reset: ResetReasonSchema.optional().describe("Why there was no replay, when `after` was given."),
        terminal: TerminalInfoSchema.optional(),
      })
      .describe("A snapshot; live events follow."),
  ])
  .describe("Result of `session/subscribe`.");
export type SubscribeResult = z.infer<typeof SubscribeResultSchema>;

export const HistoryResultSchema = z
  .object({
    turns: z.array(TurnSchema),
    items: z.array(ItemSchema).describe("By `pos`, latest versions."),
    interactions: z.array(InteractionSchema),
    has_more_before: z.boolean(),
    before: z.string().optional(),
    folds: z.array(TurnFoldSchema).optional(),
  })
  .describe("Result of `session/history`: older turns, read from the store's projection.");
export type HistoryResult = z.infer<typeof HistoryResultSchema>;

export const TurnResultSchema = z.object({ turn: TurnSchema, items: z.array(ItemSchema), interactions: z.array(InteractionSchema) }).describe("Result of `session/turn`: one turn with all its items.");
export type TurnResult = z.infer<typeof TurnResultSchema>;

export const SubscribeFilterSchema = z
  .object({
    exclude_item_types: z.array(z.string()).optional().describe("Item types to leave out (for example `reasoning`)."),
    exclude_tool_kinds: z.array(ToolKindSchema).optional().describe("Tool call kinds to leave out."),
    exclude_hidden: z.boolean().optional().describe("Leave out hidden items."),
    exclude_subagent_items: z.boolean().optional().describe("Leave out sub-agent items (the calls that started them stay)."),
  })
  .describe("What a subscription leaves out (`sync.filter@1`). Fixed at subscribe time.");
export type SubscribeFilter = z.infer<typeof SubscribeFilterSchema>;

// ------------------------------------------------------------------ notifications

export const SessionResetSchema = z
  .object({ session: z.string(), epoch: CounterSchema, reason: ResetReasonSchema })
  .describe("Parameters of `session/reset`: drop the session's state and subscribe again without `after`.");
export type SessionReset = z.infer<typeof SessionResetSchema>;

export const SessionSyncedSchema = z.object({ session: z.string(), cursor: CursorSchema }).describe("Parameters of `session/synced`: the replay is complete; live events follow.");
export type SessionSynced = z.infer<typeof SessionSyncedSchema>;

export const ItemStreamSchema = z
  .object({
    session: z.string(),
    item: z.string(),
    rev: CounterSchema.describe("The stored version this appends to."),
    chunk: CounterSchema.describe("Chunk number for this item and `rev`, from 1 and increasing by 1."),
    field: z.enum(["text", "output"]).describe("Append to `body.text` or `body.output.text`."),
    append: z.string(),
  })
  .describe(
    "Parameters of `session/item_stream` (`stream.delta@1`): streamed text, not numbered or stored. On a `rev` or `chunk` mismatch drop the streamed text and wait for the next `item_updated`.",
  );
export type ItemStream = z.infer<typeof ItemStreamSchema>;

export const SessionsChangedSchema = z
  .object({
    cursor: CursorSchema.describe("Position in the list stream; `seq` is consecutive on every connection."),
    upsert: z.array(SessionSummarySchema).optional().describe("Sessions that appeared or changed, whole."),
    remove: z.array(z.string()).optional().describe("Sessions the product deleted."),
  })
  .describe("Parameters of `sessions/changed`, sent to connections that watch the list.");
export type SessionsChanged = z.infer<typeof SessionsChangedSchema>;
