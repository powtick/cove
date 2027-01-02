import { JsonObjectSchema } from "@agent-bridge/protocol";
import * as z from "zod";

/** Diagnostic codes this version uses. Open: products show unknown codes by their message. */
export const DIAGNOSTIC_CODES = [
  "untested_version",
  "unsupported_version",
  "version_unknown",
  "capability_withheld",
  "hook_missing",
  "hook_rejected",
  "transcript_path_rejected",
  "transcript_reset",
  "decode_failed",
  "screen_rule_miss",
  "step_aborted",
  "delivery_unknown",
  "hook_hold_expired",
  "foreign_native_id",
  "record_dropped",
  "record_trimmed",
  "adapter_failed",
  "session_refused",
  "store_failed",
  "events_unreadable",
  "summary_unreadable",
  "base_unavailable",
] as const;

export const DiagnosticSchema = z
  .object({
    code: z.string().describe(`Stable name (open): ${DIAGNOSTIC_CODES.map((c) => `\`${c}\``).join(", ")}.`),
    severity: z.enum(["info", "warning", "error"]),
    session: z.string().optional(),
    capability: z.string().optional().describe("The capability it concerns."),
    message: z.string().describe("For people."),
    data: JsonObjectSchema.optional().describe("Details: `missing` requirements, the `reason` and `input_id` of an aborted step, …"),
  })
  .describe("A structured diagnostic for the product: why a capability was withheld, why a step machine gave up, what could not be decoded.");
export type Diagnostic = z.infer<typeof DiagnosticSchema>;
