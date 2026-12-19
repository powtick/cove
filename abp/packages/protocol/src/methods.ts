/**
 * Client-to-bridge methods: parameters, results, the capability each needs
 * and its category. Bridge-to-client notifications are listed in
 * {@link NOTIFICATIONS}.
 */
import * as z from "zod";

import { CapabilitiesSchema } from "./capability.js";
import { CursorSchema, ExtPatchSchema, ExtSchema, HostSchema, TimestampSchema } from "./common.js";
import {
  EventEnvelopeSchema,
  HistoryResultSchema,
  ItemStreamSchema,
  SessionResetSchema,
  SessionSyncedSchema,
  SessionsChangedSchema,
  SubscribeFilterSchema,
  SubscribeResultSchema,
  TerminalInfoSchema,
  TerminalInputDroppedSchema,
  TerminalStateSchema,
  TurnResultSchema,
} from "./event.js";
import { FirstInputSchema, InputPartSchema, InputReceiptSchema } from "./input.js";
import { AnswerSchema, ResolutionSchema } from "./interaction.js";
import { JsonObjectSchema, JsonValueSchema } from "./json.js";
import { CounterSchema, openEnum, PositiveSchema, UInt16Schema } from "./schema.js";
import { ConfigOptionSchema, HostInfoSchema, SessionSchema, SessionStatusSchema, SessionSummarySchema } from "./session.js";

// ------------------------------------------------------------------ initialize

export const ClientInfoSchema = z.object({ name: z.string().describe("Client name."), version: z.string().optional() }).describe("Client identification, for logs and display.");
export type ClientInfo = z.infer<typeof ClientInfoSchema>;

export const ServerInfoSchema = z.object({ name: z.string().describe("Bridge name."), version: z.string().optional() }).describe("Bridge identification, for logs and display.");
export type ServerInfo = z.infer<typeof ServerInfoSchema>;

export const LimitsSchema = z
  .object({
    max_frame_payload: PositiveSchema.describe("Largest frame payload, in bytes."),
    max_input_bytes: PositiveSchema.describe("Largest input: all parts of one prompt, sub-agent message, steer, command or action, in bytes."),
    ping_interval_ms: PositiveSchema.describe("Idle time after which the bridge sends `ping`."),
    ping_timeout_ms: PositiveSchema.describe("Silence after which the bridge closes the connection."),
    max_ext_bytes: PositiveSchema.describe("Largest `ext` of one call, serialized, in bytes."),
  })
  .describe("Limits on this connection.");
export type Limits = z.infer<typeof LimitsSchema>;

export const InitializeParamsSchema = z
  .object({
    protocol_versions: z.array(z.string()).describe("Protocol versions the client speaks, preferred first; `draft` before the first release."),
    client: ClientInfoSchema,
    capabilities: CapabilitiesSchema.optional().describe("Client capabilities: what the client can consume (`stream.delta@1`, `session.status@1`). Default none."),
  })
  .describe("Parameters of `initialize`.");
export type InitializeParams = z.infer<typeof InitializeParamsSchema>;

export const InitializeResultSchema = z
  .object({
    protocol_version: z.string(),
    server: ServerInfoSchema,
    host: HostSchema.optional(),
    capabilities: CapabilitiesSchema.prefault({}).describe("Bridge capabilities (`bridge.sessions@1`, …)."),
    connection: z.object({
      id: z.string().describe("The connection id the product gave: for logs, and to recognize itself in `typing` and `controller`."),
    }),
    limits: LimitsSchema,
  })
  .describe("Result of `initialize`.");
export type InitializeResult = z.infer<typeof InitializeResultSchema>;

/** Client capabilities this version defines. */
export const CLIENT_CAPABILITIES = ["stream.delta@1", "session.status@1"] as const;

// ------------------------------------------------------------------ params

const session = z.string().describe("Session id.");
const idempotency_key = z.string().optional().describe("Repeating a request with the same key returns the first result; the same key with other parameters gives `idempotency_mismatch`.");
const input_id = z.string().min(1).describe("Client-chosen, unique within the session; also the input's idempotency key.");
const expected_run = z.string().optional().describe("Only act while `Session.run.id` is this; otherwise `stale_request`.");
const ext = ExtSchema.optional().describe("Extension data, carried verbatim onto the input (`PendingInput`, the receipt, the user message, and the turn it starts).");
const parts = z.array(InputPartSchema).min(1);

