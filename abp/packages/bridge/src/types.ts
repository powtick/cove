import { DiagnosticSchema, InstallPlanSchema, LaunchRequestSchema, LaunchSpecSchema } from "@agent-bridge/adapter";
import {
  BytesSchema,
  ConfigOptionSchema,
  EventEnvelopeSchema,
  EventSchema,
  ExtSchema,
  HostSchema,
  InteractionSchema,
  ItemSchema,
  JsonValueSchema,
  MillisSchema,
  RawRecordSchema,
  SeqSchema,
  ServerInfoSchema,
  SessionExitSchema,
  SessionOriginSchema,
  SessionSchema,
  SessionSourceSchema,
  SessionSummarySchema,
  TerminalDisplaySchema,
  TurnSchema,
  WorkspaceSchema,
} from "@agent-bridge/protocol";
import { TermEntrySchema } from "@agent-bridge/raw";
import { ScreenSnapshotSchema } from "@agent-bridge/term";
import * as z from "zod";

const positive = (description: string) => z.int().positive().optional().describe(description);
const nonnegative = (description: string) => z.int().nonnegative().optional().describe(description);

export const LifecycleAgentSchema = z
  .object({
    id: z.string().describe("Adapter agent id."),
    version: z.string().optional().describe("Version installed here, as the product found out before launching."),
    unavailable: z
      .object({ reasons: z.array(z.string()), message: z.string().optional() })
      .optional()
      .describe("Why sessions cannot be created now (`not_installed`, `hook_missing`, `auth_required`, …)."),
    external_auth: z.boolean().optional().describe("The product can supply credentials for this agent at launch (`session/create` with `external_auth: true` ignores `auth_required`)."),
    command: z.boolean().optional().describe("Takes a `command` launch setting: the session runs that one command and ends with it."),
    config: z.array(ConfigOptionSchema).optional().describe("Launch settings offered."),
  })
  .describe("An agent the product can launch.");
export type LifecycleAgent = z.infer<typeof LifecycleAgentSchema>;

