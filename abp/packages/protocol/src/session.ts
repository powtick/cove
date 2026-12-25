import * as z from "zod";

import { BackgroundStateSchema } from "./background.js";
import { CapabilitiesSchema } from "./capability.js";
import { type ExtPatch, ExtPatchSchema, ExtSchema, HostSchema, mergeExt, OperationRequestSchema, TimestampSchema } from "./common.js";
import { InteractionKindSchema } from "./interaction.js";
import { SubagentInfoSchema, TodoEntrySchema } from "./item.js";
import { jsonEqual } from "./json.js";
import { type OpenEnum, openEnum } from "./schema.js";
import { TurnStatusSchema } from "./turn.js";

/** Session sources this version knows. */
export const SESSION_SOURCES = ["terminal", "sdk", "app-server", "acp", "runtime"] as const;
export type SessionSource = OpenEnum<(typeof SESSION_SOURCES)[number]>;
export const SessionSourceSchema = openEnum(
  SESSION_SOURCES,
  "How the bridge reaches the agent; fixed for the life of a session. `terminal` (a terminal it observes, plus the agent's records, hooks and screen) is the only form so far; the structured forms are named but not specified yet.",
);

/** Support levels this version knows. */
export const SUPPORT_LEVELS = ["supported", "untested", "unsupported"] as const;
export type SupportLevel = OpenEnum<(typeof SUPPORT_LEVELS)[number]>;
export const SupportLevelSchema = openEnum(
  SUPPORT_LEVELS,
  "How well the adapter supports this agent version: `supported` (tested), `untested` (in range but not tested, or unknown), `unsupported` (outside the range). Check the session capabilities for write access.",
  "untested",
);

export const AgentInfoSchema = z
  .object({
    id: z.string().describe("Adapter agent id, for example `claude-code`."),
    name: z.string().optional().describe("Display name."),
    version: z.string().optional().describe("Agent version as the agent reports it, when known."),
    support: SupportLevelSchema,
  })
  .describe("Which agent runs the session. For display only: clients decide behavior from capabilities.");
export type AgentInfo = z.infer<typeof AgentInfoSchema>;

/** Native id confidence levels this version knows. */
export const NATIVE_CONFIDENCE = ["assigned", "confirmed", "inferred"] as const;

export const NativeRefSchema = z
  .object({
    id: z.string().describe("The agent's own session id."),
    confidence: openEnum(
      NATIVE_CONFIDENCE,
      "`assigned` (given at launch, not seen in a record yet), `confirmed` (seen in a hook or record that matches this terminal), `inferred` (guessed from directories and times).",
      "inferred",
    ),
    previous: z.array(z.string()).optional().describe("Native ids this session used before, oldest first."),
  })
  .describe("The agent's own session id. May arrive late and may change (`/clear`, resume within the process).");
export type NativeRef = z.infer<typeof NativeRefSchema>;

export const WorkspaceSchema = z
  .object({
    id: z.string().describe("Opaque and stable, given by the product per repository root (not the path itself)."),
    name: z.string().describe("Repository or directory name. A product's own project name goes into `Session.ext`."),
    repo: z
      .object({
        name: z.string().optional(),
        identity: z.string().optional().describe("Repository identity without paths (for example a digest of the remote), to group checkouts."),
      })
      .optional(),
    branch: z.string().optional(),
    worktree: z.object({ id: z.string(), name: z.string().optional(), primary: z.boolean().optional() }).optional(),
    subdir: z.string().optional().describe("The agent's working directory relative to the repository root; absent at the root."),
  })
  .describe("The agent's working directory or code checkout, not a tenant or team (those go into `Session.ext`). Never a local path.");
export type Workspace = z.infer<typeof WorkspaceSchema>;

/** Title sources this version knows. */
export const TITLE_SOURCES = ["user", "agent", "auto", "terminal"] as const;
export const TitleSourceSchema = openEnum(
  TITLE_SOURCES,
  "A `user` title set at creation or with `session/set_meta` takes precedence over `agent` (the agent's own session name), `auto` (supplied at creation or taken from the first message) and `terminal` (the terminal title). A title a product generates goes into `Session.ext`.",
  "auto",
);

