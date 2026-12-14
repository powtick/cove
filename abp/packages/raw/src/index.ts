/**
 * Export, exchange and fixture formats of the Agent Bridge Protocol, without
 * any I/O.
 *
 * - `raw.jsonl`: raw records as JSON Lines, with an incremental decoder and
 *   the append-only check.
 * - `term.cast`: asciicast v2 recordings of the terminal plane, and
 *   {@link exportCast} to turn a stored terminal log into one.
 * - {@link TermEntry}: one entry of a session's terminal log as the bridge
 *   asks a product to store it.
 *
 * These are not storage formats. A product stores records in whatever it
 * likes; any store can export a session to `raw.jsonl` and `term.cast`.
 */

export * from "./asciicast.js";
export * from "./jsonl.js";
export * from "./term-log.js";

import { TermEntrySchema } from "./term-log.js";

/** Schemas by name; `bun run schema` writes one JSON Schema file per entry. */
export const RAW_SCHEMAS = { TermEntry: TermEntrySchema } as const;