export const SessionsListParamsSchema = z
  .object({
    host: z.string().optional(),
    workspace: z.string().optional().describe("Workspace id."),
    archived: z.enum(["active", "archived", "all"]).optional().describe("Default `active`."),
    before: z.string().optional().describe("Page token."),
    limit: z.int().min(1).max(500).optional().describe("Default 50."),
  })
  .describe("Parameters of `sessions/list`.");
export const SessionsListResultSchema = z
  .object({
    sessions: z.array(SessionSummarySchema).describe("Newest `last_activity_at` first."),
    next: z.string().optional(),
    cursor: CursorSchema.describe("Position of the list stream when this page was read."),
  })
  .describe("Result of `sessions/list`.");
export type SessionsListResult = z.infer<typeof SessionsListResultSchema>;

export const SubscribeParamsSchema = z
  .object({
    session,
    after: CursorSchema.optional().describe("Replay after this position (the last event applied); absent for a snapshot."),
    tail_turns: z.int().min(0).max(1000).optional().describe("Turns in the snapshot. Default the bridge's `tail_turns` (20)."),
    terminal: z.boolean().optional().describe("Also attach to the terminal plane."),
    filter: SubscribeFilterSchema.optional(),
    fold: z.boolean().optional().describe("Fold finished turns in the snapshot (`history.fold@1`)."),
  })
  .describe("Parameters of `session/subscribe`.");

export const HistoryParamsSchema = z
  .object({
    session,
    before: z.string().describe("Token from the snapshot or the previous page."),
    turns: z.int().min(1).max(1000).optional().describe("At most this many turns. Default `history_page_turns` (20)."),
    epoch: CounterSchema.describe("The client's epoch; another one gives `epoch_changed`."),
    filter: SubscribeFilterSchema.optional(),
    fold: z.boolean().optional(),
  })
  .describe("Parameters of `session/history`.");

export const CreateParamsSchema = z
  .object({
    agent: z.string().describe("Agent id from the `bridge.lifecycle@1` parameters."),
    host: z.string().optional().describe("For an aggregator: which bridge. Direct: absent or this bridge's host id."),
    workspace: z.string().optional().describe("Workspace id; the product resolves it to a directory."),
    form: z.literal("terminal").optional(),
    title: z.string().optional().describe("Initial title. Automatic unless `title_source` is `user`."),
    title_source: openEnum(["auto", "user"], "Source of the initial title. Defaults to `auto`. A `user` title takes precedence over agent titles. Ignored without `title`.", "auto").optional(),
    config: z.record(z.string(), z.string()).optional().describe("Launch settings (model, effort, mode, …)."),
    first_input: FirstInputSchema.optional(),
    idempotency_key: z.string().min(1).describe("Required: retrying with the same key returns the same session."),
    ext: ExtSchema.optional().describe("Becomes `Session.ext`, and goes to the product with `launch`."),
    external_auth: z
      .boolean()
      .optional()
      .describe("The product supplies credentials for this launch: ignores `auth_required` in `unavailable.reasons` (requires `external_auth: true` on the agent in `bridge.lifecycle@1`)."),
  })
  .describe("Parameters of `session/create`.");

export const ResumeParamsSchema = z
  .object({
    session,
    config: z.record(z.string(), z.string()).optional(),
    first_input: FirstInputSchema.optional(),
    idempotency_key: z.string().min(1),
    ext: ExtSchema.optional().describe("Goes to the product with `launch`."),
  })
  .describe("Parameters of `session/resume`.");

export const SessionResultSchema = z
  .object({ session: SessionSchema, first_input: InputReceiptSchema.optional() })
  .describe("Result of `session/create`, `session/resume`, `session/adopt` and a confirmed `session/fork`.");

export const RewindPreviewSchema = z
  .object({
    token: z.string().describe("Pass back to confirm; stale once the timeline changes."),
    turns: z.array(z.string()).describe("Turns that would be removed."),
    files: z.array(z.enum(["restore", "keep"])).describe("What the agent can do with files; empty when it does not handle files."),
    returns_text: z.string().optional().describe("The withdrawn user input, to put back into the input box."),
  })
  .describe("Preview of `session/rewind`.");