/** Session origins this version knows. */
export const ORIGIN_KINDS = ["new", "resume", "fork", "external", "imported"] as const;

export const SessionOriginSchema = z
  .object({
    kind: openEnum(
      ORIGIN_KINDS,
      "`new`, `resume` (continues another session), `fork`, `external` (started outside the product and discovered), `imported` (from the agent's history on this machine).",
      "new",
    ),
    from_session: z.string().optional().describe("For `resume` and `fork`: the source session."),
    from_item: z.string().optional().describe("For `fork`: where it was forked."),
  })
  .describe("How the session came to be.");
export type SessionOrigin = z.infer<typeof SessionOriginSchema>;

export const ParentRefSchema = z
  .object({ session: z.string(), item: z.string().optional().describe("The item in the parent session that started this one.") })
  .describe("For a sub-agent of the agent's own bridged as a session: its parent.");
export type ParentRef = z.infer<typeof ParentRefSchema>;

export const RunSchema = z
  .object({
    id: z.string().describe("This agent process; a new process gets a new id."),
    started_at: TimestampSchema,
    writable: z.boolean().describe("Whether the bridge can type into it."),
  })
  .describe("The agent process currently bridged.");
export type Run = z.infer<typeof RunSchema>;

export const WithheldCapabilitySchema = z
  .object({
    capability: z.string(),
    reasons: z
      .array(z.string())
      .describe(
        "Reason names (open): `not_supported_by_agent`, `version_unknown`, `untested_version`, `unsupported_version`, `hook_missing`, `no_screen`, `read_only_terminal`, `external_session`, `condition_failed`, …",
      ),
    message: z.string().optional().describe('For people ("available once the hook is installed").'),
  })
  .describe("A capability the session does not offer, and why.");
export type WithheldCapability = z.infer<typeof WithheldCapabilitySchema>;

// ------------------------------------------------------------------ state

/** Presence values this version knows. */
export const PRESENCES = ["starting", "live", "detached", "exited", "unknown"] as const;
export type Presence = OpenEnum<(typeof PRESENCES)[number]>;

/** Activity values this version knows. */
export const ACTIVITIES = ["idle", "working", "waiting", "unknown"] as const;
export type Activity = OpenEnum<(typeof ACTIVITIES)[number]>;

/** Evidence kinds this version knows, strongest first. */
export const EVIDENCE = ["hook", "osc", "screen", "transcript", "process", "input"] as const;

export const SessionStateSchema = z
  .object({
    presence: openEnum(
      PRESENCES,
      "Is the agent there: `starting` (started, not ready for input yet), `live` (running, the bridge reaches it), `detached` (no live source: a cold or imported session), `exited` (the process ended; may be resumed), `unknown`.",
      "unknown",
    ),
    activity: openEnum(
      ACTIVITIES,
      "What the agent does in the foreground: `idle`, `working` (a turn runs), `waiting` (on an interaction), `unknown` (no evidence). Always `idle` when `exited`, `unknown` when `detached` or `unknown`.",
      "unknown",
    ),
    startup_blocked: z.boolean().optional().describe("The first terminal prompt has not appeared in time and no interaction explains why. Offer to open the terminal."),
    waiting_on: InteractionKindSchema.optional().describe("For `waiting`: on what kind of interaction."),
    turn: z.string().optional().describe("The running turn."),
    background: BackgroundStateSchema.optional(),
    subagents: z.array(SubagentInfoSchema).optional().describe("Session-wide index by sub-agent id, including nested agents, independent of loaded history."),
    since: TimestampSchema.describe("When `activity` last changed (stamped by the bridge)."),
    fresh: z.boolean().describe("Recent evidence backs this state; false means it may be out of date."),
    evidence: openEnum(EVIDENCE, "What the current `activity` rests on.").optional(),
    error: z
      .object({ name: z.string(), message: z.string(), resets_at: TimestampSchema.optional(), resets_text: z.string().optional() })
      .optional()
      .describe("The error that stopped the agent (for example a usage limit); cleared when a turn starts."),
    record: openEnum(["pending", "following", "none"], "The session record file: not seen yet, being read, or none.").optional(),
  })
  .describe("Session state: presence, foreground activity and turn, kept apart.");