export const BridgeConfigSchema = z
  .object({
    server: ServerInfoSchema.describe("How the bridge introduces itself in `initialize`."),
    host: HostSchema.optional().describe("This bridge instance; stamped on sessions and summaries."),
    protocol_versions: z.array(z.string()).optional().describe("Protocol versions spoken, preferred first. Default: the current one."),
    hook_token: z.string().min(1).optional().describe("Credential for HTTP hooks. Without it all HTTP hook requests are rejected."),
    hook_url: z.string().optional().describe("Optional HTTP relay URL. Together with hook_token it supplies LaunchRequest.hooks for each launch."),
    home: z.string().describe("Home directory of the user the agents run as; adapters derive their file locations from it."),
    external_sessions: z.enum(["observe", "ignore"]).optional().describe("Hooks from sessions the product did not open: `observe` (default) bridges them read-only, `ignore` drops them."),
    terminal_takeover: z.boolean().optional().describe("Offer `bridge.terminal_takeover@1`: the product can attach a verified external terminal."),
    installed_hooks: z.record(z.string(), z.array(z.string())).optional().describe("Hook events installed globally, by agent id. Default: every hook the agent requires."),
    lifecycle: z
      .object({ agents: z.array(LifecycleAgentSchema) })
      .optional()
      .describe("Offer `bridge.lifecycle@1` for these agents: the product carries out `launch` and `stop_agent`."),
    import: z
      .object({ agents: z.array(z.string()) })
      .optional()
      .describe("Offer `bridge.import@1` for these agents: the product lists directories and reads files when asked."),
    extensions: z.array(z.string()).optional().describe("Extension methods (`_<ns>/<method>`) the product handles; others answer -32601."),
    strict_tested_only: z.boolean().optional().describe("Refuse sessions of agent versions that are not tested. Default false."),
    allow_untested_writes: z.boolean().optional().describe("Allow write capabilities for known agent versions inside the adapter's supported range even when not in its tested list. Default false."),
    ping_interval_ms: positive("Idle time after which the bridge pings a client. Default 25 000."),
    ping_timeout_ms: positive("Silence after which a client is closed. Default 60 000."),
    tail_turns: nonnegative("Turns in a snapshot by default. Default 20."),
    history_page_turns: positive("Turns per `session/history` page by default. Default 20."),
    max_item_text: positive("Longest text of one bounded field, in bytes; longer ones keep the start and the end. Default 64 KiB."),
    stale_after_ms: positive("Evidence older than this marks the state as possibly out of date. Default 30 minutes."),
    replay_max: positive("Most events replayed on a resume; more gives a snapshot. Default 500."),
    max_input_bytes: positive("Largest input (all parts). Default 256 KiB."),
    max_ext_bytes: positive("Largest `ext` of one call. Default 16 KiB."),
    input_retention: positive("Inputs per session remembered for idempotency. Default 1000."),
    status_min_interval_ms: nonnegative("Shortest interval between `session/status` notifications. Default 250."),
    idempotency_ttl_ms: positive("How long idempotency keys are remembered. Default 10 minutes."),
    startup_timeout_ms: positive("Report an unrecognized startup screen this long after launch. Omit to disable the prompt check."),
    delivery_timeout_ms: positive(
      "Time to confirm or accept an input after typing. Default 15 000. Both the wait after acceptance and late matching from the unknown record last up to 10 minutes or this interval if longer.",
    ),
    queue_max: positive("Inputs the bridge holds per session. Default 10."),
    permission_hold: z.enum(["off", "on"]).optional().describe("Hold permission hooks for remote answers. Default `on`."),
    resize_policy: z.enum(["local_first", "controller"]).optional().describe("Who decides the terminal size: the local window first (default), or the last client that acted."),
    history_page: positive("Raw records or events per store read while loading a session. Default 500."),
    rpc_timeout_ms: positive("How long a request to an agent may stay unanswered. Default 30 000."),
    transcript_poll_ms: nonnegative("Look at session record files this often on `tick`. 0 disables. Default 2000."),
    read_chunk: positive("Bytes asked for per file read. Default 65 536."),
    max_frame_payload: positive("Largest frame payload sent or accepted. Default 16 MiB."),
    terminal_high_water: positive("Terminal bytes in flight to one client above which it skips output until it drains. Default 1 MiB."),
    terminal_replay_bytes: nonnegative("Recent terminal output kept for an initial picture without a screen snapshot. Default 64 KiB."),
    terminal_log: z.boolean().optional().describe("Store each session's terminal output and sizes (`store_term`). Default true. With false nothing is stored, and new raw records have no `term_seq`."),
    local_input_hold_ms: nonnegative("How long a local keystroke holds the terminal. Default 1500."),
    local_input_max_wait_ms: positive("How long a step machine waits for the local user before giving up. Default 10 000."),
    exit_timeout_ms: positive("How long a normal exit may take before the product is told to stop the process. Default 10 000."),
  })
  .describe("Bridge engine settings. Adapters and the id generator are passed next to them.");
export type BridgeConfig = z.infer<typeof BridgeConfigSchema>;

export const TerminalSpecSchema = z
  .object({
    writable: z.boolean().describe("Whether the bridge may type into the terminal."),
    cols: z.int().min(1).max(0xffff),
    rows: z.int().min(1).max(0xffff),
    screen: z.boolean().optional().describe("The product feeds screen snapshots (`screen` input)."),
    local_view: z.boolean().optional().describe("The product shows this terminal in a local window (`local_first` resizing)."),
  })
  .describe("The terminal a session runs in.");
export type TerminalSpec = z.infer<typeof TerminalSpecSchema>;