export const ForkPreviewSchema = z
  .object({
    token: z.string(),
    turns: z.int().nonnegative().describe("Turns the new session keeps."),
    files: z.enum(["shared", "copied", "unknown"]).describe("Whether workspace files are shared or copied."),
  })
  .describe("Preview of `session/fork`.");

export const ItemContentParamsSchema = z
  .object({
    session,
    item: z.string(),
    field: z.string().describe("`text`, `output`, `input`, or `content.<n>` (the n-th content block)."),
    offset: z.int().nonnegative().optional().describe("Byte offset in the original. Default 0."),
    length: PositiveSchema.optional().describe("At most this many bytes. Default 1 MiB, never more than half of `max_frame_payload`."),
  })
  .describe("Parameters of `item/content`.");
export const ItemContentResultSchema = z
  .object({
    text: z.string().describe("This part of the original, cut at UTF-8 character boundaries."),
    offset: z.int().nonnegative(),
    total_bytes: z.int().nonnegative(),
    eof: z.boolean(),
  })
  .describe("Result of `item/content`.");

export const RespondParamsSchema = z
  .object({
    session,
    interaction: z.string(),
    occurrence: z.string().describe("The occurrence the client saw; another one gives `stale_request`."),
    option: z.string().optional().describe("Permission, plan approval, dialog: the option id."),
    answers: z.array(AnswerSchema).optional().describe("Give one answer per question on accept. Omit for decline or cancel."),
    values: JsonObjectSchema.optional().describe("Form: values by field id."),
    action: z.enum(["accept", "decline", "cancel"]).optional().describe("Action for the whole question set or form. Default `accept`."),
    reason: z.string().optional().describe("Reason or feedback; dropped where the capability's `accepts_reason` is false."),
    allow_persist: z.boolean().optional().describe("The user confirmed an option that writes configuration."),
    idempotency_key,
    ext: ExtSchema.optional().describe("Becomes `resolution.ext`."),
  })
  .describe("Parameters of `interaction/respond`.");
export const RespondResultSchema = z.object({ resolution: ResolutionSchema }).describe("Result of `interaction/respond`.");

const terminalColor = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/)
  .meta({ examples: ["#1A2b3C"] });
const cellPixels = z.uint32().positive();
export const TerminalDisplaySchema = z
  .object({
    fg: terminalColor,
    bg: terminalColor,
    cursor: terminalColor,
    cell: z.tuple([cellPixels, cellPixels]).describe("Cell width and height in device pixels."),
  })
  .describe("The size controller's default foreground, background and cursor colors (#rrggbb) and cell size.");
export type TerminalDisplay = z.infer<typeof TerminalDisplaySchema>;

export const TerminalResizeParamsSchema = z
  .object({
    session,
    cols: UInt16Schema,
    rows: UInt16Schema,
    display: TerminalDisplaySchema.optional(),
  })
  .describe("Parameters of `terminal/resize`.");

/** An empty result (`{}`). */
export const EmptyResultSchema = z.object({}).describe("An empty result: the method did what it was asked.");

const empty = EmptyResultSchema;
const onlySession = () => z.object({ session });
/** `{ input? }`: the input a confirmed rewind or an action that types into the agent started. */
const startedInput = () => z.object({ input: InputReceiptSchema.optional() });

/**
 * Method categories. ABP does not authorize: the product classifies requests
 * with {@link METHOD_CATEGORIES} and refuses what a connection may not do
 * before handing bytes to the bridge (answering `forbidden` with
 * `data.category`). Terminal input frames are `terminal.write`; extension
 * methods are classified by the product. Open enum.
 */
export const METHOD_CATEGORY_NAMES = ["read", "prompt", "answer", "interrupt", "configure", "lifecycle", "terminal.write"] as const;
export type MethodCategory = (typeof METHOD_CATEGORY_NAMES)[number];

/** Category of terminal input frames (frame kind 3). */
export const TERMINAL_INPUT_CATEGORY: MethodCategory = "terminal.write";

/** What the protocol says about one client-to-bridge method. */
export interface MethodSpec {
  /** What it does: the description of its `Command` variant. */
  readonly description: string;
  /** The one category products authorize it by. */
  readonly category: MethodCategory;
  /**
   * The capability it needs: a bridge capability (`bridge.*`) is checked
   * against `initialize`, any other against the session.
   * `interaction/respond` is checked per interaction kind
   * ({@link RESPOND_CAPABILITY}).
   */
  readonly capability?: string;
  readonly params: z.ZodObject;
  readonly result: z.ZodType;
}