export type SessionState = z.infer<typeof SessionStateSchema>;

// ------------------------------------------------------------------ session data

/** Config categories this version knows. */
export const CONFIG_CATEGORIES = ["model", "effort", "mode", "other"] as const;

export const ConfigOptionSchema = z
  .object({
    id: z.string().describe("`model`, `effort`, `mode`, or adapter-defined."),
    category: openEnum(CONFIG_CATEGORIES, "Kind of option.", "other"),
    label: z.string(),
    value: z.string().optional().describe("Current value."),
    value_source: openEnum(["reported", "screen", "launch", "unknown"], "Where the value comes from."),
    choices: z
      .array(
        z.object({
          value: z.string(),
          label: z.string().optional(),
          description: z.string().optional(),
          full_access: z.boolean().optional().describe("This permission mode grants full access. Absent means false."),
        }),
      )
      .optional()
      .describe("Known values (may be incomplete)."),
    settable: z.boolean().describe("Can be changed now."),
    applies: openEnum(["now", "restart"], "How a change takes effect: in the running process, or by restarting and resuming when idle.").optional(),
  })
  .describe("One session setting (model, effort, permission mode, …).");
export type ConfigOption = z.infer<typeof ConfigOptionSchema>;

/** Command sources this version knows. */
export const COMMAND_SOURCES = ["builtin", "skill", "user", "project", "plugin", "mcp"] as const;

export const SlashCommandSchema = z
  .object({
    name: z.string().describe("Without the slash."),
    description: z.string().optional(),
    input_hint: z.string().optional().describe("Hint for the arguments."),
    source: openEnum(COMMAND_SOURCES, "Where the command comes from."),
    interactive: z.boolean().optional().describe("Opens a screen in the terminal (a picker); cannot be run remotely, use `session/set_config` or `session/action`."),
  })
  .describe("A slash command the agent offers.");
export type SlashCommand = z.infer<typeof SlashCommandSchema>;

export const AgentActionSchema = z
  .object({
    id: z.string().describe("Stable id from the adapter."),
    kind: z.string().describe("`set_goal`, `clear_goal`, `review`, `compact`, `clear`, `_<ns>.<x>`, … (open)."),
    label: z.string(),
    description: z.string().optional(),
    params: z
      .array(
        z.object({
          id: z.string(),
          label: z.string(),
          type: openEnum(["text", "choice"], "Parameter type.", "text"),
          choices: z.array(z.string()).optional(),
          required: z.boolean().optional(),
        }),
      )
      .optional(),
    available: z.boolean().describe("Can be done now."),
    unavailable_reason: z.string().optional(),
  })
  .describe("Something the agent can do that has no method of its own (set a goal, review, compact, …).");
export type AgentAction = z.infer<typeof AgentActionSchema>;

export const AgentExtraSchema = z
  .object({
    key: z.string().describe("`goal`, `_<ns>.<x>`, … (open)."),
    label: z.string(),
    text: z.string().describe("Markdown."),
    status: z.string().optional().describe("Open: for a goal `active`, `paused`, `completed`."),
    updated_at: TimestampSchema,
  })
  .describe("Agent state worth showing on the session (a goal, …).");
export type AgentExtra = z.infer<typeof AgentExtraSchema>;

export const ContextUsageSchema = z
  .object({
    used_tokens: z.int().nonnegative().optional(),
    window_tokens: z.int().nonnegative().optional(),
    percent: z.number().min(0).max(100).optional().describe("When only a percentage is known (from the screen)."),
    source: openEnum(["agent", "screen"], "Where it was read."),
    updated_at: TimestampSchema,
  })
  .describe("Context window use. Cleared after compaction or clearing, until the next reply.");
export type ContextUsage = z.infer<typeof ContextUsageSchema>;