export const SessionSpecSchema = z
  .object({
    id: z.string().min(1).describe("Session id, a UUIDv7 from the product's generator (the same id again after a restart)."),
    agent: z.string().describe("Agent id of the adapter (`claude-code`)."),
    source: SessionSourceSchema,
    native_id: z.string().optional().describe("The agent's own session id, when known (assigned at launch, or found)."),
    agent_version: z.string().optional().describe("Agent version, when the product found it out."),
    workspace: WorkspaceSchema.optional(),
    title: z.string().optional().describe("Initial title."),
    created_at: z.string().optional(),
    terminal: TerminalSpecSchema.optional().describe("Present when the session runs in a terminal the product owns."),
    run: z.string().optional().describe("The product's id of this process (a terminal id); default derived by the bridge."),
    reattach: z.object({ run: z.string() }).optional().describe("After a restart: the terminal of this run is still alive; continue it."),
    agent_link: z.boolean().optional().describe("A structured connection to the agent is open."),
    installed_hooks: z.array(z.string()).optional().describe("Hook events delivered to this agent. Default: the global setting."),
    transcript_path: z.string().optional().describe("The agent's session record file, when known."),
    facts: z.record(z.string(), z.string()).optional().describe("Facts from the product's own IO (config directories, branch, …)."),
    origin: SessionOriginSchema.optional(),
    external: z.boolean().optional().describe("Started outside the product: bridged read-only."),
  })
  .describe("A session the product starts bridging (or bridges again after a restart).");
export type SessionSpec = z.infer<typeof SessionSpecSchema>;

export const FileCursorSchema = z
  .object({
    offset: SeqSchema.describe("Bytes read so far."),
    ident: z.string().optional().describe("Fingerprint of the file's first record, to notice a replaced file."),
    file_id: z.string().optional().describe("Platform file identity (inode or the like) from `stat_file`."),
    role: z
      .string()
      .optional()
      .describe(
        "The role the file is read in, as its raw records are labelled (`subagent:<key>`, `segment`, `watch`, …); absent for the session's main record file. A restart follows the file in it again.",
      ),
  })
  .describe("Where reading a session record file stands.");
export type FileCursor = z.infer<typeof FileCursorSchema>;

export const SessionHeadSchema = z
  .object({
    raw_seq: SeqSchema.describe("Last raw record (0 if none)."),
    epoch: SeqSchema.describe("Current event epoch (0 if none)."),
    event_seq: SeqSchema.describe("Last event of that epoch (0 if none)."),
    term_seq: SeqSchema.describe("Last terminal log entry (0 if none)."),
    cursors: z.record(z.string(), FileCursorSchema).describe("Read positions of session record files, by path."),
    decoder: z.string().optional().describe("`<name>@<version>` of the decoder the current epoch was decoded with (from `begin_epoch`)."),
  })
  .describe("Where a session's stored streams end. The bridge reads history later, in pages, only when needed.");
export type SessionHead = z.infer<typeof SessionHeadSchema>;

/** Head of a session the store has never seen. */
export const EMPTY_HEAD: SessionHead = { raw_seq: 0, epoch: 0, event_seq: 0, term_seq: 0, cursors: {} };

/** Cursor keys starting with this are ABP's own bookkeeping, not paths of record files. */
export const RESERVED_CURSOR = "abp:";

/**
 * The cursor whose `offset` is the first raw record not decoded into the
 * current epoch's stored events (0 or absent: all of them are). The bridge
 * writes it while its store cannot be read and it records without decoding.
 */
export const UNDECODED_CURSOR = "abp:undecoded";

/** The cursor whose `ident` keeps the immutable creation time, which SessionPatch omits. */
export const CREATED_AT_CURSOR = "abp:created_at";

export const TurnPageSchema = z
  .object({
    turns: z.array(TurnSchema).describe("The latest `limit` turns with `pos` below `before_pos`, oldest first."),
    items: z.array(ItemSchema).describe("Items of those turns."),
    interactions: z.array(InteractionSchema).describe("Interactions of those turns."),
    has_more_before: z.boolean(),
  })
  .describe("A page of the timeline projection.");
export type TurnPage = z.infer<typeof TurnPageSchema>;

export const SummaryQuerySchema = z
  .object({
    host: z.string().optional(),
    workspace: z.string().optional(),
    archived: z.boolean().optional().describe("true: only archived; false: only not archived; absent: both."),
    before: z.string().optional().describe("Page token."),
    limit: z.int().positive(),
  })
  .describe("A query of the summary table.");
export type SummaryQuery = z.infer<typeof SummaryQuerySchema>;

export const SummaryPageSchema = z
  .object({ summaries: z.array(SessionSummarySchema).describe("Newest `last_activity_at` first."), next: z.string().optional() })
  .describe("A page of the summary table.");
export type SummaryPage = z.infer<typeof SummaryPageSchema>;