const SPECS = {
  initialize: {
    description: "Negotiates the version. Must come first.",
    category: "read",
    params: InitializeParamsSchema,
    result: InitializeResultSchema,
  },
  ping: { description: "Liveness check; either side may send it.", category: "read", params: z.object({}), result: empty },
  "sessions/list": {
    description: "One page of session summaries.",
    category: "read",
    capability: "bridge.sessions@1",
    params: SessionsListParamsSchema,
    result: SessionsListResultSchema,
  },
  "sessions/watch": {
    description: "Turns list pushes (`sessions/changed`) on or off for this connection.",
    category: "read",
    capability: "bridge.sessions@1",
    params: z.object({ watch: z.boolean(), after: CursorSchema.optional().describe("Push changes after this list position.") }),
    result: z.object({ cursor: CursorSchema, reset: z.boolean().describe("The `after` position was not usable: list again.") }),
  },
  "sessions/import": {
    description: "Imports the agents' own session history on this machine (`bridge.import@1`).",
    category: "lifecycle",
    capability: "bridge.import@1",
    params: z.object({
      host: z.string().optional(),
      agent: z.string().optional(),
      since: TimestampSchema.optional(),
      limit: z.int().min(1).max(10_000).optional().describe("Default 200."),
    }),
    result: z.object({ imported: z.int().nonnegative(), skipped: z.int().nonnegative() }),
  },
  "session/create": {
    description: "Starts a new session (`bridge.lifecycle@1`).",
    category: "lifecycle",
    capability: "bridge.lifecycle@1",
    params: CreateParamsSchema,
    result: SessionResultSchema,
  },
  "session/resume": {
    description: "Continues an exited session with a new run, same session id (`bridge.lifecycle@1`).",
    category: "lifecycle",
    capability: "bridge.lifecycle@1",
    params: ResumeParamsSchema,
    result: SessionResultSchema,
  },
  "session/close": {
    description: "Stops bridging (`detach`) or ends the process (`terminate`) (`bridge.lifecycle@1`).",
    category: "lifecycle",
    capability: "bridge.lifecycle@1",
    params: z.object({ session, mode: z.enum(["detach", "terminate"]), idempotency_key, ext: ExtSchema.optional().describe("Terminate request metadata, kept on Session.close.") }),
    result: empty,
  },
  "session/adopt": {
    description: "Takes over an external session whose process ended (`session.adopt@1`).",
    category: "lifecycle",
    capability: "session.adopt@1",
    params: z.object({
      session,
      ext: ExtSchema.optional().describe("Goes to the product with `launch`."),
      idempotency_key: z.string().min(1),
    }),
    result: SessionResultSchema,
  },
  "hosts/list": {
    description: "Upstream bridges of an aggregator (`bridge.hosts@1`).",
    category: "read",
    capability: "bridge.hosts@1",
    params: z.object({}),
    result: z.object({ hosts: z.array(HostInfoSchema) }),
  },
  "session/subscribe": { description: "Starts receiving a session.", category: "read", params: SubscribeParamsSchema, result: SubscribeResultSchema },
  "session/unsubscribe": { description: "Stops receiving a session.", category: "read", params: onlySession(), result: empty },
  "session/history": { description: "Older turns.", category: "read", params: HistoryParamsSchema, result: HistoryResultSchema },
  "session/turn": {
    description: "One turn in full (`history.fold@1`).",
    category: "read",
    capability: "history.fold@1",
    params: z.object({ session, turn: z.string(), epoch: CounterSchema }),
    result: TurnResultSchema,
  },
  "session/set_meta": {
    description: "Changes ABP's title, archive mark or `ext` (`session.meta@1`).",
    category: "configure",
    capability: "session.meta@1",
    params: z.object({
      session,
      title: z.string().nullable().optional().describe("New title; `null` drops the user's title."),
      archived: z.boolean().optional(),
      idempotency_key,
      ext: ExtPatchSchema.optional().describe("Merged into `Session.ext` by namespace; `null` removes one."),
    }),
    result: empty,
  },
  "session/prompt": {
    description: "Starts a turn (`session.prompt@1`).",
    category: "prompt",
    capability: "session.prompt@1",
    params: z.object({
      session,
      input_id,
      parts,
      when_busy: z.enum(["queue", "reject"]).optional().describe("Default `queue` with `session.queue@1`, else `reject`."),
      expected_run,
      ext,
    }),
    result: InputReceiptSchema,
  },
  "session/steer": {
    description: "Adds input to the running turn (`session.steering@1`).",
    category: "prompt",
    capability: "session.steering@1",
    params: z.object({ session, input_id, parts, turn: z.string().optional().describe("Only into this turn."), expected_run, ext }),
    result: InputReceiptSchema,
  },
  "session/interrupt": {
    description: "Interrupts the running turn (`session.interrupt@1`).",
    category: "interrupt",
    capability: "session.interrupt@1",
    params: z.object({ session, turn: z.string().optional().describe("Only this turn."), idempotency_key, ext: ExtSchema.optional().describe("Kept on Turn.interrupt.") }),
    result: empty,
  },
  "session/agent_message": {
    description: "Sends text directly to one sub-agent (`session.agent_message@1`).",
    category: "prompt",
    capability: "session.agent_message@1",
    params: z.object({ session, agent: z.string().min(1).describe("Sub-agent id in the session index."), text: z.string().min(1), idempotency_key }),
    result: z.object({ state: z.enum(["queued", "delivered"]).describe("Accepted into the sub-agent's queue or delivered to it.") }),
  },
  "session/background_stop": {
    description: "Stops one background task or all background shell commands (`session.background_stop@1`).",
    category: "interrupt",
    capability: "session.background_stop@1",
    params: z
      .object({
        session,
        task: z.string().min(1).optional().describe("One background task id, including a sub-agent id."),
        all: z.literal(true).optional().describe("Stop all background shell commands."),
        idempotency_key,
      })
      .refine((p) => (p.task !== undefined) !== (p.all !== undefined), "Specify either task or all.")
      .meta({
        oneOf: [
          { type: "object", required: ["task"] },
          { type: "object", required: ["all"] },
        ],
      }),
    result: empty,
  },
  "input/cancel": {
    description: "Withdraws a queued input, or stops tracking an `unknown` one (`session.queue@1`).",
    category: "prompt",
    capability: "session.queue@1",
    params: z.object({ session, input_id: z.string() }),
    result: empty,
  },
  "input/resume": {
    description: "Resumes the paused queue, or retries the failed prompt named by `retry` (`session.queue@1`).",
    category: "prompt",
    capability: "session.queue@1",
    params: z.object({
      session,
      retry: z.object({ input_id, expected_rev: CounterSchema }).optional().describe("Retry the failed prompt holding this queue. If delivery is uncertain, resume without typing that prompt twice."),
    }),
    result: empty,
  },
  "input/update": {
    description: "Rewrites a queued input (`session.queue_edit@1`).",
    category: "prompt",
    capability: "session.queue_edit@1",
    params: z.object({ session, input_id: z.string(), parts, expected_rev: CounterSchema }),
    result: empty,
  },
  "input/move": {
    description: "Moves a queued input (`session.queue_edit@1`).",
    category: "prompt",
    capability: "session.queue_edit@1",
    params: z.object({ session, input_id: z.string(), before: z.string().optional().describe("Absent: to the end.") }),
    result: empty,
  },
  "input/send_now": {
    description: "Sends a queued input now: as steering while the agent works, right away when idle (`session.queue_edit@1`).",
    category: "prompt",
    capability: "session.queue_edit@1",
    params: z.object({ session, input_id: z.string() }),
    result: empty,
  },
  "session/rewind": {
    description: "Rewinds, in two steps: preview, then confirm (`session.rewind@1`).",
    category: "configure",
    capability: "session.rewind@1",
    params: z.object({
      session,
      to: z.string().optional().describe("Preview: rewind to before this turn."),
      preview: z.boolean().optional().describe("True for the preview step."),
      token: z.string().optional().describe("Confirm: the preview token."),
      files: z.enum(["restore", "keep"]).optional().describe("Confirm: one of the preview's choices. Default `keep`."),
      resend: FirstInputSchema.optional().describe("Confirm: send this as a new turn right after rewinding; its `ext` is the input's."),
      idempotency_key,
    }),
    result: z.union([RewindPreviewSchema, startedInput()]),
  },
  "session/fork": {
    description: "Forks, in two steps (`session.fork@1`).",
    category: "lifecycle",
    capability: "session.fork@1",
    params: z.object({
      session,
      at: z.string().optional().describe("Preview: keep up to this turn. Default the latest."),
      preview: z.boolean().optional(),
      token: z.string().optional(),
      first_input: FirstInputSchema.optional(),
      idempotency_key,
      ext: ExtSchema.optional().describe("Becomes the new session's `Session.ext`, and goes to the product with `launch`."),
    }),
    result: z.union([ForkPreviewSchema, SessionResultSchema]),
  },
  "session/set_config": {
    description: "Changes a setting (`session.config@1`).",
    category: "configure",
    capability: "session.config@1",
    params: z.object({ session, id: z.string(), value: z.string(), idempotency_key }),
    result: z.object({ config: z.array(ConfigOptionSchema), restarted: z.boolean() }),
  },
  "session/command": {
    description: "Runs a slash command; an input like a prompt (`session.commands@1`).",
    category: "configure",
    capability: "session.commands@1",
    params: z.object({ session, input_id, name: z.string(), args: z.string().optional(), expected_run, ext }),
    result: InputReceiptSchema,
  },
  "session/action": {
    description: "Does an agent action (`session.actions@1`).",
    category: "configure",
    capability: "session.actions@1",
    params: z.object({
      session,
      action: z.string().describe("`AgentAction.id`."),
      params: z.record(z.string(), z.string()).optional(),
      input_id: z.string().optional().describe("For actions that type into the agent: tracked as an input."),
      idempotency_key,
      ext: ExtSchema.optional().describe("Only together with `input_id` (an action that types nothing produces no record); else `invalid_params`."),
    }),
    result: startedInput(),
  },
  "interaction/respond": { description: "Answers an interaction.", category: "answer", params: RespondParamsSchema, result: RespondResultSchema },
  "interaction/approve_edited": {
    description: "Approves a permission with edited parameters (`interaction.edit_input@1`).",
    category: "answer",
    capability: "interaction.edit_input@1",
    params: z.object({
      session,
      interaction: z.string(),
      occurrence: z.string(),
      edited_input: JsonValueSchema.describe("The edited tool parameters, whole."),
      idempotency_key,
      ext: ExtSchema.optional().describe("Becomes `resolution.ext`."),
    }),
    result: RespondResultSchema,
  },
  "interaction/release": {
    description: "Hands an interaction back to the terminal (`interaction.release@1`).",
    category: "answer",
    capability: "interaction.release@1",
    params: z.object({ session, interaction: z.string(), occurrence: z.string() }),
    result: empty,
  },
  "item/content": {
    description: "Reads the original of a cut text (`item.full_content@1`).",
    category: "read",
    capability: "item.full_content@1",
    params: ItemContentParamsSchema,
    result: ItemContentResultSchema,
  },
  "terminal/attach": {
    description: "Attaches to the terminal plane (`terminal.view@1`).",
    category: "read",
    capability: "terminal.view@1",
    params: onlySession(),
    result: TerminalInfoSchema,
  },
  "terminal/detach": { description: "Detaches from the terminal plane.", category: "read", params: onlySession(), result: empty },
  "terminal/resize": {
    description: "Resizes the terminal; only the controller may (`terminal.input@1`).",
    category: "terminal.write",
    capability: "terminal.input@1",
    params: TerminalResizeParamsSchema,
    result: empty,
  },
  "terminal/take_control": {
    description: "Takes control of the terminal size (`terminal.input@1`).",
    category: "terminal.write",
    capability: "terminal.input@1",
    params: z.object({ session, cols: UInt16Schema.optional(), rows: UInt16Schema.optional(), display: TerminalDisplaySchema.optional() }),
    result: TerminalInfoSchema,
  },
} as const satisfies Record<string, MethodSpec>;