export const UsageLimitSchema = z
  .object({
    name: z.string().describe("Window name: `5h`, `7d`, … (open)."),
    used_percent: z.number().min(0).optional(),
    resets_at: TimestampSchema.optional().describe("Only when it can be expressed in UTC."),
    resets_text: z.string().optional().describe("The reset time as shown, when it cannot be converted."),
    state: openEnum(["ok", "warning", "exceeded"], "Limit state.", "ok"),
  })
  .describe("One usage limit window.");
export type UsageLimit = z.infer<typeof UsageLimitSchema>;

export const TodoListSchema = z
  .object({
    entries: z.array(TodoEntrySchema),
    item: z.string().describe("The item it came from."),
    turn: z.string().optional().describe("Owning turn for a turn-scoped list, even when its item is outside the loaded page."),
    updated_at: TimestampSchema,
  })
  .describe("The latest to-do list (`session.todos@1`), whatever is paged in.");
export type TodoList = z.infer<typeof TodoListSchema>;

/** Why the bridge's input queue is paused. */
export const QUEUE_PAUSE_REASONS = ["interrupted", "send_failed", "delivery_unknown", "restarted", "exited"] as const;

export const QueuePausedSchema = z
  .object({
    input_id: z.string().optional().describe("Input holding the queue after a failed or unconfirmed send. Match its id and revision to retry."),
    reason: openEnum(QUEUE_PAUSE_REASONS, "`interrupted`, `send_failed`, `delivery_unknown`, `restarted` (the bridge restarted), `exited` (the process ended)."),
  })
  .describe("The input queue is paused. A late delivery can clear an uncertain send. Use input/resume to resume explicitly.");

export const SessionExitSchema = z
  .object({
    code: z.int().optional().describe("Exit code."),
    signal: z.string().optional().describe("The signal that ended it."),
    last_line: z.string().optional().describe("The last line the program left on its terminal, at most 280 characters."),
  })
  .describe("How a process ended, as far as the product knows.");
export type SessionExit = z.infer<typeof SessionExitSchema>;

export const SessionSchema = z
  .object({
    id: z.string().describe("UUIDv7 from the generator the product injects; never the agent's native id."),
    host: HostSchema.optional(),
    agent: AgentInfoSchema,
    source: SessionSourceSchema,
    native: NativeRefSchema.optional(),
    workspace: WorkspaceSchema.optional(),
    title: z.string().optional(),
    title_source: TitleSourceSchema.optional(),
    origin: SessionOriginSchema.optional(),
    parent: ParentRefSchema.optional().describe("A parent written in the agent's own records (a sub-agent bridged as a session). Parents a product arranges go into `ext`."),
    run: RunSchema.optional().describe("The live process; absent when there is none."),
    state: SessionStateSchema,
    config: z.array(ConfigOptionSchema).optional().describe("Current settings (`session.config@1`)."),
    context: ContextUsageSchema.optional(),
    limits: z.array(UsageLimitSchema).optional(),
    todos: TodoListSchema.optional(),
    commands: z.array(SlashCommandSchema).optional().describe("Available slash commands (`session.commands@1`)."),
    actions: z.array(AgentActionSchema).optional().describe("Agent actions (`session.actions@1`)."),
    extras: z.array(AgentExtraSchema).optional(),
    resumable: z.boolean().optional().describe("Can be resumed after the process ended (`bridge.lifecycle@1`)."),
    queue_paused: QueuePausedSchema.optional(),
    capabilities: CapabilitiesSchema.prefault({}).describe("Session capabilities in effect."),
    withheld: z.array(WithheldCapabilitySchema).optional(),
    created_at: TimestampSchema,
    updated_at: TimestampSchema.describe("Last change of this object."),
    last_activity_at: TimestampSchema.describe("Last activity with content (a new item, a turn change); equals `created_at` until then."),
    close: OperationRequestSchema.optional().describe("The terminate request for this run, retained after exit and cleared on a successful relaunch."),
    exit: SessionExitSchema.optional().describe("How the last run ended, cleared on a successful relaunch."),
    archived_at: TimestampSchema.optional(),
    ext: ExtSchema.optional().describe("Extension data from `session/create`, `session/fork` and `session/set_meta` (merged by namespace)."),
  })
  .describe("A session: one agent session bridged to any number of clients. In the terminal form it follows the terminal, not the native id.");