export const HookRequestSchema = z
  .object({
    headers: z.record(z.string(), z.string()).describe("Request headers; names are matched case-insensitively."),
    body: BytesSchema.describe("Request body, verbatim."),
  })
  .describe("A hook request as the product received it.");
export type HookRequest = z.infer<typeof HookRequestSchema>;

const now_ms = MillisSchema.describe("The caller's clock, in milliseconds.");
const session = z.string().describe("Session id.");
const conn = z.string().describe("Client connection id chosen by the product.");
const request = z.string().describe("Engine-chosen id pairing an output with its answer.");
const reason = z.string();
const unavailable = z.boolean().optional().describe("The store is temporarily unreachable. A session loading history records without decoding and retries later.");

const StoreRawSchema = z.object({ type: z.literal("store_raw"), session, record: RawRecordSchema }).describe("Append a raw record.");
const StoreEventSchema = z.object({ type: z.literal("store_event"), session, envelope: EventEnvelopeSchema }).describe("Append an event.");
const StoreTermSchema = z.object({ type: z.literal("store_term"), session, entry: TermEntrySchema }).describe("Append a terminal log entry.");
const StoreTurnSchema = z.object({ type: z.literal("store_turn"), session, epoch: z.int().min(1), turn: TurnSchema }).describe("Write the latest version of a turn into the projection.");
const BeginEpochSchema = z
  .object({ type: z.literal("begin_epoch"), session, epoch: z.int().min(1), decoder: z.string().describe("`<name>@<version>` of the decoder.") })
  .describe("A new epoch starts: store its events and projection from now on; older epochs may be deleted.");
const StoreCursorSchema = z.object({ type: z.literal("store_cursor"), session, path: z.string(), cursor: FileCursorSchema }).describe("Remember where reading a session record file stands.");
const PutSummarySchema = z.object({ type: z.literal("put_summary"), summary: SessionSummarySchema }).describe("Overwrite a session's row in the summary table.");
const StoreItemSchema = z.object({ type: z.literal("store_item"), session, epoch: z.int().min(1), item: ItemSchema }).describe("Write the latest version of an item into the projection.");
const StoreInteractionSchema = z
  .object({ type: z.literal("store_interaction"), session, epoch: z.int().min(1), interaction: InteractionSchema })
  .describe("Write the latest version of an interaction into the projection.");

/**
 * A write a shipped store ships to the aggregator that keeps its data: one
 * of the bridge's store outputs, as the engine gave it (the projection, the
 * streams, cursors, epochs and the summary).
 */
export const ShippedWriteSchema = z
  .discriminatedUnion("type", [StoreRawSchema, StoreEventSchema, StoreTermSchema, StoreTurnSchema, StoreItemSchema, StoreInteractionSchema, BeginEpochSchema, StoreCursorSchema, PutSummarySchema])
  .describe("A store write a shipped store ships: a store output of the bridge, unchanged.");
export type ShippedWrite = z.infer<typeof ShippedWriteSchema>;