/** A schema with a description: itself when it has one, else a copy described as `fallback`. */
function described<T extends z.ZodType>(schema: T, fallback: string): T {
  return schema.description === undefined ? schema.describe(fallback) : schema;
}

/**
 * Every client-to-bridge method, in protocol order. The command schema, the
 * method list, the categories, the capabilities and the results are derived
 * from it, and the bridge's dispatch is typed by it: a method added here
 * without a handler fails the type check. Parameters and results without a
 * description of their own are described by the method.
 */
export const METHODS: typeof SPECS = Object.fromEntries(
  Object.entries(SPECS).map(([method, spec]) => [method, { ...spec, params: described(spec.params, `Parameters of \`${method}\`.`), result: described(spec.result, `Result of \`${method}\`.`) }]),
) as typeof SPECS;

export type CommandMethod = keyof typeof METHODS;
/** The parameters of a method, parsed. */
export type CommandParams<M extends CommandMethod> = z.output<(typeof METHODS)[M]["params"]>;
/** The result of a method. */
export type CommandResult<M extends CommandMethod> = z.output<(typeof METHODS)[M]["result"]>;

/** Methods a client may call, in protocol order. */
export const COMMAND_METHODS = Object.keys(METHODS) as readonly CommandMethod[];

/** Whether `method` is a client-to-bridge method this version defines. */
export function isCommandMethod(method: string): method is CommandMethod {
  return Object.hasOwn(METHODS, method);
}