export type Session = z.infer<typeof SessionSchema>;

const nullable = <T extends z.ZodType>(schema: T) => schema.nullable().optional();

/** The session's fields a patch can change: all but its id, source and creation time; `ext` merges instead. */
const PATCHABLE = SessionSchema.omit({ id: true, source: true, created_at: true, ext: true }).shape;

/** A session field in a patch: absent = unchanged; a field the session may lack can also be `null` = cleared. */
type PatchField<F> =
  F extends z.ZodOptional<infer T extends z.ZodType>
    ? z.ZodOptional<z.ZodNullable<T>>
    : F extends z.ZodDefault<infer T extends z.ZodType>
      ? z.ZodOptional<T>
      : F extends z.ZodPrefault<infer T extends z.ZodType>
        ? z.ZodOptional<T>
        : F extends z.ZodType
          ? z.ZodOptional<F>
          : never;

function patchField(field: z.ZodType): z.ZodType {
  // A description on the wrapper (`.optional().describe(…)`) moves to the new wrapper.
  const described = (patched: z.ZodType) => (field.description === undefined ? patched : patched.describe(field.description));
  if (field instanceof z.ZodOptional) return described(nullable(field.unwrap() as z.ZodType));
  if (field instanceof z.ZodDefault) return described((field.unwrap() as z.ZodType).optional());
  if (field instanceof z.ZodPrefault) return described((field.unwrap() as z.ZodType).optional());
  return field.optional();
}

export const SessionPatchSchema = z
  .object({
    ...(Object.fromEntries(Object.entries(PATCHABLE).map(([key, field]) => [key, patchField(field)])) as { [K in keyof typeof PATCHABLE]: PatchField<(typeof PATCHABLE)[K]> }),
    ext: ExtPatchSchema.optional().describe("Merged by namespace; `null` removes a namespace."),
  })
  .describe(
    "Changes to the session object. Per top-level field: absent = unchanged, `null` = cleared, a value replaces the whole field (objects such as `state` and `capabilities` too). Only `ext` merges, by namespace.",
  );
export type SessionPatch = z.infer<typeof SessionPatchSchema>;

const PATCH_KEYS = Object.keys(SessionPatchSchema.shape) as (keyof SessionPatch)[];

/** Applies a patch to a session; returns a new object. */
export function applySessionPatch(session: Session, patch: SessionPatch): Session {
  const out: Record<string, unknown> = { ...session };
  for (const key of Object.keys(patch) as (keyof SessionPatch)[]) {
    const value = patch[key];
    if (value === undefined) continue;
    if (key === "ext") {
      const merged = mergeExt(session.ext, value as ExtPatch);
      if (merged === undefined) delete out.ext;
      else out.ext = merged;
      continue;
    }
    if (value === null) delete out[key];
    else out[key] = value;
  }
  return out as Session;
}

/** The patch that turns `before` into `after` (top-level fields compared as JSON). */
export function diffSession(before: Session, after: Session): SessionPatch {
  const patch: Record<string, unknown> = {};
  for (const key of PATCH_KEYS) {
    if (key === "ext") {
      const ext: Record<string, unknown> = {};
      const a = before.ext ?? {};
      const b = after.ext ?? {};
      for (const ns of new Set([...Object.keys(a), ...Object.keys(b)])) {
        if (!(ns in b)) ext[ns] = null;
        else if (!jsonEqual(a[ns], b[ns])) ext[ns] = b[ns];
      }
      if (Object.keys(ext).length > 0) patch.ext = ext;
      continue;
    }
    const x = (before as Record<string, unknown>)[key];
    const y = (after as Record<string, unknown>)[key];
    if (jsonEqual(x, y)) continue;
    patch[key] = y === undefined ? null : y;
  }
  return patch as SessionPatch;
}

// ------------------------------------------------------------------ transient status

