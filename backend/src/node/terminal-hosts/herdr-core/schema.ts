// The herdr-core replies this adapter reads, parsed once at the boundary (conventions: cross-process
// messages are zod schemas). The OpenRPC document has the full shapes; these are the loose subsets used.
import * as z from "zod";

/** A terminal record, as `terminal.run`, `terminal.list`, `terminal.kill` and the events carry it. */
export const HcTerminalSchema = z.looseObject({
  address: z.string(),
  state: z.enum(["live", "finished"]),
  cols: z.int().nonnegative(),
  rows: z.int().nonnegative(),
  labels: z.record(z.string(), z.string()).optional(),
  pid: z.int().nullish(),
  foreground: z.object({ pid: z.int().positive(), name: z.string().nullish(), argv: z.array(z.string()).nullish(), cwd: z.string().nullish() }).nullish(),
  keep: z.boolean().optional(),
  exit_code: z.int().nullish(),
  signal: z.union([z.int(), z.string()]).nullish(),
  reason: z.string().nullish(),
});
export type HcTerminal = z.infer<typeof HcTerminalSchema>;

/** With wait and rm, the initial terminal record may still say live. Only wait reports the outcome. */
export const HcWaitedExitSchema = z.object({
  wait: z.object({ ended: z.literal(true), reason: z.literal("exit"), exit_code: z.int(), signal: z.null().optional() }),
});

export const HcTerminalListSchema = z.looseObject({ terminals: z.array(HcTerminalSchema) });
export const HcReadResultSchema = z.looseObject({ text: z.string() });
export const HcRemoveResultSchema = z.object({ removed: z.string() });

/** The exit facts a terminal record, a `finished`/`lost` event, or a stream CLOSE carries. */
export const HcEndDataSchema = z.looseObject({
  exit_code: z.int().nullish(),
  signal: z.union([z.int(), z.string()]).nullish(),
  reason: z.string().nullish(),
});

export const HcAttachResultSchema = z.looseObject({
  channel: z.int().nonnegative(),
  automatic_input: z.boolean().optional(),
});

export const HcHelloSchema = z.looseObject({
  generation: z.int(),
  version: z.string(),
  framed: z.boolean(),
  features: z.array(z.string()).default([]),
});
export type HcHello = z.infer<typeof HcHelloSchema>;

/** The `data` of the events this adapter reads (`finished`, `lost`, `size`). */
export const HcEventDataSchema = z.looseObject({
  exit_code: z.int().nullish(),
  signal: z.union([z.int(), z.string()]).nullish(),
  reason: z.string().nullish(),
  cols: z.int().optional(),
  rows: z.int().optional(),
});

export type HcEventData = z.infer<typeof HcEventDataSchema>;

/** The current holder spawns new terminals. The live count covers the entire local core. */
export const HcStatusSchema = z.object({
  pid: z.int().positive(),
  live: z.int().nonnegative(),
  holder: z.object({ pid: z.int().positive() }).nullable(),
});
export type HcStatus = z.infer<typeof HcStatusSchema>;
export const HcRestartSchema = z.object({ stopped: z.literal(true) });

/** One `event` notification's params. Events we do not use are ignored by their `type`. */
export const HcEventParamsSchema = z.looseObject({
  type: z.string(),
  terminal: z.string().optional(),
  data: HcEventDataSchema.optional(),
});
export type HcEventParams = z.infer<typeof HcEventParamsSchema>;

/** The JSON reason a stream sends with CLOSE, when its program ended. */
export const HcCloseReasonSchema = z.looseObject({
  reason: z.string().nullish(),
  exit_code: z.int().nullish(),
  signal: z.union([z.int(), z.string()]).nullish(),
});
export type HcCloseReason = z.infer<typeof HcCloseReasonSchema>;

/** A JSON-RPC error's stable `data.kind` (and optional hint). */
export const HcRpcErrorDataSchema = z.looseObject({ kind: z.string().optional(), hint: z.string().optional() });