type CommandVariant<M extends CommandMethod> = z.ZodObject<{ method: z.ZodLiteral<M>; params: (typeof METHODS)[M]["params"] }>;
type CommandVariants = { [M in CommandMethod]: CommandVariant<M> }[CommandMethod];

/** Every client-to-bridge request, as `{ method, params }`. */
export const CommandSchema = z
  .discriminatedUnion(
    "method",
    COMMAND_METHODS.map((method) => z.object({ method: z.literal(method), params: METHODS[method].params }).describe(METHODS[method].description)) as unknown as [
      CommandVariants,
      ...CommandVariants[],
    ],
  )
  .describe("A client-to-bridge request.");
export type Command = z.infer<typeof CommandSchema>;

/** The session a command targets, if any. */
export function commandSession(command: Command): string | undefined {
  const params = command.params as { session?: unknown };
  return typeof params.session === "string" ? params.session : undefined;
}

/** The category of every client-to-bridge method; each method has exactly one. */
export const METHOD_CATEGORIES = Object.fromEntries(COMMAND_METHODS.map((m) => [m, METHODS[m].category])) as Readonly<Record<CommandMethod, MethodCategory>>;

/** The capability each method needs, for the methods that need one (see {@link MethodSpec.capability}). */
export const METHOD_CAPABILITY = Object.fromEntries(
  COMMAND_METHODS.flatMap((m) => {
    const spec: MethodSpec = METHODS[m];
    return spec.capability === undefined ? [] : [[m, spec.capability]];
  }),
) as Readonly<Partial<Record<CommandMethod, string>>>;