export const SessionStatusSchema = z
  .object({
    session: z.string(),
    activity_detail: nullable(z.object({ text: z.string().describe("At most 160 characters."), tool: z.string().optional(), since: TimestampSchema })).describe(
      "What the agent is doing, in one line; `null` clears it.",
    ),
    progress: nullable(z.number().min(0).max(100)).describe("Percent; `null` when not known."),
    terminal_title: nullable(z.string()),
    suggestion: nullable(z.object({ id: z.string(), text: z.string() })).describe("The agent's suggestion for the next prompt; a client takes it by sending it as a prompt."),
    typing: nullable(
      z.object({
        where: openEnum(["local", "remote"], "At the local terminal, or through terminal input frames from a client."),
        conn: z.string().optional().describe("For `remote`: the connection."),
      }),
    ).describe("Someone is typing into the terminal; `null` when they stopped."),
    awaiting_prompt: nullable(z.boolean()).describe("The bridge is holding input until the first terminal prompt. Cleared when the wait ends."),
    input_draft: nullable(z.boolean()).describe("The agent's input box holds text that was not submitted (from the screen)."),
  })
  .describe("Transient status (`session/status`): not numbered, not stored, sent only to clients that declared `session.status@1`. Fields that are absent did not change.");
export type SessionStatus = z.infer<typeof SessionStatusSchema>;

/** Applies a status update to the latest status. */
export function mergeStatus(current: SessionStatus | undefined, update: SessionStatus): SessionStatus {
  const out: Record<string, unknown> = { ...current, session: update.session };
  for (const [key, value] of Object.entries(update)) {
    if (key === "session" || value === undefined) continue;
    if (value === null) delete out[key];
    else out[key] = value;
  }
  return out as SessionStatus;
}

// ------------------------------------------------------------------ list

export const TurnPreviewSchema = z
  .object({
    status: TurnStatusSchema,
    ended_at: TimestampSchema.optional(),
    prompt: z.string().optional().describe("Start of the user input, at most 280 characters."),
    reply: z.string().optional().describe("Start of the last agent text, at most 280 characters."),
  })
  .describe("A preview of the last turn, for lists.");
export type TurnPreview = z.infer<typeof TurnPreviewSchema>;

export const SessionSummarySchema = SessionSchema.pick({
  id: true,
  host: true,
  agent: true,
  source: true,
  workspace: true,
  title: true,
  title_source: true,
  state: true,
  origin: true,
  parent: true,
  created_at: true,
  updated_at: true,
  last_activity_at: true,
  close: true,
  exit: true,
  archived_at: true,
  ext: true,
})
  .extend({
    model: z.string().optional().describe("Display name of the current model (the `model` config option)."),
    pending_interactions: z.int().nonnegative().describe("Interactions waiting for an answer."),
    pending_inputs: z.int().nonnegative().describe("Inputs the bridge holds."),
    last_turn: TurnPreviewSchema.optional(),
    read_only: z.boolean().describe("The session offers no capability that writes to the agent (external session, untested version, read-only terminal); not per connection."),
  })
  .describe("A session as listed (`bridge.sessions@1`): fields of the session, plus what a list shows. Kept in the store's summary table, so listing never opens a session's history.");
export type SessionSummary = z.infer<typeof SessionSummarySchema>;

// ------------------------------------------------------------------ aggregator

export const HostInfoSchema = z
  .object({
    host: HostSchema,
    status: openEnum(["connected", "connecting", "unreachable", "incompatible"], "Upstream connection state.", "unreachable"),
    last_seen_at: TimestampSchema.optional().describe("Last frame from the upstream bridge."),
    protocol_version: z.string().optional(),
    capabilities: CapabilitiesSchema.optional().describe("The upstream's bridge capabilities."),
    mirror: z.boolean().describe("The aggregator keeps an offline copy of this upstream's sessions."),
    hosted: z
      .boolean()
      .optional()
      .describe(
        "The aggregator keeps this upstream's store (`bridge.hosted_store@1`): its sessions are read from the aggregator, also while it is away, raw records and terminal logs included. Absent means false.",
      ),
  })
  .describe("One upstream bridge as an aggregator sees it (`bridge.hosts@1`).");
export type HostInfo = z.infer<typeof HostInfoSchema>;
