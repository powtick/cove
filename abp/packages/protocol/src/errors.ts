import * as z from "zod";

import { JsonValueSchema } from "./json.js";

/**
 * Error codes. JSON-RPC's own (-32700 … -32603) plus coarse ABP classes in
 * the range JSON-RPC reserves for servers; the stable detail is `data.name`.
 * Provisional until the first dated protocol version.
 */
export const AbpErrorCode = {
  ParseError: -32700,
  InvalidRequest: -32600,
  MethodNotFound: -32601,
  InvalidParams: -32602,
  Internal: -32603,
  /** A request other than `initialize` or `ping` arrived first. */
  NotInitialized: -32001,
  /** No such session, turn, item, interaction, input, sub-agent or task. */
  NotFound: -32002,
  /** The session or bridge lacks the capability the method needs. */
  CapabilityMissing: -32003,
  /** A precondition does not hold. */
  PreconditionFailed: -32004,
  /** An input step machine gave up. */
  InputAborted: -32005,
  /** Cannot be done for this session. */
  Unsupported: -32006,
  /** No common protocol version. */
  UnsupportedVersion: -32007,
  /** The product refused the request. ABP never sends it; products that check requests against the method categories do. */
  Forbidden: -32008,
  /** Temporarily unavailable; `data.retryable` is true. */
  Unavailable: -32009,
  /** Conflicts with the current state. */
  Conflict: -32010,
} as const;
export type AbpErrorCode = (typeof AbpErrorCode)[keyof typeof AbpErrorCode];

/** Error names (`data.name`) by code. Capability cards may add precondition names. */
export const ERROR_NAMES = {
  [AbpErrorCode.ParseError]: ["parse_error"],
  [AbpErrorCode.InvalidRequest]: ["invalid_request", "batch_not_supported"],
  [AbpErrorCode.MethodNotFound]: ["method_not_found"],
  [AbpErrorCode.InvalidParams]: ["invalid_params"],
  [AbpErrorCode.Internal]: ["internal"],
  [AbpErrorCode.NotInitialized]: ["not_initialized"],
  [AbpErrorCode.NotFound]: ["unknown_session", "unknown_turn", "unknown_item", "unknown_interaction", "unknown_input", "unknown_subagent", "unknown_task"],
  [AbpErrorCode.CapabilityMissing]: ["capability_missing"],
  [AbpErrorCode.PreconditionFailed]: [
    "not_idle",
    "not_working",
    "not_live",
    "already_live",
    "only_background",
    "task_not_stoppable",
    "interaction_pending",
    "dialog_open",
    "input_draft",
    "command_interactive",
    "command_unknown",
    "action_unavailable",
    "queue_full",
    "input_not_editable",
    "epoch_changed",
    "not_resumable",
    "invalid_target",
    "preview_stale",
    "persist_not_confirmed",
    "attachment_unavailable",
    "truncated_by_agent",
  ],
  [AbpErrorCode.InputAborted]: ["dialog_gone", "timed_out", "unexpected", "rejected", "local_input"],
  [AbpErrorCode.Unsupported]: ["no_terminal", "adapter_failed", "read_only_session"],
  [AbpErrorCode.UnsupportedVersion]: ["unsupported_version"],
  [AbpErrorCode.Forbidden]: ["forbidden"],
  [AbpErrorCode.Unavailable]: ["store_failed", "session_loading", "agent_unreachable", "launch_failed", "host_unreachable"],
  [AbpErrorCode.Conflict]: ["already_resolved", "interaction_resolving", "stale_request", "idempotency_mismatch", "not_controller"],
} as const satisfies Record<number, readonly string[]>;

const CODE_OF_NAME: Readonly<Record<string, AbpErrorCode>> = Object.fromEntries(Object.entries(ERROR_NAMES).flatMap(([code, names]) => names.map((name) => [name, Number(code) as AbpErrorCode])));

/** The code an error name belongs to; names a capability card adds are preconditions. */
export function errorCodeOf(name: string): AbpErrorCode {
  return CODE_OF_NAME[name] ?? AbpErrorCode.PreconditionFailed;
}

export const ErrorDataSchema = z
  .object({
    name: z.string().describe("Stable snake_case name. Open: treat an unknown name by its code's class."),
    retryable: z.boolean().optional().describe("Sending the same request again may succeed. Default false."),
    message: z.string().optional().describe("More detail for people; not stable."),
    capability: z.string().optional().describe("For `capability_missing`: the capability."),
    category: z.string().optional().describe("For `forbidden`: the method category the product refused (`METHOD_CATEGORIES`)."),
    supported: z.array(z.string()).optional().describe("For `unsupported_version`: versions the bridge speaks."),
    current: JsonValueSchema.optional().describe("For conflicts: the current state (an interaction's resolution, an input's receipt, …)."),
  })
  .describe("`data` of every ABP error.");
export type ErrorData = z.infer<typeof ErrorDataSchema>;