/** The capability that lets a client answer interactions of a kind. */
export const RESPOND_CAPABILITY: Readonly<Record<string, string>> = {
  permission: "interaction.permission@1",
  question: "interaction.question@1",
  plan_approval: "interaction.plan_approval@1",
  form: "interaction.form@1",
  dialog: "interaction.dialog@1",
};

/** Results by method, for clients and the JSON Schema. */
export const COMMAND_RESULTS = Object.fromEntries(COMMAND_METHODS.map((m) => [m, METHODS[m].result])) as {
  readonly [M in CommandMethod]: (typeof METHODS)[M]["result"];
};

/** Bridge-to-client notifications and their parameters. */
export const NOTIFICATIONS = {
  "session/event": EventEnvelopeSchema,
  "session/reset": SessionResetSchema,
  "session/synced": SessionSyncedSchema,
  "session/status": SessionStatusSchema,
  "session/item_stream": ItemStreamSchema,
  "sessions/changed": SessionsChangedSchema,
  "hosts/changed": z.object({ host: HostInfoSchema }).describe("Parameters of `hosts/changed`: an upstream bridge changed."),
  "terminal/state": TerminalStateSchema,
  "terminal/input_dropped": TerminalInputDroppedSchema,
} as const;

/** JSON-RPC notification method that carries an {@link EventEnvelope}. */
export const EVENT_METHOD = "session/event";

/** Whether `method` is an extension method (`_<ns>/<method>`). */
export function isExtensionMethod(method: string): boolean {
  return /^_[a-z][a-z0-9_]*\/[A-Za-z0-9_./-]+$/.test(method);
}
