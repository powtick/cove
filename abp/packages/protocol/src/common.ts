/**
 * Small types shared by the rest of the protocol: timestamps, extension
 * data, cursors, actors, hosts, paths and bounded text.
 */
import * as z from "zod";

import { JsonValueSchema } from "./json.js";
import { type OpenEnum, openEnum, SeqSchema } from "./schema.js";

/**
 * RFC 3339 UTC timestamp ending in `Z`, at most millisecond precision:
 * `2026-11-30T10:00:00.123Z`. Fields that hold one end in `_at`; durations are
 * integer milliseconds in fields ending in `_ms`.
 */
export const TimestampSchema = z.string().meta({ format: "date-time", description: "RFC 3339 UTC timestamp ending in `Z`, at most millisecond precision." });

/** Pattern of an extension namespace key: `_` then a lowercase letter, then lowercase letters, digits and `_`. */
export const EXT_KEY_PATTERN = "^_[a-z][a-z0-9_]*$";

/**
 * Extension data any wire object may carry. Keys are namespaces `_<ns>`
 * chosen by whoever writes them; ABP never reads, changes or merges the
 * values (except `session/set_meta`, which merges by key). Receivers ignore
 * namespaces they do not know.
 */
export const ExtSchema = z.record(z.string(), JsonValueSchema).meta({
  description: "Extension data, keyed by namespace `_<ns>`. Carried verbatim: ABP never reads or changes it. Receivers ignore namespaces they do not know.",
  propertyNames: { pattern: EXT_KEY_PATTERN },
});
export type Ext = z.infer<typeof ExtSchema>;

/** A request kept on the object it affected, independently of that object's original extension data. */
export const OperationRequestSchema = z.object({ at: TimestampSchema, ext: ExtSchema.optional() });
export type OperationRequest = z.infer<typeof OperationRequestSchema>;

/** An `ext` patch: values replace the namespace, `null` removes it. */
export const ExtPatchSchema = z.record(z.string(), JsonValueSchema).meta({
  description: "Changes to `ext`, by namespace: a value replaces the namespace, `null` removes it; namespaces not named are kept.",
  propertyNames: { pattern: EXT_KEY_PATTERN },
});
export type ExtPatch = z.infer<typeof ExtPatchSchema>;

/** Applies an `ext` patch; `undefined` when nothing is left. */
export function mergeExt(ext: Ext | undefined, patch: ExtPatch): Ext | undefined {
  const out: Ext = { ...ext };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete out[key];
    else out[key] = value;
  }
  return Object.keys(out).length === 0 ? undefined : out;
}

/** A position in an event stream: the timeline generation and the event number within it. */
export const CursorSchema = z
  .object({
    epoch: z.int().min(0).describe("Timeline generation, from 1. A new one starts when the timeline is rebuilt or rewound."),
    seq: SeqSchema.describe("Event number within the generation, from 1 and increasing by 1; 0 means before the first event."),
  })
  .describe("A position in an event stream: `{epoch, seq}`. Compare `epoch` first.");
export type Cursor = z.infer<typeof CursorSchema>;

/** Actor kinds this version knows. */
export const ACTOR_KINDS = ["user", "agent", "subagent", "system", "tool"] as const;
export type ActorKind = OpenEnum<(typeof ACTOR_KINDS)[number]>;
export const ActorKindSchema = openEnum(
  ACTOR_KINDS,
  "Who produced something: `user` (a person, at the terminal or through a client), `agent`, `subagent`, `system` (the agent harness or the bridge), `tool`.",
  "system",
);

export const ActorSchema = z
  .object({
    kind: ActorKindSchema,
    id: z.string().optional().describe("Sub-agent id, for `subagent`. ABP does not identify people: a `user` actor has no id."),
    name: z.string().optional().describe("Display name."),
  })
  .describe("Who produced an item, started a turn or answered an interaction.");
export type Actor = z.infer<typeof ActorSchema>;

/** An actor of the given kind without id or name. */
export function actor(kind: ActorKind): Actor {
  return { kind };
}

export const HostSchema = z
  .object({
    id: z.string().describe("Opaque id given by the product; globally unique, and stable across restarts of the same bridge instance."),
    name: z.string().optional().describe("Display name."),
  })
  .describe("A bridge instance (not a machine: one machine may run several). Single-bridge products may leave it out.");
export type Host = z.infer<typeof HostSchema>;

export const PathSchema = z
  .object({
    path: z.string().describe("Inside the workspace: relative to its root. Outside: the path the agent reported, with the home directory written as `~`."),
    outside: z.boolean().optional().describe("True when the path is outside the workspace."),
  })
  .describe("A file path in normalized fields. Verbatim tool input and output are not rewritten and may hold absolute paths.");
export type Path = z.infer<typeof PathSchema>;

/** Who cut a text short. */
export const TRUNCATED_BY = ["agent", "bridge"] as const;

export const BoundedSchema = z
  .object({
    text: z.string().describe("The text, possibly cut short."),
    bytes: z.int().nonnegative().describe("Size of the original text in UTF-8 bytes."),
    truncated: openEnum(
      TRUNCATED_BY,
      "Who cut it: `agent` (the agent kept only this much; the rest is gone) or `bridge` (cut at `max_item_text`; the original is in the raw records and can be read with `item/content`). Absent when complete.",
    ).optional(),
  })
  .describe("Text that may be cut short. The bridge keeps the start and the end, half each.");
export type Bounded = z.infer<typeof BoundedSchema>;