export const BridgeInputSchema = z
  .discriminatedUnion("type", [
    z.object({ type: z.literal("open_session"), spec: SessionSpecSchema, now_ms }).describe("Start (or resume, after a restart) bridging a session."),
    z
      .object({
        type: z.literal("take_over_terminal"),
        session,
        now_ms,
        native_id: z.string().min(1),
        run: z.string().min(1),
        terminal: TerminalSpecSchema.extend({ writable: z.literal(true) }),
        ext: ExtSchema.optional(),
      })
      .describe("The product attached the running native session's terminal and can now write to it."),
    z.object({ type: z.literal("session_loaded"), session, head: SessionHeadSchema }).describe("Answer to `load_session`."),
    z.object({ type: z.literal("session_load_failed"), session, reason }).describe("`load_session` failed; the session is dropped."),
    z
      .object({
        type: z.literal("session_facts"),
        session,
        now_ms,
        native_id: z.string().optional(),
        transcript_path: z.string().optional(),
        agent_version: z.string().optional(),
        workspace: WorkspaceSchema.optional(),
        facts: z.record(z.string(), z.string()).optional(),
      })
      .describe("Facts the product found out while the session runs (from its own IO; business data goes into `ext`)."),
    z.object({ type: z.literal("forget_session"), session, now_ms }).describe("The product deleted the session's data."),
    z.object({ type: z.literal("raw_read"), session, request, records: z.array(RawRecordSchema) }).describe("Answer to `read_raw`."),
    z.object({ type: z.literal("events_read"), session, request, events: z.array(EventEnvelopeSchema) }).describe("Answer to `read_events`."),
    z.object({ type: z.literal("turns_read"), session, request, page: TurnPageSchema }).describe("Answer to `read_turns`."),
    z.object({ type: z.literal("history_read_failed"), session, request, reason, unavailable }).describe("A store read for a session failed."),
    z
      .object({
        type: z.literal("store_failed"),
        session,
        output: z.string().describe("The output that could not be stored (`store_event`, `store_raw`, …)."),
        epoch: z.int().min(1).optional().describe("For `store_event`: the event's epoch."),
        seq: SeqSchema.optional().describe("For `store_event`: the event's seq."),
        rows: z
          .array(z.discriminatedUnion("type", [StoreTurnSchema, StoreItemSchema, StoreInteractionSchema]))
          .optional()
          .describe("The projection writes that were not stored (the failed one, or those of a failed batch): the bridge writes each row again, at its latest version."),
        reason,
        now_ms,
      })
      .describe(
        "A store append or write for a session failed: what depends on it was not sent, the bridge tells subscribers it lost events, and it writes again the projection rows that were not stored.",
      ),
    z.object({ type: z.literal("summaries_listed"), request, page: SummaryPageSchema }).describe("Answer to `list_summaries`."),
    z.object({ type: z.literal("summaries_list_failed"), request, reason, unavailable }).describe("`list_summaries` failed."),
    z.object({ type: z.literal("close_session"), session, reason: z.string().optional(), exit: SessionExitSchema.optional(), now_ms }).describe("The agent process (its terminal) ended."),
    z.object({ type: z.literal("terminal_output"), session, bytes: BytesSchema, now_ms }).describe("Bytes the terminal program wrote."),
    z.object({ type: z.literal("terminal_resized"), session, cols: z.int().min(1), rows: z.int().min(1), now_ms }).describe("The terminal (PTY) has this size now."),
    z
      .object({ type: z.literal("terminal_view_resized"), session, cols: z.int().min(1), rows: z.int().min(1), now_ms })
      .describe("The product's local window for the terminal has this size (`local_first`)."),
    z
      .object({ type: z.literal("screen"), session, snapshot: ScreenSnapshotSchema, now_ms })
      .describe("A complete frame from the product's emulator. During synchronized output, wait for the end marker or the emulator's safety timeout."),
    z.object({ type: z.literal("local_input"), session, now_ms }).describe("Someone typed at the local terminal (the product writes the keys itself)."),
    z
      .object({ type: z.literal("hook_http"), hook_id: z.string().describe("The product's id of this request."), request: HookRequestSchema, now_ms })
      .describe("A hook request; answered with exactly one `hook_response` with the same id, possibly later."),
    z
      .object({ type: z.literal("session_hook"), hook_id: z.string(), session, body: BytesSchema, now_ms })
      .describe("Hook body for an open session. Only the embedding product may submit this input, after authenticating the source and binding it to this session."),
    z.object({ type: z.literal("file_changed"), path: z.string(), now_ms }).describe("A file the bridge reads may have changed."),
    z.object({ type: z.literal("file_read"), path: z.string(), offset: SeqSchema, bytes: BytesSchema, now_ms }).describe("Answer to `read_file`; fewer bytes than asked means end of file."),
    z.object({ type: z.literal("file_read_failed"), path: z.string(), offset: SeqSchema, reason, now_ms }).describe("A `read_file` failed."),
    z.object({ type: z.literal("file_stat"), path: z.string(), size: SeqSchema, file_id: z.string().optional(), now_ms }).describe("Answer to `stat_file`."),
    z.object({ type: z.literal("file_stat_failed"), path: z.string(), reason, now_ms }).describe("A `stat_file` failed (for example no such file)."),
    z.object({ type: z.literal("dir_listed"), request, path: z.string(), entries: z.array(z.string()).describe("File names (not paths)."), now_ms }).describe("Answer to `list_dir`."),
    z.object({ type: z.literal("dir_list_failed"), request, path: z.string(), reason, now_ms }).describe("A `list_dir` failed."),
    z.object({ type: z.literal("agent_bytes"), session, bytes: BytesSchema, now_ms }).describe("Bytes from the agent connection (structured forms)."),
    z.object({ type: z.literal("agent_closed"), session, now_ms }).describe("The agent connection closed."),
    z
      .object({
        type: z.literal("launch_result"),
        session,
        ok: z.boolean(),
        run: z.string().optional().describe("The product's id of the new process."),
        terminal: TerminalSpecSchema.optional().describe("The terminal it runs in."),
        reason: z.string().optional(),
        now_ms,
      })
      .describe("Answer to `launch`."),
    z
      .object({ type: z.literal("attachment_staged"), session, ref: z.string(), path: z.string().optional().describe("Where the agent can read it; absent when it could not be staged."), now_ms })
      .describe("Answer to `stage_attachment`."),
    z.object({ type: z.literal("plan_applied"), request, ok: z.boolean(), reason: z.string().optional() }).describe("Answer to `apply_plan`."),
    z
      .object({ type: z.literal("extension_result"), request, result: JsonValueSchema.optional(), error: JsonValueSchema.optional().describe("A JSON-RPC error object.") })
      .describe("Answer to `extension_call`."),
    z.object({ type: z.literal("client_connected"), conn, now_ms }).describe("A client connected."),
    z.object({ type: z.literal("client_bytes"), conn, bytes: BytesSchema, now_ms }).describe("Bytes from a client."),
    z.object({ type: z.literal("client_closed"), conn, now_ms }).describe("A client disconnected."),
    z.object({ type: z.literal("client_drained"), conn, now_ms }).describe("Everything sent to the client so far was taken by its transport."),
    z.object({ type: z.literal("store_connected"), now_ms }).describe("The store can be reached again: sessions recording without decoding retry reading history at once."),
    z
      .object({
        type: z.literal("update_capabilities"),
        lifecycle: z
          .object({ agents: z.array(LifecycleAgentSchema) })
          .optional()
          .describe("Updated `bridge.lifecycle@1` agent list."),
        import: z
          .object({ agents: z.array(z.string()) })
          .optional()
          .describe("Updated `bridge.import@1` agent list."),
        now_ms,
      })
      .describe("Dynamic bridge capabilities changed (for example, an agent was installed or its auth state changed): recomputes bridge capabilities and pushes `hosts/changed` when they differ."),
    z.object({ type: z.literal("tick"), now_ms }).describe("Time passed."),
  ])
  .describe("One input to the bridge engine.");
