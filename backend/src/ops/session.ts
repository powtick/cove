// Sessions (docs/architecture/api.md §3.2). Session shapes are ABP's; Cove adds where it runs.
import {
  CursorSchema,
  FirstInputSchema,
  InputReceiptSchema,
  InputStateSchema,
  InteractionSchema,
  isJsonObject,
  JsonObjectSchema,
  type JsonValue,
  openEnum,
  PendingInputSchema,
  SessionSchema,
  SessionStatusSchema,
  SubscribeParamsSchema,
  TimestampSchema,
  TurnStatusSchema,
} from "@agent-bridge/protocol";
import * as z from "zod";

import { MONITOR_EVENT_MAX_CHARS, READ_TURNS_DEFAULT, READ_TURNS_MAX, TASK_OUTPUT_MAX_CHARS } from "../shared/constants.js";
import { WorktreeSchema } from "../shared/schemas/workspace.js";
import { defineOp } from "./define.js";
import { COVE_EXT, CoveActorSchema, CoveSessionSchema, Empty, Id, PlaceSchema, page, pageParams, RequestId, ServiceSwitchReceiptSchema } from "./types/index.js";
import { WORKTREE_LOOKUP_ERRORS } from "./worktree.js";

/** Client history page size and the ABP ceiling on a single snapshot. */
export const SESSION_TAIL_TURNS = 20;
export const SESSION_TAIL_MAX = SubscribeParamsSchema.shape.tail_turns.unwrap().maxValue ?? SESSION_TAIL_TURNS;

/** Domain session event types, including the cursor markers emitted by the CLI. */
export const SESSION_EVENT_TYPES = { ready: "ready", reset: "reset", changed: "session_changed", removed: "session_removed", timeline: "session_event" } as const;

export const SessionNameSchema = z
  .string()
  .regex(/^[a-z0-9_-]{1,32}$/)
  .describe("A name unique among active sessions in the domain.");

export const SessionTitleSchema = z.string().trim().min(1, "A session title cannot be blank.");

function sessionField(ext: JsonValue | undefined, key: "name" | "shell_session"): string | undefined {
  const cove = isJsonObject(ext) ? ext[COVE_EXT] : undefined;
  const value = isJsonObject(cove) ? cove[key] : undefined;
  return typeof value === "string" ? value : undefined;
}

export function sessionName(ext: JsonValue | undefined): string | undefined {
  return sessionField(ext, "name");
}

/** The original shell session of an agent started by hand in a Cove terminal. */
export function shellSession(ext: JsonValue | undefined): string | undefined {
  return sessionField(ext, "shell_session");
}

const LaunchConfig = z.record(z.string(), z.string()).describe("Launch settings by ABP `bridge.lifecycle@1` parameter name (model, permission mode, …).");
const ServiceChoice = Id.nullable().describe("`null`: the agent's own subscription.");

const ReadTurnSchema = z.object({
  id: Id,
  user: z.array(z.string()).describe("What the user wrote in this turn, in order."),
  replies: z.array(z.string()).describe("What the agent answered in this turn, in order."),
});

/** What the node answers for `session/screen`, reused there and by the hub. */
export const ReadScreenSchema = z.object({
  cols: z.int().min(1),
  rows: z.int().min(1),
  lines: z.array(z.string()).describe("One string per row, trailing spaces trimmed."),
});

/** `session/open`: the hub asks a node to have a session open in its bridge, loading it from the hosted store when it is not open. */
export const OpenSessionParamsSchema = z.object({ session: Id, agent: Id });
export const OpenSessionResultSchema = Empty;

const backgroundRead = {
  params: z.object({ session: Id, task: Id, ...pageParams }),
  errors: ["unknown_task"],
  callers: ["client", "cli"],
  paged: true,
  milestone: "M1",
  audit: false,
} as const;

