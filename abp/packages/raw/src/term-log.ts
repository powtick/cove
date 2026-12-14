/**
 * The terminal plane as a session log: what the bridge asks a product to
 * store, and how a stored log becomes an asciicast v2 recording.
 */

import { BytesSchema, SeqSchema, Utf8Decoder } from "@agent-bridge/protocol";
import * as z from "zod";

import { type CastEvent, type CastHeader, castEventLine, castHeader, castHeaderLine } from "./asciicast.js";

export const TermEntrySchema = z
  .discriminatedUnion("kind", [
    z.object({ seq: SeqSchema, at_ms: z.number().nonnegative(), kind: z.literal("output"), bytes: BytesSchema }).describe("Bytes the terminal program wrote."),
    z
      .object({
        seq: SeqSchema,
        at_ms: z.number().nonnegative(),
        kind: z.literal("resize"),
        cols: z.int().min(1).max(65535),
        rows: z.int().min(1).max(65535),
      })
      .describe("The terminal was resized."),
  ])
  .describe("One entry of a session's terminal log: numbered per session, append-only. Times are the caller's clock in milliseconds.");
export type TermEntry = z.infer<typeof TermEntrySchema>;

/** Options for {@link exportCast}. */
export interface ExportCastOptions {
  /** Terminal width at the start of the recording. */
  cols: number;
  /** Terminal height at the start of the recording. */
  rows: number;
  /**
   * When the recording starts, in the same clock as `at_ms`. Defaults to the
   * first entry's time; when given, it also becomes the header `timestamp`.
   */
  startMs?: number;
  /** Environment to record in the header (usually `TERM` and `SHELL`). */
  env?: Record<string, string>;
  /** Title to record in the header. */
  title?: string;
}

/**
 * Converts a stored terminal log into an asciicast v2 recording
 * (`term.cast`). Output bytes are decoded as one UTF-8 stream, so a
 * character split across entries stays intact; invalid bytes become U+FFFD.
 * Resize entries that do not change the size are left out.
 */
export function exportCast(entries: readonly TermEntry[], options: ExportCastOptions): string {
  const header: CastHeader = castHeader(options.cols, options.rows);
  if (options.startMs !== undefined) header.timestamp = Math.floor(options.startMs / 1000);
  if (options.title !== undefined) header.title = options.title;
  if (options.env !== undefined) header.env = { ...options.env };

  const start = options.startMs ?? entries[0]?.at_ms ?? 0;
  const seconds = (ms: number) => Math.round(Math.max(0, ms - start)) / 1000;
  const decoder = new Utf8Decoder();
  const events: CastEvent[] = [];
  let lastTime = 0;
  let size = `${options.cols}x${options.rows}`;
  for (const entry of entries) {
    lastTime = seconds(entry.at_ms);
    switch (entry.kind) {
      case "output": {
        const data = decoder.push(entry.bytes);
        if (data !== "") events.push({ time: lastTime, code: "o", data });
        break;
      }
      case "resize": {
        // A resize to the current size (such as the initial size) is not an event.
        const next = `${entry.cols}x${entry.rows}`;
        if (next !== size) events.push({ time: lastTime, code: "r", data: next });
        size = next;
        break;
      }
    }
  }
  const tail = decoder.finish();
  if (tail !== "") events.push({ time: lastTime, code: "o", data: tail });
  return castHeaderLine(header) + events.map(castEventLine).join("");
}
