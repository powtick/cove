/**
 * The store link: the connection between a bridge whose store is kept at an
 * aggregator (a {@link ShippedStore} on the bridge's side) and that
 * aggregator. Frames and JSON-RPC as on the client wire; the bridge's side
 * asks, the aggregator answers:
 *
 * - `store/open`: the first request, with the protocol versions spoken;
 * - `store/ship`: one record of the bridge's outbox (a batch of one
 *   session's writes, or a part of one); answered once it is stored, or once
 *   the aggregator finds it has it already;
 * - `store/read`: what the bridge reads back (raw records to decode again,
 *   events, the projection, the terminal log, the summary table).
 *
 * The aggregator sends `ping` after one interval without sending bytes on
 * this link. It uses the control link's interval for the same host.
 * The link itself is the product's transport; the aggregator asks for it
 * like its other links (`link_open` with `kind: "store"`).
 */
import { EventEnvelopeSchema, RawRecordSchema, SeqSchema } from "@agent-bridge/protocol";
import { TermEntrySchema } from "@agent-bridge/raw";
import * as z from "zod";

import { ShippedWriteSchema, SummaryPageSchema, SummaryQuerySchema, TurnPageSchema } from "./types.js";

const session = z.string().describe("Session id.");
const from = SeqSchema.optional().describe("First `seq` (inclusive); absent: from the first.");
const to = SeqSchema.optional().describe("Last `seq` (inclusive); absent: up to the last.");
const more = z.boolean().optional().describe("True when the answer was cut short to fit a frame: read on after its last entry.");

export const StoreOpenParamsSchema = z
  .object({
    protocol_versions: z.array(z.string()).min(1).describe("Protocol versions the bridge's side speaks, preferred first."),
    host: z.string().optional().describe("The host whose store this is (the bridge's `host.id`): another than the one the aggregator opened the link for is refused."),
  })
  .describe("Parameters of `store/open`, the first request on a store link.");
export type StoreOpenParams = z.infer<typeof StoreOpenParamsSchema>;

export const StoreOpenResultSchema = z.object({ protocol_version: z.string().describe("The version both speak.") }).describe("Result of `store/open`.");
export type StoreOpenResult = z.infer<typeof StoreOpenResultSchema>;

export const ShippedRecordSchema = z
  .object({
    n: z.int().min(1).describe("The record's number in the outbox: increasing, never used twice by one bridge."),
    session,
    writes: z.array(ShippedWriteSchema).min(1).describe("The writes, in order: one batch of the session's writes (`Store.writeBatch`), or a part of one."),
    more: z.boolean().optional().describe("True when the batch goes on in the next record (it was split to fit a frame): the aggregator stores the parts together, as one batch."),
  })
  .describe("One record of a bridge's outbox: a batch of one session's store writes, or a part of one.");
export type ShippedRecord = z.infer<typeof ShippedRecordSchema>;

export const StoreShipParamsSchema = z
  .object({ record: ShippedRecordSchema })
  .describe(
    "Parameters of `store/ship`: one outbox record. The result (`{}`) says the record is stored, now or before: a record the aggregator has already is acknowledged again, never stored twice.",
  );
export type StoreShipParams = z.infer<typeof StoreShipParamsSchema>;

export const StoreReadSchema = z
  .discriminatedUnion("kind", [
    z.object({ kind: z.literal("raw"), session, from, to }).describe("Raw records."),
    z.object({ kind: z.literal("events"), session, epoch: z.int().min(1), from, to }).describe("Events of an epoch."),
    z.object({ kind: z.literal("term"), session, from, to }).describe("Terminal log entries."),
    z.object({ kind: z.literal("turns"), session, epoch: z.int().min(1), before_pos: SeqSchema.optional(), limit: z.int().positive() }).describe("A page of the timeline projection."),
    z.object({ kind: z.literal("summaries"), query: SummaryQuerySchema }).describe("A page of the summary table."),
  ])
  .describe("Parameters of `store/read`: what the bridge reads back from the store the aggregator keeps for it. A read of a session is answered after the records shipped before it are stored.");
export type StoreRead = z.infer<typeof StoreReadSchema>;

export const StoreReadResultSchema = z
  .discriminatedUnion("kind", [
    z.object({ kind: z.literal("raw"), records: z.array(RawRecordSchema), more }),
    z.object({ kind: z.literal("events"), events: z.array(EventEnvelopeSchema), more }),
    z.object({ kind: z.literal("term"), entries: z.array(TermEntrySchema), more }),
    z
      .object({ kind: z.literal("turns"), page: TurnPageSchema })
      .describe("The newest turns asked for, whole; fewer than the `limit` when more would not fit a frame, with `has_more_before` for the rest."),
    z.object({ kind: z.literal("summaries"), page: SummaryPageSchema }),
  ])
  .describe("Result of `store/read`, of the kind asked for.");
export type StoreReadResult = z.infer<typeof StoreReadResultSchema>;

/** The methods of the store link, all asked by the bridge's side. */
export const STORE_LINK_METHODS = {
  "store/open": { description: "Opens the link: the protocol version both speak.", params: StoreOpenParamsSchema, result: StoreOpenResultSchema },
  "store/ship": { description: "Stores one outbox record; answered once it is stored.", params: StoreShipParamsSchema, result: z.object({}) },
  "store/read": { description: "Reads back from the store.", params: StoreReadSchema, result: StoreReadResultSchema },
} as const;

/** Store link types shared across languages, by name. */
export const STORE_LINK_SCHEMAS = {
  ShippedWrite: ShippedWriteSchema,
  ShippedRecord: ShippedRecordSchema,
  StoreOpenParams: StoreOpenParamsSchema,
  StoreOpenResult: StoreOpenResultSchema,
  StoreShipParams: StoreShipParamsSchema,
  StoreRead: StoreReadSchema,
  StoreReadResult: StoreReadResultSchema,
} as const;