export type BridgeInput = z.infer<typeof BridgeInputSchema>;

export const BridgeNoticeSchema = z
  .discriminatedUnion("kind", [
    z
      .object({ kind: z.literal("event"), session, epoch: z.int().min(1), seq: SeqSchema, event: EventSchema })
      .describe("A numbered event, for the product's own features (push notifications, badges)."),
    z.object({ kind: z.literal("session_opened"), session: SessionSchema }).describe("A session is bridged."),
    z.object({ kind: z.literal("session_closed"), session, reason: z.string().optional() }).describe("A session is no longer bridged."),
    z.object({ kind: z.literal("diagnostic"), diagnostic: DiagnosticSchema }).describe("A structured diagnostic."),
    z
      .object({
        kind: z.literal("error"),
        code: z.string().describe("Stable snake_case code."),
        message: z.string(),
        session: z.string().optional(),
        conn: z.string().optional(),
      })
      .describe("Something was wrong with an input; the engine carried on."),
  ])
  .describe("Something the product may want to know.");
export type BridgeNotice = z.infer<typeof BridgeNoticeSchema>;

export const BridgeOutputSchema = z
  .discriminatedUnion("type", [
    z.object({ type: z.literal("load_session"), session }).describe("Read the session's head and answer with `session_loaded`."),
    z.object({ type: z.literal("read_raw"), session, request, from: SeqSchema, to: SeqSchema }).describe("Read raw records with seq in `[from, to]`; answer with `raw_read`."),
    z
      .object({ type: z.literal("read_events"), session, request, epoch: z.int().min(1), from: SeqSchema, to: SeqSchema })
      .describe("Read events of `epoch` with seq in `[from, to]`; answer with `events_read`."),
    z
      .object({ type: z.literal("read_turns"), session, request, epoch: z.int().min(1), before_pos: SeqSchema.optional(), limit: z.int().positive() })
      .describe("Read a page of the projection; answer with `turns_read`."),
    StoreRawSchema,
    StoreEventSchema,
    StoreTermSchema,
    StoreTurnSchema,
    StoreItemSchema,
    StoreInteractionSchema,
    BeginEpochSchema,
    StoreCursorSchema,
    PutSummarySchema,
    z.object({ type: z.literal("list_summaries"), request, query: SummaryQuerySchema }).describe("Query the summary table; answer with `summaries_listed`."),
    z
      .object({ type: z.literal("read_file"), path: z.string(), offset: SeqSchema, length: z.int().positive(), session: z.string().optional() })
      .describe("Read up to `length` bytes at `offset`; answer with `file_read`."),
    z.object({ type: z.literal("stat_file"), path: z.string(), session: z.string().optional() }).describe("Size and file identity; answer with `file_stat`."),
    z.object({ type: z.literal("list_dir"), request, path: z.string(), session: z.string().optional() }).describe("List a directory the adapter named; answer with `dir_listed`."),
    z
      .object({
        type: z.literal("terminal_write"),
        session,
        bytes: BytesSchema,
        durable: z.boolean().optional().describe("Write only after the session's earlier stores are done (the first write of an input)."),
      })
      .describe("Write bytes to the session's terminal."),
    z.object({ type: z.literal("terminal_display"), session, display: TerminalDisplaySchema }).describe("Update the colors and cell size reported by the terminal controller."),
    z.object({ type: z.literal("terminal_resize"), session, cols: z.int().min(1), rows: z.int().min(1) }).describe("Resize the session's terminal."),
    z.object({ type: z.literal("agent_send"), session, bytes: BytesSchema }).describe("Write bytes to the agent connection."),
    z
      .object({
        type: z.literal("client_send"),
        conn,
        bytes: BytesSchema,
        session: z.string().optional().describe("Session the frame is about: frames about one session reach a client in order."),
        durable: z.boolean().optional().describe("Carries stored state: send only after the session's earlier outputs, and not if one of its stores failed."),
      })
      .describe("Write bytes to a client."),
    z.object({ type: z.literal("client_close"), conn, reason: z.string() }).describe("Close a client connection."),
    z
      .object({ type: z.literal("hook_response"), hook_id: z.string(), status: z.int(), headers: z.record(z.string(), z.string()), body: BytesSchema })
      .describe("The HTTP response to a hook request; exactly one per `hook_http`."),
    z
      .object({
        type: z.literal("launch"),
        session,
        request: LaunchRequestSchema,
        spec: LaunchSpecSchema,
        workspace: z.string().optional().describe("Workspace id from `session/create`; the product resolves it to the working directory."),
        ext: ExtSchema.optional().describe("The `ext` of the call that caused it (create, resume, adopt, fork)."),
        external_auth: z.boolean().optional().describe("True when `session/create` requested `external_auth`: the product supplies credentials for this launch."),
      })
      .describe("Start the agent in a new terminal; answer with `launch_result`."),
    z.object({ type: z.literal("stop_agent"), session }).describe("End the agent process (a normal exit did not finish in time)."),
    z.object({ type: z.literal("stage_attachment"), session, ref: z.string() }).describe("Put an uploaded file where the agent can read it; answer with `attachment_staged`."),
    z.object({ type: z.literal("apply_plan"), request, plan: InstallPlanSchema }).describe("Ask the user, then write a configuration change; answer with `plan_applied`."),
    z
      .object({ type: z.literal("extension_call"), request, conn, method: z.string(), params: JsonValueSchema.optional() })
      .describe("A client called an extension method the product handles; answer with `extension_result`."),
    z.object({ type: z.literal("notify"), notice: BridgeNoticeSchema }).describe("Tell the product's own features."),
  ])
  .describe("One thing the product must do. Outputs are returned in the order they must happen.");
export type BridgeOutput = z.infer<typeof BridgeOutputSchema>;