export const SESSION_OPS = {
  "session/task_output": defineOp({
    ...backgroundRead,
    description: "Lines from one task's bounded hosted output tail, newest first. Includes ANSI escapes.",
    result: page(z.string().max(TASK_OUTPUT_MAX_CHARS)),
  }),
  "session/monitor_events": defineOp({
    ...backgroundRead,
    description: "Hosted events of one monitor, newest first. Only the latest text may be available.",
    result: page(z.object({ id: Id.optional(), seq: z.int().positive().optional(), at: TimestampSchema.optional(), text: z.string().max(MONITOR_EVENT_MAX_CHARS) })),
  }),
  "session/list": defineOp({
    description:
      "Sessions of the domain. Active ones by `(opened_at, id)` ascending, archived ones by `(archived_at, id)` descending; a status change does not move a session. `query` filters this group by title, repository, branch and device name. Only the first page without `query` returns `cursor`. Setup terminals are not listed.",
    params: z.object({
      archived: z.boolean().optional().describe("Default `false`: only active sessions."),
      include_archived: z.boolean().optional().describe("Include both groups, ordered by (opened_at, id)."),
      session: Id.optional().describe("Only this session. CLI references may be ids or names."),
      by: Id.optional().describe("Only sessions created by this session id. On the CLI, me means the authenticated session."),
      query: z.string().optional(),
      recent: z.boolean().optional().describe("Newest activity first, including across groups."),
      agents_only: z.boolean().optional(),
      device: Id.optional(),
      topic: Id.optional().describe("Only the sessions of this topic."),
      ...pageParams,
    }),
    result: page(CoveSessionSchema).extend({ cursor: CursorSchema.optional() }),
    callers: ["client", "cli"],
    paged: true,
    topic: "sessions",
    milestone: "M1",
    audit: false,
  }),
  "session/events": defineOp({
    description: "A bounded page of domain session-list changes and committed timeline events after a boot-scoped cursor. An absent cursor starts at the live edge.",
    params: z.object({ cursor: CursorSchema.optional(), limit: pageParams.limit, sessions: z.array(Id).optional() }),
    result: z.object({ items: z.array(JsonObjectSchema), cursor: CursorSchema, reset: z.boolean(), more: z.boolean() }),
    callers: ["cli"],
    milestone: "M3",
    audit: false,
  }),
  "session/get": defineOp({
    description: "The session at its hosted cursor, its pending interactions and undelivered inputs.",
    params: z.object({ session: Id }),
    result: z.object({ session: SessionSchema, cursor: CursorSchema, interactions: z.array(InteractionSchema), inputs: z.array(PendingInputSchema), status: SessionStatusSchema.optional() }),
    callers: ["cli"],
    milestone: "M3",
    audit: false,
  }),
  "session/keys": defineOp({
    description: "Sends text and named keys in order on a short-lived ABP terminal attachment.",
    params: z.object({ session: Id, request_id: RequestId, keys: z.array(z.string().min(1)).min(1) }),
    result: Empty,
    errors: ["no_terminal", "host_unreachable", "archived"],
    callers: ["cli"],
    milestone: "M3",
    audit: true,
  }),
  "session/create": defineOp({
    description: "Opens a session on a device, in an existing worktree, a new worktree or a plain directory. An optional provider ID and config.model/effort choose a registered model.",
    params: z.object({
      request_id: RequestId,
      device: Id,
      name: SessionNameSchema.optional(),
      title: SessionTitleSchema.optional().describe("Display title set at creation. Agent titles cannot replace it."),
      agent: z.string().describe("ABP agent id."),
      form: z.literal("terminal").optional(),
      report: z.boolean().optional().describe("Report this delegation to the calling session. Defaults to true for agent creates."),
      report_wait: z.boolean().optional().describe("The caller will wait for the first result."),
      place: PlaceSchema,
      subdir: z.string().optional().describe("Working directory relative to the workspace."),
      config: LaunchConfig.optional(),
      service: Id.optional(),
      first_input: FirstInputSchema.optional(),
    }),
    result: z.object({ session: SessionSchema, report: z.boolean().optional(), first_input: InputReceiptSchema.optional(), worktree: WorktreeSchema.optional() }),
    errors: [
      "name_taken",
      "agent_unavailable",
      "service_not_for_agent",
      "file_exists",
      "branch_exists",
      "branch_checked_out",
      ...WORKTREE_LOOKUP_ERRORS,
      "git_failed",
      "worktree_created_session_failed",
      "launch_failed",
      "host_unreachable",
    ],
    callers: ["client", "cli", "task"],
    milestone: "M1",
    audit: true,
  }),
  "session/resume_preview": defineOp({
    description: "What continuing an archived session needs. When `service_removed`, the client has the user pick a service or the agent's own subscription first.",
    params: z.object({ session: Id }),
    result: z.object({
      needs: openEnum(["ready", "checkout", "location"], "What resuming needs: nothing, checking out the branch, or choosing where."),
      branch: z.string().optional(),
      device_online: z.boolean(),
      service_removed: z.boolean(),
    }),
    errors: ["already_live", "not_resumable", "host_unreachable"],
    callers: ["client"],
    milestone: "M1",
    audit: false,
  }),
  "session/resume": defineOp({
    description:
      "Continues an archived session in its old `subdir`: unarchives it and moves `opened_at`. `service` absent keeps the old one, `null` uses the agent's own subscription, an id switches to that service.",
    params: z.object({
      request_id: RequestId,
      session: Id,
      location: openEnum(
        ["main", "new_branch"],
        "Where to continue if the original checkout cannot be restored. A new branch uses the original name and path, starting at the main checkout.",
      ).optional(),
      service: ServiceChoice.optional(),
      config: LaunchConfig.optional(),
      first_input: FirstInputSchema.optional(),
    }),
    result: z.object({
      session: SessionSchema,
      first_input: InputReceiptSchema.optional(),
      dropped_name: SessionNameSchema.optional().describe("Former name when another session already claimed it."),
    }),
    errors: [
      "already_live",
      "location_required",
      "service_removed",
      "service_not_for_agent",
      "agent_unavailable",
      "launch_failed",
      "not_resumable",
      "host_unreachable",
      "file_exists",
      "branch_exists",
      "git_failed",
    ],
    callers: ["client", "cli", "task"],
    milestone: "M1",
    audit: true,
  }),
  "session/mark_seen": defineOp({
    description: "Moves how far the caller has seen the session (only forward). From M4 it also withdraws this session's notifications on the caller's other clients.",
    params: z.object({ session: Id, seen_at: TimestampSchema }),
    result: Empty,
    callers: ["client"],
    milestone: "M1",
    audit: false,
  }),
  "session/report_wait": defineOp({
    description: "Renew a wait for the calling session, or acknowledge the particular turn whose result reached it.",
    params: z.object({
      session: Id,
      input_id: Id.optional(),
      received: Id.optional(),
      phase: z.string().startsWith("waiting/").optional().describe("The waiting_phase returned with the question that was printed."),
    }),
    result: Empty,
    callers: ["cli"],
    audit: false,
    milestone: "M3",
  }),
  "session/read": defineOp({
    description:
      "The latest turns of a session, newest last, read from the hub's hosted store (there while its node is away). `latest` returns only the last reply of the newest turn that has one. With `screen`, also the visible screen of its terminal from the node.",
    params: z.object({
      session: Id,
      input_id: Id.optional().describe("Read only the turn that received this input and report its delivery state."),
      turns: z.int().min(1).max(READ_TURNS_MAX).optional().describe(`How many of the latest turns; default ${READ_TURNS_DEFAULT}.`),
      latest: z
        .boolean()
        .optional()
        .describe(
          "Only the last reply of the newest turn that has one: the last `phase: final` message when there is one, else the last answer; a running turn without answers falls back to the previous turn. Takes precedence over `turns`.",
        ),
      screen: z.boolean().optional().describe("Also read the terminal's visible screen; needs the session's node online."),
    }),
    result: z.object({
      session: Id,
      turns: z.array(ReadTurnSchema),
      waiting_phase: z.string().optional().describe("Opaque identifier for this wait within a delegated turn."),
      wait_state: z.enum(["waiting", "exited", "archived"]).optional().describe("The recipient needs a response or can no longer receive this input."),
      delivery: z.object({ state: InputStateSchema, returned: z.boolean().optional(), turn: TurnStatusSchema.optional(), pending_inputs: z.int(), pending_interactions: z.int() }).optional(),
      screen: ReadScreenSchema.optional(),
    }),
    errors: ["host_unreachable", "no_terminal"],
    callers: ["cli"],
    milestone: "M1",
    audit: false,
  }),
  "session/switch_service": defineOp({
    description: "Selects the provider, raw model name and effort for the next prompt. Pushed as `pending_switch` on the `sessions` topic.",
    params: z.object({ session: Id, service: ServiceChoice, model: z.string().optional(), effort: z.string().optional() }),
    result: z.object({ pending: z.object({ service: ServiceChoice, model: z.string().optional(), effort: z.string().optional() }) }),
    errors: ["service_not_for_agent", "archived", "service_removed"],
    callers: ["client"],
    milestone: "M6",
    audit: true,
  }),
  "session/switch_history": defineOp({
    description: "Service switch receipts for this session, newest first. Includes failed switches whose prompts were never submitted.",
    params: z.object({ session: Id, ...pageParams }),
    result: page(ServiceSwitchReceiptSchema),
    callers: ["client"],
    paged: true,
    milestone: "M6",
    audit: false,
  }),
  "session/ops": defineOp({
    description: "What agents in other sessions did to this session (from the audit log).",
    params: z.object({ session: Id, ...pageParams }),
    result: page(z.object({ id: Id, at: TimestampSchema, actor: CoveActorSchema, method: z.string() })),
    callers: ["client"],
    paged: true,
    milestone: "M3",
    audit: false,
  }),
} as const;
