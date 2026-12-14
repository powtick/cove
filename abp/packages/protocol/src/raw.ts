import * as z from "zod";

import { base64Decode, base64Encode, utf8DecodeStrict, utf8Encode } from "./bytes.js";
import { type OpenEnum, openEnum, SeqSchema } from "./schema.js";

/** Raw channels this version knows. */
export const RAW_CHANNELS = ["transcript", "hook", "osc", "screen", "input", "sdk", "rpc"] as const;

/**
 * Which channel a raw record was captured from: `transcript` (one record of
 * the agent's session record file), `hook` (a hook payload), `osc` (an OSC
 * 7501 report), `screen` (a screen parse result that changed), `input` (what
 * the bridge sent to the agent: a step of an input step machine or a hook
 * reply), `sdk` and `rpc` (structured forms).
 */
export type RawChannel = OpenEnum<(typeof RAW_CHANNELS)[number]>;
export const RawChannelSchema = openEnum(RAW_CHANNELS, "Which channel a raw record was captured from. Decoders ignore channels they do not know.");

export const RawDataSchema = z
  .union([
    z.object({ text: z.string().describe("UTF-8 text, verbatim (for example one JSON line).") }),
    z.object({ base64: z.string().describe("Bytes that are not valid UTF-8, standard base64 with padding.") }),
  ])
  .describe("Native data, stored exactly as received.");
export type RawData = z.infer<typeof RawDataSchema>;

export const RawRecordSchema = z
  .object({
    seq: SeqSchema.describe("Position in the session's raw log; strictly increasing."),
    channel: RawChannelSchema,
    observed_at: z.string().optional().describe("When the bridge observed it (the product's clock), RFC 3339 UTC."),
    label: z
      .string()
      .optional()
      .describe("Label within the channel: hook event, OSC state, screen rule and version (`permission@3`), input kind, file role, or a marker such as `file_reset` and `record_dropped`."),
    data: RawDataSchema,
    term_seq: SeqSchema.optional().describe("The terminal log's `seq` at that moment, to line the record up with the terminal picture."),
    file: z.object({ path: z.string(), offset: SeqSchema }).optional().describe("For `transcript`: the file and the byte offset the record starts at."),
  })
  .describe("One entry of the raw record plane: append-only, never rewritten.");
export type RawRecord = z.infer<typeof RawRecordSchema>;

/** A text record without timestamp or label. */
export function rawText(seq: number, channel: RawChannel, text: string): RawRecord {
  return { seq, channel, data: { text } };
}

/** The text payload, if this is a text record. */
export function rawRecordText(record: RawRecord): string | undefined {
  return "text" in record.data ? record.data.text : undefined;
}

/** Native bytes as raw data: text when they are valid UTF-8, base64 otherwise. */
export function rawDataFromBytes(bytes: Uint8Array): RawData {
  const text = utf8DecodeStrict(bytes);
  return text === undefined ? { base64: base64Encode(bytes) } : { text };
}

/** The native bytes of raw data. Invalid base64 gives no bytes. */
export function rawDataBytes(data: RawData): Uint8Array {
  return "text" in data ? utf8Encode(data.text) : (base64Decode(data.base64) ?? new Uint8Array());
}
