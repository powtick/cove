import {
  ABP_SESSION_ENV,
  type Action,
  type AgentDefinition,
  type Condition,
  composeInputText,
  conditionMet,
  type DecodeOutput,
  type Decoder,
  DecoderRunner,
  type Diagnostic,
  decoderName,
  type FollowRequest,
  type FormName,
  formOfSource,
  type HeldHook,
  type HistoryEntry,
  HOOK_AGENT_HEADER,
  HOOK_SESSION_HEADER,
  HOOK_TOKEN_HEADER,
  type HookDecision,
  type HookIdentity,
  type InputContext,
  type InputKind,
  type InputStrategy,
  joinPath,
  MAX_HISTORY_DEPTH,
  MAX_READ_RECORD_BYTES,
  manifestOf,
  manifestStatus,
  type NativeSessionInfo,
  type Observation,
  type Profile,
  pathWithin,
  queueDraftMatches,
  queueTextMatches,
  type RewindTurn,
  type RpcOutcome,
  recordDigest,
  requirementGroups,
  resolveProfile,
  type ScreenParser,
  type ScreenState,
  type SessionFacts,
  type SplitResult,
  type Step,
  type StructuredFacet,
  screenStateChanged,
  sequence,
  splitLines,
  TAKEN_TIMEOUT_MS,
  type TerminalFacet,
  type TerminalQuirks,
  type TextInputRequest,
  type TranscriptFile,
  transcriptAccepts,
  trimRecord,
} from "@agent-bridge/adapter";
import {
  AbpErrorCode,
  type Answer,
  type AnswerParams,
  type AttachmentParams,
  type Capabilities,
  COMMAND_RESULTS,
  type Command,
  type CommandMethod,
  type CommandParams,
  type ConfigOption,
  type Controller,
  type Cursor,
  canonicalJson,
  commandSession,
  concatBytes,
  diffSession,
  EVENT_METHOD,
  type Event,
  type EventEnvelope,
  type Ext,
  type ExtPatch,
  type FirstInput,
  type ForkParams,
  type HistoryResult,
  type HostInfo,
  type InputPart,
  type InputReceipt,
  type Interaction,
  type Item,
  inputFinal,
  inputText,
  interactionOpen,
  isJsonObject,
  type JsonObject,
  type JsonValue,
  jsonEqual,
  type KnownEvent,
  knownEvent,
  METHOD_CAPABILITY,
  mergeExt,
  mergeStatus,
  OperationRequestSchema,
  type PendingInput,
  PROTOCOL_VERSION,
  parseJson,
  type QueueParams,
  type RawChannel,
  type RawData,
  type RawRecord,
  RESPOND_CAPABILITY,
  type ResetReason,
  type Resolution,
  rawDataFromBytes,
  rawRecordText,
  type Session,
  type SessionExit,
  SessionExitSchema,
  SessionOriginSchema,
  type SessionPatch,
  type SessionSnapshot,
  type SessionState,
  type SessionStatus,
  type SessionSummary,
  type SlashCommand,
  type SubscribeFilter,
  type TerminalInfo,
  type Turn,
  timestampFromMillis,
  utf8DecodeStrict,
  utf8Encode,
} from "@agent-bridge/protocol";
import { DEFAULT_MODES, encodeKeys, encodePaste, keyEncoder, OscScanner, oscProbeReply, type ScreenSnapshot, type StatusReport } from "@agent-bridge/term";
import {
  DEFAULT_MAX_PAYLOAD,
  type ErrorObject,
  encodeRpc,
  failure,
  isErrorResponse,
  type Message,
  messageToJson,
  notification,
  parseMessage,
  type RequestId,
  request as rpcRequestMessage,
  success,
} from "@agent-bridge/wire";
import { checkAgentMessage, stopTarget } from "./background.js";
import { CatchUp, type CatchUpIo } from "./catchup.js";
import { decodeItemFromRaw, itemField, itemFieldText, sliceItemContent } from "./content.js";
import { type ForkHistory, readForkHistory } from "./fork-history.js";
import { abpError, ClientFront, type FrontClient, frontClient, invalidParams, RpcError } from "./front.js";
import { type MuxOutput, TerminalMux, TerminalOutput } from "./mux.js";
import { filterEvent, historyFromPage, parsePageToken, resetReasonFor, snapshotFromPage, turnFromPage } from "./pages.js";
import { previewToken } from "./preview.js";
import { Timeline } from "./timeline.js";
import {
  type BridgeConfig,
  type BridgeInput,
  type BridgeNotice,
  type BridgeOutput,
  CREATED_AT_CURSOR,
  EMPTY_HEAD,
  type FileCursor,
  type HookRequest,
  RESERVED_CURSOR,
  type SessionHead,
  type SessionSpec,
  SessionSpecSchema,
  type SummaryPage,
  type TerminalSpec,
  type TurnPage,
  UNDECODED_CURSOR,
} from "./types.js";

export { TAKEN_TIMEOUT_MS };

/** Generates session ids (UUIDv7). Injected by the product: ABP never generates random values. */
export interface Ids {
  session(): string;
}

/** Settings, the adapters the product bridges, and the session id generator. */
export interface BridgeOptions extends BridgeConfig {
  /** Host facts (such as custom agent config directories), overridden by per-session facts. */
  readonly adapterFacts?: Readonly<Record<string, string>>;
  /** Agent definitions made with `defineAgent`. The bridge knows no agent by itself. */
  readonly adapters: readonly AgentDefinition[];
  /** Session id generator; needed to create, fork, import and discover sessions. */
  readonly ids?: Ids;
  /**
   * How initial and resync terminal pictures are built (`"screen"` default, or `"replay"` to replay
   * raw PTY bytes with full ANSI color and scrollback whenever output is buffered).
   */
  readonly terminalPicture?: "screen" | "replay";
  /**
   * The product's own picture of a session's terminal, for a product that runs a full emulator for it
   * (scrollback, both screens, 24-bit color): everything that redraws it after a full reset, at the
   * output given to the bridge so far. Comes before `terminalPicture`; `undefined` falls back to it.
   */
  readonly drawTerminal?: (session: string) => Uint8Array | undefined;
}

const MAX_STEPS = 64;
const SUMMARY_COALESCE_MS = 250;

/** Session capabilities that write to the agent (a session without any is read-only in lists). */
const WRITE_CAPABILITIES = new Set([
  "session.prompt@1",
  "session.queue@1",
  "session.queue_edit@1",
  "session.steering@1",
  "session.interrupt@1",
  "session.agent_message@1",
  "session.background_stop@1",
  "session.rewind@1",
  "session.fork@1",
  "session.config@1",
  "session.commands@1",
  "session.actions@1",
  "input.attachments@1",
  "input.mentions@1",
  "interaction.permission@1",
  "interaction.question@1",
  "interaction.plan_approval@1",
  "interaction.form@1",
  "interaction.dialog@1",
  "interaction.edit_input@1",
  "terminal.input@1",
]);

/**
 * Where a session stands: its head is being read (`loading`); it is known
 * and not read further (`cold`); its history is being read back
 * (`hydrating`); it runs (`ready`). `recording`: its stored history cannot be
 * read for now, so its sources are stored without being decoded until it can.
 */
type Phase = "loading" | "cold" | "hydrating" | "recording" | "ready";

/** A session whose stored history cannot be read for now (the store is kept elsewhere and cannot be reached). */
interface Recording {
  /**
   * What to do once the store answers: read the history back (`hydrate`),
   * or go on decoding the stored raw records from `from` into the current
   * timeline (`decode`, when the timeline was whole already).
   */
  resume: "hydrate" | "decode";
  /** The first raw record not decoded into the stored events (also in the store, as the `abp:undecoded` cursor). */
  from: number;
  /** The head read when the session was loaded (hydrating again starts from it). */
  readonly head: SessionHead | undefined;
  /** When to try again, and the wait after that one. */
  retryAtMs: number;
  delayMs: number;
  /** A try is under way. */
  trying: boolean;
  /** `store_connected` arrived while a try was under way: retry at once if it fails as unavailable. */
  retryNow?: boolean | undefined;
  /** The timeline is whole: events may be numbered (what a restart changes, the records decoded at last). */
  emitting: boolean;
}

/** Tries to read a recording session's history again after this long at first, then twice as long each time, up to the longest. */
const RECORDING_RETRY_MS = 1_000;
const RECORDING_RETRY_MAX_MS = 10_000;

/** Only replaceable fields. Metadata that merges by namespace comes from raw records. */
const UPGRADE_FIELDS = ["origin", "agent", "run", "native", "workspace", "host", "title", "title_source", "config", "state", "queue_paused"] as const;
type UpgradeFacts = Pick<SessionPatch, (typeof UPGRADE_FIELDS)[number]> & { inputs?: Map<string, PendingInput>; incomplete?: boolean };

interface FileState extends TranscriptFile {
  cursor: FileCursor;
  buffer: Uint8Array;
  /** Bytes after the cursor that were thrown away: the start of a record too long to read whole. */
  skipped: number;
  reading: boolean;
  requestedAt: number;
  /** A read is due regardless of whether the next stat reports growth. */
  readPending: boolean;
  lastPollMs: number;
  statting: boolean;
  /** Changes during a read or stat require one fresh check before reading on. */
  statPending: boolean;
  /** Reading the first record again to compare fingerprints. */
  checking?: { size: number; fileId?: string } | undefined;
}

/** Another session's record file, read once from the start for a session that builds on it (a fork's history). */
interface BaseRead {
  readonly path: string;
  readonly native: string;
  offset: number;
  buffer: Uint8Array;
  requestedAt: number;
  done: boolean;
}

interface Run {
  readonly kind: InputKind | "handshake";
  readonly strategy: InputStrategy;
  /** The pending input this run types, if any. */
  readonly input?: string;
  /** The interaction this run answers, if any. */
  readonly interaction?: string;
  /** Data stamped into the `input` raw records of this run. */
  readonly record: { readonly kind: string; readonly turn?: string; readonly input_id?: string; readonly interaction?: string; readonly text?: string; readonly ext?: Ext };
  /** Called once with the final step. */
  readonly finish: (step: Step, run: Run) => void;
  actions: Action[];
  wait?: { condition: Condition; deadlineMs: number; fromAction: boolean } | undefined;
  delayUntilMs?: number | undefined;
  rpc?: RpcOutcome | undefined;
  awaitingRpc?: string | undefined;
  timedOut: boolean;
  heldSinceMs?: number | undefined;
  wrote: boolean;
  /** A draft opens its ledger candidate only when the strategy submits it. */
  writePhase?: "draft" | "written" | "verified";
  cancelled: boolean;
  events: Event[];
  screenChanged: boolean;
  /** Starts only once the agent is free (a run ahead of the queue that waits for a new agent to come up). */
  gate?: "agent_free" | undefined;
}

interface Held {
  readonly hook: HeldHook;
  /** The raw record the hook was stored as (decoders name it in the interaction's source). */
  readonly rawSeq: number;
  untilMs: number;
  state: "open" | "answering" | "answered" | "closed";
}

interface Link {
  open: boolean;
  buffer: Uint8Array;
  nextId: number;
  readonly pending: Map<string, { deadlineMs: number }>;
}

type Deferred =
  | { readonly type: "input"; readonly input: BridgeInput }
  | { readonly type: "hook"; readonly identity: HookIdentity; readonly body: Uint8Array; readonly nowMs: number }
  | { readonly type: "request"; readonly conn: string; readonly id: RequestId; readonly command: Command; readonly nowMs: number };

/** A client request on its way to its handler. */
interface Call {
  readonly client: Client;
  readonly conn: string;
  readonly id: RequestId;
  readonly method: CommandMethod;
}

type Handler<M extends CommandMethod> = (call: Call, params: CommandParams<M>) => void;
/** The client front answers `initialize` and `ping` itself. */
type Handlers = { readonly [M in Exclude<CommandMethod, "initialize" | "ping">]: Handler<M> };

interface IdempotencyEntry {
  readonly fingerprint: string;
  readonly expiresMs: number;
  outcome?: { ok: true; value: JsonValue } | { ok: false; error: RpcError };
  readonly waiters: { conn: string; id: RequestId }[];
}

interface NewSessionOptions {
  mode: "new" | "fork";
  origin: Session["origin"];
  initialTitle?: { title: string; title_source: "auto" | "user" };
  native_session?: string;
  workspace?: Session["workspace"];
  config?: Record<string, string>;
  first_input?: FirstInput;
  ext?: Ext;
  external_auth?: boolean;
  version?: string;
  rewind?: { removed: RewindTurn[]; kept: number };
  history?: { records: ForkHistory; fail: (reason: string) => void };
}

type LaunchDone = (outcome: NonNullable<IdempotencyEntry["outcome"]>, retry?: "retry") => void;
type LaunchOutput = Extract<BridgeOutput, { type: "launch" }>;

interface PendingLaunch {
  onSuccess?: () => void;
  reply: () => JsonValue;
  onFail: (reason: string) => void;
  readonly output: TerminalOutput;
  screen?: { snapshot: ScreenSnapshot; atMs: number; termSeq: number };
  probe?: Uint8Array;
}

const permissionMode = (config?: readonly ConfigOption[]) => config?.find((option) => option.id === "mode");

/** Continue with the session's permissions unless the caller chose a different mode. */
function continuationConfig(session: Session, overrides?: Record<string, string>): Pick<NewSessionOptions, "config"> {
  const mode = permissionMode(session.config)?.value;
  if (mode !== undefined) return { config: { mode, ...overrides } };
  return overrides ? { config: overrides } : {};
}

/** A projection write: a row of a turn, an item or an interaction. */
type ProjectionRow = Extract<BridgeOutput, { type: "store_turn" | "store_item" | "store_interaction" }>;

/** A projection row that could not be stored is written again after this long at first, then twice as long each time it fails again, up to a minute. */
const UNSTORED_RETRY_MS = 1_000;
const UNSTORED_RETRY_MAX_MS = 60_000;

const rowKey = (row: ProjectionRow): string => `${row.type}\0${row.epoch}\0${row.type === "store_turn" ? row.turn.id : row.type === "store_item" ? row.item.id : row.interaction.id}`;

/** What an input types: how (its kind), the parts and their text, and the command or action it runs. */
interface InputPlan {
  kind: "prompt" | "steer" | "command" | "action";
  parts: InputPart[];
  text: string;
  command?: { name: string; args?: string };
  action?: { id: string; params?: Record<string, string> };
  turn?: string;
  staging?: boolean;
  emptyAfterWrite?: boolean;
  queue?: boolean;
}

type DeliveryStage = "written" | "verified" | "taken";

interface S {
  readonly id: string;
  readonly agent: AgentDefinition;
  readonly form: FormName;
  readonly facet: TerminalFacet | StructuredFacet;
  spec: SessionSpec;
  facts: SessionFacts;
  profile: Profile;
  phase: Phase;
  head?: SessionHead | undefined;
  announced: boolean;
  readonly deferred: Deferred[];
  readonly openedAtMs: number;
  tl: Timeline;
  /** The session's decoder, run as everywhere (`DecoderRunner`: timers up to each record's time). */
  run: DecoderRunner;
  readonly decoderName: string;
  screenParser?: ScreenParser | undefined;
  screen?: ScreenSnapshot;
  screenState?: ScreenState;
  startupDeadline?: number | undefined;
  osc?: OscScanner;
  oscStatus?: StatusReport;
  /** An early working report is the only activity evidence for this process. */
  launchBusy?: true;
  rawSeq: number;
  termSeq: number;
  readonly files: Map<string, FileState>;
  cursors: Record<string, FileCursor>;
  link?: Link;
  readonly runs: Run[];
  advancing: boolean;
  readonly held: Map<string, Held>;
  status: SessionStatus;
  /** Status changes not sent yet (cleared fields as null). */
  statusDelta: Partial<SessionStatus>;
  statusSentMs: number;
  statusPending: boolean;
  typing?: { where: "local" | "remote"; conn?: string; untilMs: number } | undefined;
  /** Only a strategy that defers or loses a draft can hold the queue for a new frame. */
  promptFrame?: "edited" | "waiting";
  evidenceMs: number;
  summarySentMs: number;
  readonly idem: Map<string, IdempotencyEntry>;
  readonly deliveryDeadlines: Map<string, { stage: DeliveryStage; atMs: number }>;
  /** Native rows whose only evidence of promotion was disappearing from the queue. */
  readonly inferredSteers: Set<string>;
  /** Inferred promotions the bridge stopped waiting for. Their rows can still come back. */
  readonly lapsedSteers: Set<string>;
  /** Queued input ids, in order. */
  queue: string[];
  /** Native rows already attributed on the previous screen, including rows awaiting redraw after delivery. */
  localQueueInput?: boolean;
  visibleQueue?: { id: string; text: string }[];
  /** Queued rows below the part of the queue the terminal has room for. */
  hiddenQueue?: Set<string>;
  visibleSteering?: { id: string; text: string }[];
  editingQueue?: boolean;
  /** What each input types, by id (kept while it is not over). */
  readonly inputPlans: Map<string, InputPlan>;
  /** Queued commands and actions as their `queued` raw records name them, by input id: what a restart needs to send them later. */
  readonly terminalRows: Set<string>;
  readonly queuedPlans: Map<string, Pick<InputPlan, "kind" | "command" | "action">>;
  /** Interactions handed back to the terminal (by id → occurrence). */
  readonly released: Map<string, string>;
  /** Rewind and fork preview tokens. */
  readonly previews: Map<string, { kind: "rewind" | "fork"; epoch: number; seq: number; to?: string; at?: string; files?: readonly string[]; returns?: string; removed?: RewindTurn[] }>;
  /** Staged attachments: ref → the path the agent can read, or null when it could not be staged. */
  readonly staged: Map<string, string | null>;
  /** Attachments asked for with `stage_attachment`, not answered yet. */
  readonly staging: Set<string>;
  /** Sizes of staged attachments (for `max_bytes`), by ref; null when the product could not tell (not checked then). */
  readonly stagedSizes: Map<string, number | null>;
  /** The streamed item (`item\0rev`) and how many chunks it has so far. */
  streamKey?: string;
  streamChunk?: number;
  /** Why the last epoch started (for reset reasons). */
  epochReason?: ResetReason;
  /** A pending launch (create, resume, fork, restart). */
  launching?: PendingLaunch | undefined;
  /** A restart to apply a setting, waiting for the turn to end. */
  restart?: { config: Record<string, string>; conn: string; id: RequestId; phase: "waiting" | "exiting" | "launching"; deadlineMs?: number } | undefined;
  /** Closing with `terminate`: when to tell the product to stop the process. */
  stopAtMs?: number | undefined;
  /** Completes a pending `session/resume`, `session/adopt` or restart once the launch answers. */
  launchDone?: ((outcome: { ok: true; value: JsonValue } | { ok: false; error: RpcError }) => void) | undefined;
  /** Completes a `session/set_config` that restarts the agent. */
  restartDone?: ((outcome: { ok: true; value: JsonValue } | { ok: false; error: RpcError }) => void) | undefined;
  /** Decoder output that arrived while the timeline was being rebuilt. */
  rebuilding?:
    | {
        pending: DecodeOutput[];
        reason: ResetReason;
        turns: Turn[];
        items: Item[];
        interactions: Interaction[];
        removeFrom?: number;
        redecode: boolean;
        retryAtMs?: number | undefined;
        delayMs?: number;
        retryNow?: boolean | undefined;
      }
    | undefined;
  /** The decoder is being fed stored raw records again (re-decoding into a new epoch). */
  redecoding: boolean;
  /** Roles of the record files read before a restart (from their raw records' labels), by path. */
  readonly fileRoles: Map<string, string>;
  /**
   * Where the last record stored from each followed file starts, by path:
   * a cursor that was not stored (its write failed) has the file read again
   * from an older offset after a restart, and records stored already are
   * not stored twice.
   */
  readonly storedStarts: Map<string, number>;
  /**
   * Projection rows whose write failed, by row (`<output>\0<epoch>\0<id>`):
   * written again, at their latest version, with the session's next writes or
   * on `tick` once `unstoredRetryMs` passed (backing off while they fail).
   */
  readonly unstored: Map<string, ProjectionRow>;
  unstoredRetryMs: number;
  unstoredDelayMs: number;
  /** Other sessions' record files read once for this one (`DecodeOutput.bases`), by path; and the native ids asked for. */
  readonly bases: Map<string, BaseRead>;
  readonly baseNatives: Set<string>;
  /** Directories the transcript source watches (`TranscriptSource.watch`): whether a listing is in flight (or wanted again), and the names seen. */
  readonly watchDirs: Map<string, { listing: boolean; again: boolean; first: boolean; seen?: Set<string> }>;
  /** The first round of watch listings was asked for. */
  watchStarted: boolean;
  watchPolledMs: number;
  /** The working directory the agent reported (hooks), for command directories. */
  cwd?: string;
  /** Slash commands by where they come from (`session.commands@1`): the adapter's built-in table, command files by path, the decoder's. */
  readonly commandSets: { builtin: SlashCommand[]; files: Map<string, SlashCommand>; decoded: SlashCommand[] };
  /** Loading a stored session decodes its raw records again: apply what a restart changes once that is done (3.7). */
  recoverAfterRedecode?: boolean;
  /** The highest seq of this epoch known not to be in the store (a failed append, or a hole found while loading): replays from before it give a snapshot. */
  lostSeq?: number | undefined;
  /** The session object as opened, with the creation time from the head. Hydrating again starts from it. */
  opened: Session;
  /** The first raw record the stored events do not cover (the `abp:undecoded` cursor; 0: none): decoded after the history is read back. */
  undecoded: number;
  /** From this record on, hooks arrived while recording and still need to bind their native ids. */
  catchUpFrom?: number | undefined;
  /** The store cannot be read for now: the session records without decoding. */
  recording?: Recording | undefined;
  /** `store_connected` arrived while loading/hydrating before entering recording: retry at once if the in-flight read fails as unavailable. */
  storeWake?: boolean | undefined;
}

interface Sub {
  filter?: SubscribeFilter;
  /** How it catches up: while it waits for a store read, live events wait. */
  readonly catchUp: CatchUp<SnapshotPending>;
  /** The session was reset; nothing more until the client subscribes again. */
  reset: boolean;
}

interface Client extends FrontClient {
  readonly subs: Map<string, Sub>;
  watching: boolean;
  protocolVersion?: string;
}

/** A store read or other request in flight, by request id. */
type Pending =
  | { readonly kind: "hydrate_raw"; readonly session: string; readonly from: number; readonly to: number }
  | { readonly kind: "upgrade_events"; readonly session: string; readonly epoch: number; readonly from: number; readonly to: number; readonly saved: UpgradeFacts }
  | { readonly kind: "upgrade_summary"; readonly session: string; readonly saved: UpgradeFacts }
  | { readonly kind: "hydrate_events"; readonly session: string; readonly epoch: number; readonly from: number; readonly to: number }
  | { readonly kind: "redecode_raw"; readonly session: string; readonly from: number; readonly to: number }
  | { readonly kind: "fork_attachment"; readonly session: string; readonly receive: (records: readonly RawRecord[]) => void; readonly fail: (reason: string) => void }
  | { readonly kind: "fork_history"; readonly session: string; readonly page: (page: TurnPage) => void; readonly fail: (reason: string) => void }
  | { readonly kind: "fork_seed"; readonly session: string; readonly cursor: Cursor; readonly launch: () => void; readonly fail: (reason: string) => void }
  | { readonly kind: "rebuild"; readonly session: string; readonly epoch: number }
  | {
      readonly kind: "snapshot";
      readonly session: string;
      readonly conn: string;
      readonly id: RequestId;
      readonly cursor: Cursor;
      readonly sessionObject: Session;
      readonly open: Interaction[];
      readonly inputs: PendingInput[];
      readonly status?: SessionStatus;
      readonly tail: number;
      readonly fold: boolean;
      readonly reset?: ResetReason;
      readonly terminal: boolean;
    }
  | { readonly kind: "replay"; readonly session: string; readonly conn: string; readonly id: RequestId; readonly after: number; readonly to: number; readonly terminal: boolean }
  | { readonly kind: "history"; readonly session: string; readonly conn: string; readonly id: RequestId; readonly fold: boolean; readonly filter?: SubscribeFilter; readonly itemBefore?: number }
  | { readonly kind: "turn"; readonly session: string; readonly conn: string; readonly id: RequestId; readonly turn: string }
  | {
      readonly kind: "content_item";
      readonly session: string;
      readonly conn: string;
      readonly id: RequestId;
      readonly item: string;
      readonly field: string;
      readonly offset: number;
      readonly length: number;
    }
  | {
      readonly kind: "content_raw";
      readonly session: string;
      readonly conn: string;
      readonly id: RequestId;
      readonly item: Item;
      readonly field: string;
      readonly offset: number;
      readonly length: number;
    }
  | { readonly kind: "list"; readonly conn: string; readonly id: RequestId; readonly limit: number }
  | { readonly kind: "import_dir"; readonly job: ImportJob; readonly agent: AgentDefinition; readonly dir: string; readonly depth: number }
  | { readonly kind: "watch_dir"; readonly session: string; readonly dir: string }
  | { readonly kind: "command_dir"; readonly session: string; readonly dir: string }
  | { readonly kind: "extension"; readonly conn: string; readonly id: RequestId }
  | { readonly kind: "plan"; readonly conn?: string; readonly id?: RequestId };

/** A snapshot being read for a subscriber, with the state it stands at. */
type SnapshotPending = Extract<Pending, { kind: "snapshot" }>;

interface ImportJob {
  readonly conn: string;
  readonly id: RequestId;
  readonly since?: number;
  readonly limit: number;
  imported: number;
  skipped: number;
  /** Directory listings and file reads still outstanding. */
  outstanding: number;
  /** Directories listed (or being listed): each once. */
  readonly listed: Set<string>;
  /** Session files found and not read yet, in order: read only while the limit is not reached. */
  readonly queue: { path: string; agent: AgentDefinition }[];
  /** Files waiting for their head and tail. */
  readonly files: Map<string, { agent: AgentDefinition; size?: number; head?: Uint8Array; tail?: Uint8Array }>;
}

function withoutTrailingSeparators(dir: string): string {
  return dir.length > 1 ? dir.replace(/[\\/]+$/, "") : dir;
}

/**
 * The bridge as a pure state machine. Every method takes one input and
 * returns the outputs the product must carry out, in order. It performs no
 * I/O, never reads a clock (times come in as `now_ms`), never generates
 * random values (session ids come from the injected generator), and
 * reports bad input as `error` notices instead of throwing.
 *
 * It keeps the session table and each session's timeline; numbers raw
 * records and events (`{epoch, seq}`); runs adapters' decoders and step
 * machines; holds pending inputs and the input queue; settles interactions
 * first come, first served; answers clients over JSON-RPC; carries the
 * terminal plane through the {@link TerminalMux}; reads session record
 * files; and keeps the summary table and the timeline projection current.
 */
export class BridgeEngine {
  readonly #config: BridgeConfig;
  readonly #adapterFacts: Readonly<Record<string, string>> | undefined;
  readonly #adapters: ReadonlyMap<string, AgentDefinition>;
  readonly #ids: Ids | undefined;
  readonly #sessions = new Map<string, S>();
  readonly #clients = new Map<string, Client>();
  readonly #byNative = new Map<string, string>();
  readonly #byPath = new Map<string, string>();
  readonly #pending = new Map<string, Pending>();
  readonly #bridgeIdem = new Map<string, IdempotencyEntry>();
  readonly #imports = new Map<string, ImportJob>();
  /** Sessions whose summary changed since it was last written. */
  readonly #dirtySummaries = new Set<S>();
  /** Command files being read (`CommandSource.dirs`), by path → session. */
  readonly #commandReads = new Map<string, string>();
  /** Staged attachments whose size was asked for, by path. */
  readonly #attachmentStats = new Map<string, { session: string; ref: string }>();
  readonly #versions: readonly string[];
  readonly #maxPayload: number;
  /** Mutable dynamic bridge capability sources (`lifecycle` and `import`). */
  #lifecycle: BridgeConfig["lifecycle"];
  #importCfg: BridgeConfig["import"];
  /** Cached bridge capabilities, invalidated on `update_capabilities`. */
  #bridgeCaps: Capabilities | undefined;
  readonly #mux: TerminalMux;
  readonly #front: ClientFront<Client>;
  #nextRequest = 1;
  #nowMs = 0;
  #eventMs = 0;
  #listEpoch = 0;
  #listSeq = 0;
  #out: BridgeOutput[] = [];
  /** Terminal input of the client bytes being handled, carried out once all their frames are. */
  readonly #terminalInput: MuxOutput[] = [];

  constructor(options: BridgeOptions) {
    const { adapters, ids, terminalPicture, drawTerminal, adapterFacts, ...config } = options;
    this.#adapterFacts = adapterFacts;
    this.#config = config;
    this.#adapters = new Map(adapters.map((a) => [a.id, a]));
    this.#ids = ids;
    this.#versions = config.protocol_versions ?? [PROTOCOL_VERSION];
    this.#maxPayload = config.max_frame_payload ?? DEFAULT_MAX_PAYLOAD;
    this.#lifecycle = config.lifecycle;
    this.#importCfg = config.import;
    this.#mux = new TerminalMux({
      maxFramePayload: this.#maxPayload,
      ...(config.terminal_high_water === undefined ? {} : { highWater: config.terminal_high_water }),
      ...(config.terminal_replay_bytes === undefined ? {} : { replayBytes: config.terminal_replay_bytes }),
      ...(config.local_input_hold_ms === undefined ? {} : { localHoldMs: config.local_input_hold_ms }),
      ...(config.resize_policy === undefined ? {} : { resizePolicy: config.resize_policy }),
      ...(terminalPicture === undefined ? {} : { pictureMode: terminalPicture }),
      ...(drawTerminal === undefined ? {} : { draw: drawTerminal }),
    });
    this.#front = new ClientFront<Client>(
      {
        send: (client, message) => this.#send(client.conn, message),
        close: (client, reason) => this.#closeClient(client, reason),
        request: (client, id, command) => this.#clientRequest(client, id, command),
        extension: (client, id, method, params) => this.#extension(client, id, method, params),
        terminalInput: (client, channel, payload) => this.#terminalInput.push(...this.#mux.input(client.conn, channel, payload, this.#nowMs, this.#remoteInputPermitted)),
        received: () => {
          if (this.#terminalInput.length > 0) this.#muxOut(this.#terminalInput.splice(0));
        },
        initialized: (client, version) => {
          client.protocolVersion = version;
          return {
            server: this.#config.server,
            ...(this.#config.host ? { host: this.#config.host } : {}),
            capabilities: this.#bridgeCapabilities(),
            limits: {
              max_frame_payload: this.#maxPayload,
              max_input_bytes: this.#cfg("max_input_bytes", 256 * 1024),
              ping_interval_ms: this.#cfg("ping_interval_ms", 25_000),
              ping_timeout_ms: this.#cfg("ping_timeout_ms", 60_000),
              max_ext_bytes: this.#cfg("max_ext_bytes", 16 * 1024),
            },
          };
        },
      },
      { versions: this.#versions, pingIntervalMs: this.#cfg("ping_interval_ms", 25_000), pingTimeoutMs: this.#cfg("ping_timeout_ms", 60_000) },
    );
  }

  // ------------------------------------------------------------------ queries

  /** The session object as the bridge sees it now. */
  session(id: string): Session | undefined {
    return this.#sessions.get(id)?.tl.session;
  }

  /** The resolved profile of a session. */
  profile(id: string): Profile | undefined {
    return this.#sessions.get(id)?.profile;
  }

  /** Ids of the sessions being bridged. */
  sessions(): string[] {
    return [...this.#sessions.keys()];
  }

  /** Pending inputs of a session (not over). */
  inputs(id: string): PendingInput[] {
    return this.#sessions.get(id)?.tl.openInputs() ?? [];
  }

  /** Interactions of a session that still wait for an answer. */
  openInteractions(id: string): Interaction[] {
    return this.#sessions.get(id)?.tl.openInteractions() ?? [];
  }

  /** The session's latest transient status. */
  status(id: string): SessionStatus | undefined {
    return this.#sessions.get(id)?.status;
  }

  /** The latest screen applied to the session, including live frames received during registration. */
  lastScreen(id: string): ScreenSnapshot | undefined {
    return this.#sessions.get(id)?.screen;
  }

  /** How the product's terminal emulator should treat the agent's terminal queries (8.5). */
  terminalQuirks(id: string): TerminalQuirks | undefined {
    const s = this.#sessions.get(id);
    return s ? this.#terminal(s)?.terminal : undefined;
  }

  // ------------------------------------------------------------------ inputs

  /** Handles any input; the named methods below are shorthands. */
  handle(input: BridgeInput): BridgeOutput[] {
    this.#out = [];
    if ("now_ms" in input) {
      this.#nowMs = Math.max(this.#nowMs, input.now_ms);
      if (this.#listEpoch === 0) this.#listEpoch = Math.max(1, Math.floor(input.now_ms));
    }
    this.#eventMs = "now_ms" in input ? input.now_ms : this.#nowMs;
    try {
      this.#dispatch(input);
    } catch (error) {
      this.#error("internal", error instanceof Error ? `${error.message}` : String(error));
    }
    const out = this.#out;
    this.#out = [];
    return out;
  }

  openSession(spec: SessionSpec, nowMs: number): BridgeOutput[] {
    return this.handle({ type: "open_session", spec, now_ms: nowMs });
  }
  sessionLoaded(session: string, head: SessionHead): BridgeOutput[] {
    return this.handle({ type: "session_loaded", session, head });
  }
  terminalOutput(session: string, bytes: Uint8Array, nowMs: number): BridgeOutput[] {
    return this.handle({ type: "terminal_output", session, bytes, now_ms: nowMs });
  }
  screen(session: string, snapshot: ScreenSnapshot, nowMs: number): BridgeOutput[] {
    return this.handle({ type: "screen", session, snapshot, now_ms: nowMs });
  }
  hookHttp(hookId: string, request: HookRequest, nowMs: number): BridgeOutput[] {
    return this.handle({ type: "hook_http", hook_id: hookId, request, now_ms: nowMs });
  }
  clientConnected(conn: string, nowMs: number): BridgeOutput[] {
    return this.handle({ type: "client_connected", conn, now_ms: nowMs });
  }
  clientBytes(conn: string, bytes: Uint8Array, nowMs: number): BridgeOutput[] {
    return this.handle({ type: "client_bytes", conn, bytes, now_ms: nowMs });
  }
  clientClosed(conn: string, nowMs: number): BridgeOutput[] {
    return this.handle({ type: "client_closed", conn, now_ms: nowMs });
  }
  localInput(session: string, nowMs: number): BridgeOutput[] {
    return this.handle({ type: "local_input", session, now_ms: nowMs });
  }
  storeConnected(nowMs: number): BridgeOutput[] {
    return this.handle({ type: "store_connected", now_ms: nowMs });
  }
  updateCapabilities(update: { readonly lifecycle?: BridgeConfig["lifecycle"]; readonly import?: BridgeConfig["import"] }, nowMs: number): BridgeOutput[] {
    return this.handle({ type: "update_capabilities", ...update, now_ms: nowMs });
  }
  tick(nowMs: number): BridgeOutput[] {
    return this.handle({ type: "tick", now_ms: nowMs });
  }

  #dispatch(input: BridgeInput): void {
    switch (input.type) {
      case "open_session":
        return void this.#open(input.spec, input.now_ms, {});
      case "session_loaded":
        return this.#sessionLoaded(input.session, input.head);
      case "session_load_failed":
        return this.#sessionLoadFailed(input.session, input.reason);
      case "raw_read":
        return this.#rawRead(input.session, input.request, input.records);
      case "events_read":
        return this.#eventsRead(input.session, input.request, input.events);
      case "turns_read":
        return this.#turnsRead(input.session, input.request, input.page);
      case "history_read_failed":
        return this.#readFailed(input.session, input.request, input.reason, input.unavailable === true);
      case "summaries_listed":
        return this.#summariesListed(input.request, input.page);
      case "summaries_list_failed":
        return this.#summariesFailed(input.request, input.reason, input.unavailable === true);
      case "hook_http":
        return this.#hookHttp(input.hook_id, input.request);
      case "session_hook": {
        const session = this.#sessions.get(input.session);
        if (!session) return this.#rejectHook(input.hook_id, 404, "hook for an unknown session");
        return this.#receiveHook(input.hook_id, session.agent.id, session, input.body);
      }
      case "file_changed":
        return this.#fileChanged(input.path);
      case "file_read":
        return this.#fileRead(input.path, input.offset, input.bytes);
      case "file_read_failed":
        return this.#fileReadFailed(input.path, input.offset, input.reason);
      case "file_stat":
        return this.#fileStat(input.path, input.size, input.file_id);
      case "file_stat_failed":
        return this.#fileStat(input.path);
      case "dir_listed":
        return this.#dirListed(input.request, input.path, input.entries);
      case "dir_list_failed":
        return this.#dirListFailed(input.request, input.reason);
      case "plan_applied":
        return this.#planApplied(input.request, input.ok, input.reason);
      case "extension_result":
        return this.#extensionResult(input.request, input.result, input.error);
      case "client_connected":
        return this.#clientConnected(input.conn);
      case "client_bytes":
        return this.#clientBytes(input.conn, input.bytes);
      case "client_closed":
        return this.#clientClosed(input.conn);
      case "client_drained":
        return this.#muxOut(this.#mux.drained(input.conn));
      case "store_connected":
        return this.#storeConnected();
      case "update_capabilities":
        return this.#updateCapabilities(input.lifecycle, input.import);
      case "tick":
        return this.#tick();
      default:
        break;
    }
    const s = this.#sessions.get(input.session);
    if (!s) return this.#error("unknown_session", `no session ${input.session}`, input.session);
    if (input.type === "forget_session") return this.#forgetSession(s);
    if (input.type === "store_failed") return this.#storeFailed(s, input.output, input.epoch, input.seq, input.reason, input.rows ?? []);
    if (input.type === "launch_result") return this.#launchResult(s, input.ok, input.run, input.terminal, input.reason);
    if (s.phase === "recording") return this.#recordInput(s, input);
    if (s.phase !== "ready") return this.#defer(s, { type: "input", input });
    this.#sessionInput(s, input);
  }

  #sessionInput(s: S, input: BridgeInput): void {
    switch (input.type) {
      case "close_session":
        return this.#processEnded(s, input.reason, input.exit);
      case "take_over_terminal":
        return this.#takeOverTerminal(s, input);
      case "session_facts":
        return this.#sessionFacts(s, input);
      case "terminal_output":
        return this.#terminalOutput(s, input.bytes);
      case "terminal_resized":
        this.#storeTerm(s, { kind: "resize", cols: input.cols, rows: input.rows });
        return this.#muxOut(this.#mux.ptyResized(s.id, input.cols, input.rows));
      case "terminal_view_resized":
        return this.#muxOut(this.#mux.viewResized(s.id, input.cols, input.rows));
      case "screen":
        return this.#screen(s, input.snapshot);
      case "local_input":
        return this.#localInput(s);
      case "agent_bytes":
        return this.#agentBytes(s, input.bytes);
      case "agent_closed":
        return this.#agentClosed(s);
      case "attachment_staged":
        s.staged.set(input.ref, input.path ?? null);
        s.staging.delete(input.ref);
        for (const [id, plan] of [...s.inputPlans]) if (plan.staging) this.#stageThenType(s, id);
        return this.#poke(s);
      default:
        return;
    }
  }

  // ------------------------------------------------------------------ config

  #cfg<K extends keyof BridgeConfig>(key: K, fallback: NonNullable<BridgeConfig[K]>): NonNullable<BridgeConfig[K]> {
    return (this.#config[key] ?? fallback) as NonNullable<BridgeConfig[K]>;
  }

  #pathContext(s: S | undefined): { home: string; env: { agent_version?: string; facts?: Record<string, string> } } {
    return {
      home: this.#config.home,
      env: s
        ? { ...(s.facts.agent_version === undefined ? {} : { agent_version: s.facts.agent_version }), ...(s.facts.facts ? { facts: { ...s.facts.facts } } : {}) }
        : this.#adapterFacts
          ? { facts: { ...this.#adapterFacts } }
          : {},
    };
  }

  #at(): string {
    return timestampFromMillis(this.#eventMs);
  }

  // ------------------------------------------------------------------ sessions

  #resolveProfile(agent: AgentDefinition, facts: SessionFacts): Profile {
    return resolveProfile(agent, facts, { allowUntestedWrites: this.#config.allow_untested_writes === true });
  }

  #profileFields(agent: AgentDefinition, profile: Profile): Pick<Session, "agent" | "capabilities" | "withheld"> {
    return {
      agent: { id: agent.id, name: agent.name, ...(profile.agent_version === undefined ? {} : { version: profile.agent_version }), support: profile.status },
      capabilities: profile.capabilities,
      ...(profile.withheld.length > 0 ? { withheld: profile.withheld.map(({ missing: _m, ...w }) => w) } : {}),
    };
  }

  /**
   * Starts bridging a session. Returns it, or `undefined` when it was
   * refused (bad spec, unknown agent, an untested version under
   * `strict_tested_only`).
   */
  #open(
    rawSpec: SessionSpec,
    nowMs: number,
    extra: { origin?: Session["origin"]; presence?: SessionState["presence"]; resumable?: boolean; created?: Pick<NewSessionOptions, "initialTitle" | "ext"> },
  ): S | undefined {
    const parsed = SessionSpecSchema.safeParse(rawSpec);
    if (!parsed.success) {
      this.#error("invalid_input", `bad session spec: ${parsed.error.message}`);
      return undefined;
    }
    const spec = parsed.data;
    if (this.#sessions.has(spec.id)) {
      this.#error("duplicate_session", `session ${spec.id} is already open`, spec.id);
      return undefined;
    }
    const agent = this.#adapters.get(spec.agent);
    if (!agent) {
      this.#error("unknown_agent", `no adapter for agent ${spec.agent}`, spec.id);
      return undefined;
    }
    const form = formOfSource(spec.source);
    const facet = form ? agent.forms[form] : undefined;
    if (!form || !facet) {
      this.#error("unsupported_source", `${agent.name} has no ${spec.source} form`, spec.id);
      return undefined;
    }
    const facts: SessionFacts = {
      form,
      ...(spec.agent_version === undefined ? {} : { agent_version: spec.agent_version }),
      ...(this.#adapterFacts || spec.facts ? { facts: { ...this.#adapterFacts, ...spec.facts } } : {}),
      terminal_readable: spec.terminal !== undefined,
      terminal_writable: (spec.terminal?.writable ?? false) && spec.external !== true,
      screen: spec.terminal?.screen ?? false,
      osc: false,
      transcript: false,
      agent_link: spec.agent_link ?? false,
      installed_hooks: spec.installed_hooks ?? this.#defaultHooks(agent),
      hold_hooks: (this.#config.permission_hold ?? "on") === "on",
      ...(spec.external ? { external: true } : {}),
    };
    const profile = this.#resolveProfile(agent, facts);
    if (this.#config.strict_tested_only && profile.status !== "supported") {
      this.#diagnostic({
        code: "session_refused",
        severity: "error",
        session: spec.id,
        message: `${agent.name} ${spec.agent_version ?? "(version unknown)"} is not a tested version and strict_tested_only is on`,
        data: { status: profile.status },
      });
      this.#error("session_refused", `session ${spec.id} refused: untested agent version`, spec.id);
      return undefined;
    }
    const at = timestampFromMillis(nowMs);
    const presence: SessionState["presence"] = extra.presence ?? (spec.terminal || spec.agent_link ? "live" : spec.reattach ? "live" : "detached");
    const initialTitle = extra.created?.initialTitle ?? (spec.title === undefined ? {} : { title: spec.title, title_source: "auto" as const });
    const ext = extra.created?.ext;
    const session: Session = {
      id: spec.id,
      ...(this.#config.host ? { host: this.#config.host } : {}),
      ...this.#profileFields(agent, profile),
      source: spec.source,
      ...(spec.native_id === undefined ? {} : { native: { id: spec.native_id, confidence: "assigned" as const } }),
      ...(spec.workspace === undefined ? {} : { workspace: spec.workspace }),
      ...initialTitle,
      ...((extra.origin ?? spec.origin) ? { origin: (extra.origin ?? spec.origin)! } : spec.external ? { origin: { kind: "external" } } : {}),
      ...(spec.terminal || spec.agent_link
        ? { run: { id: spec.reattach?.run ?? spec.run ?? `${spec.id}.1`, started_at: at, writable: facts.terminal_writable === true || spec.agent_link === true } }
        : {}),
      state: this.#normalizeState({ presence, activity: "unknown", since: at, fresh: true }, undefined, at),
      ...(extra.resumable === undefined ? {} : { resumable: extra.resumable }),
      created_at: spec.created_at ?? at,
      updated_at: at,
      last_activity_at: spec.created_at ?? at,
      ...(ext ? { ext } : {}),
    };
    const name = decoderName(agent, form);
    const s: S = {
      id: spec.id,
      agent,
      form,
      facet,
      spec,
      facts,
      profile,
      phase: "loading",
      announced: false,
      deferred: [],
      openedAtMs: nowMs,
      tl: new Timeline(session, 0, 0, {
        maxItemText: this.#cfg("max_item_text", 64 * 1024),
        replayMax: this.#cfg("replay_max", 500),
        inputRetention: this.#cfg("input_retention", 1000),
      }),
      run: this.#runner(spec.id, this.#makeDecoder(agent, facet, profile, name)),
      decoderName: name,
      rawSeq: 0,
      termSeq: 0,
      files: new Map(),
      cursors: {},
      runs: [],
      advancing: false,
      held: new Map(),
      status: { session: spec.id },
      statusDelta: {},
      statusSentMs: 0,
      statusPending: false,
      evidenceMs: nowMs,
      summarySentMs: 0,
      idem: new Map(),
      deliveryDeadlines: new Map(),
      inferredSteers: new Set(),
      lapsedSteers: new Set(),
      queue: [],
      inputPlans: new Map(),
      terminalRows: new Set(),
      queuedPlans: new Map(),
      released: new Map(),
      previews: new Map(),
      staged: new Map(),
      staging: new Set(),
      stagedSizes: new Map(),
      fileRoles: new Map(),
      storedStarts: new Map(),
      unstored: new Map(),
      unstoredRetryMs: 0,
      unstoredDelayMs: UNSTORED_RETRY_MS,
      bases: new Map(),
      baseNatives: new Set(),
      watchDirs: new Map(),
      watchStarted: false,
      watchPolledMs: nowMs,
      commandSets: { builtin: [], files: new Map(), decoded: [] },
      redecoding: false,
      opened: session,
      undecoded: 0,
    };
    for (const d of profile.diagnostics) this.#diagnostic({ ...d, session: s.id });
    if (form === "terminal") {
      const terminal = facet as TerminalFacet;
      try {
        s.screenParser = terminal.sources.screen?.parser({ profile });
      } catch (error) {
        this.#adapterFailed(s, error);
      }
      if (spec.terminal) this.#openTerminal(s, spec.terminal);
    } else if (spec.agent_link) {
      s.link = { open: true, buffer: new Uint8Array(), nextId: 1, pending: new Map() };
    }
    this.#sessions.set(s.id, s);
    this.#dirtySummaries.add(s);
    if (spec.native_id !== undefined) this.#byNative.set(`${agent.id}\0${spec.native_id}`, s.id);
    // A session the bridge creates has nothing stored: it is loaded empty at once, the store is not asked.
    if (extra.created) {
      this.#sessionLoaded(s.id, EMPTY_HEAD);
      const meta = { ...initialTitle, ...(ext && Object.keys(ext).length > 0 && { ext }), ...(extra.origin?.kind === "fork" && { origin: extra.origin }) };
      if (Object.keys(meta).length > 0) {
        this.#appendRaw(s, "input", { text: JSON.stringify({ kind: "meta", patch: meta }) }, { label: "meta", atMs: nowMs });
      }
    } else this.#out.push({ type: "load_session", session: s.id });
    return s;
  }

  #openTerminal(s: S, terminal: TerminalSpec): void {
    this.#mux.open(
      s.id,
      { writable: terminal.writable && s.spec.external !== true, cols: terminal.cols, rows: terminal.rows, ...(terminal.local_view ? { localView: true } : {}) },
      s.launching?.output,
    );
  }

  #makeDecoder(agent: AgentDefinition, facet: TerminalFacet | StructuredFacet, profile: Profile, name: string): Decoder {
    try {
      return facet.decoder({ profile, name });
    } catch (error) {
      this.#error("adapter_failed", `decoder of ${agent.id}: ${String(error)}`);
      return { version: "0", decode: () => ({ events: [] }) };
    }
  }

  #decoderId(s: S): string {
    return `${s.decoderName}@${s.run.decoder.version}`;
  }

  #defaultHooks(agent: AgentDefinition): string[] {
    const configured = this.#config.installed_hooks?.[agent.id];
    if (configured) return [...configured];
    return agent.forms.terminal?.sources.hooks?.required.map((h) => h.event) ?? [];
  }

  #sessionLoaded(id: string, head: SessionHead): void {
    const s = this.#sessions.get(id);
    if (!s) return this.#error("unknown_session", `no session ${id}`, id);
    if (s.phase !== "loading") {
      // An imported session is set up in memory (cold, with its marker record) before its empty head comes back.
      if (s.tl.session.origin?.kind === "imported") return;
      return this.#error("invalid_input", `session ${id} is already loaded`, id);
    }
    s.rawSeq = head.raw_seq;
    s.termSeq = this.#keepsTermLog() ? head.term_seq : 0;
    // Keys of ABP's own are bookkeeping, not files to follow.
    s.cursors = Object.fromEntries(Object.entries(head.cursors).filter(([path]) => !path.startsWith(RESERVED_CURSOR)));
    s.undecoded = head.cursors[UNDECODED_CURSOR]?.offset ?? 0;
    const created = head.cursors[CREATED_AT_CURSOR]?.ident;
    if (created && s.spec.created_at === undefined) {
      s.opened = { ...s.opened, created_at: created, last_activity_at: created };
      s.tl.session = s.opened;
    }
    if (head.epoch === 0) {
      // Nothing stored: the first epoch starts with the whole session object.
      this.#beginEpoch(s, 1, undefined);
      this.#emitFullSession(s);
      if (head.raw_seq > 0) {
        // Raw records without events (imported, or events lost): decode them into this epoch.
        s.head = head;
        return this.#redecode(s);
      }
      return this.#ready(s);
    }
    s.head = head;
    s.tl.epoch = head.epoch;
    const live = s.spec.terminal !== undefined || s.spec.agent_link === true || s.spec.reattach !== undefined || s.deferred.length > 0;
    if (live || (head.decoder !== undefined && head.decoder !== this.#decoderId(s))) return this.#hydrate(s);
    s.phase = "cold";
    this.#announce(s);
  }

  /** A fork's origin is in event one. A live run can start or change version later in the epoch. */
  #readUpgrade(s: S, head: SessionHead, saved: UpgradeFacts = {}, from = 1): void {
    // Held prompts have no terminal record. Only the event stream knows their current disposition.
    const last = head.event_seq;
    if (from <= last) {
      const to = Math.min(last, from + this.#historyPage() - 1);
      const request = this.#request({ kind: "upgrade_events", session: s.id, epoch: head.epoch, from, to, saved });
      this.#out.push({ type: "read_events", session: s.id, request, epoch: head.epoch, from, to });
      return;
    }
    this.#upgradeSummary(s, head, saved);
  }

  /** A store without the creation cursor still has the original timestamp in its summary. */
  #upgradeSummary(s: S, head: SessionHead, saved: UpgradeFacts, before?: string): void {
    if (!s.spec.reattach || s.spec.created_at !== undefined || head.cursors[CREATED_AT_CURSOR]?.ident) return this.#upgradeDecoder(s, head.epoch, saved);
    const request = this.#request({ kind: "upgrade_summary", session: s.id, saved });
    this.#out.push({ type: "list_summaries", request, query: { limit: this.#historyPage(), ...(before === undefined ? {} : { before }) } });
  }

  /** A surviving process keeps its version even if the installed version changed. */
  #restoreRun(s: S, { agent, run }: Pick<SessionPatch, "agent" | "run">): Session["run"] {
    if (!s.spec.reattach || run?.id !== s.spec.reattach.run || agent?.id !== s.agent.id) return;
    if (s.facts.agent_version === undefined && agent.version !== undefined) s.facts = { ...s.facts, agent_version: agent.version };
    return run;
  }

  #upgradeDecoder(s: S, epoch: number, saved: UpgradeFacts, created = s.opened.created_at): void {
    const { withheld: _withheld, ...opened } = s.opened;
    const session = { ...opened, created_at: created, last_activity_at: created };
    if (saved.origin) session.origin = saved.origin;
    // Whatever the reason, also one only an earlier version gave: messages held for a person are not sent by an upgrade.
    if (!saved.incomplete && saved.queue_paused) session.queue_paused = saved.queue_paused;
    const run = this.#restoreRun(s, saved);
    if (run) {
      if (session.run) session.run = { ...session.run, started_at: run.started_at };
      if (!session.host && saved.host) session.host = saved.host;
      if (!session.workspace && saved.workspace) session.workspace = saved.workspace;
      if (saved.native && (!session.native || saved.native.id === session.native.id)) {
        session.native = saved.native;
        this.#byNative.set(`${s.agent.id}\0${saved.native.id}`, s.id);
      }
      if (session.title === undefined && saved.title_source === "auto" && typeof saved.title === "string") {
        session.title = saved.title;
        session.title_source = saved.title_source;
      }
      const launch = saved.config?.filter((option) => option.value_source === "launch");
      if (launch?.length) session.config = launch;
      if (saved.state?.startup_blocked) session.state = { ...session.state, startup_blocked: true };
    }
    // The decoder and the very first event must both see the current terminal and write policy.
    s.profile = this.#resolveProfile(s.agent, s.facts);
    s.tl.session = { ...session, ...this.#profileFields(s.agent, s.profile) };
    if (s.recording) s.recording.emitting = true;
    if (s.undecoded > 0) s.catchUpFrom = s.undecoded;
    this.#beginEpoch(s, epoch + 1, "epoch_changed");
    this.#emitFullSession(s);
    if (!saved.incomplete) for (const input of saved.inputs?.values() ?? []) this.#emit(s, { type: "input_updated", input });
    s.recoverAfterRedecode = true;
    this.#redecode(s);
  }

  #sessionLoadFailed(id: string, reason: string): void {
    const s = this.#sessions.get(id);
    if (!s || (s.phase !== "loading" && s.phase !== "hydrating" && s.phase !== "recording")) return this.#error("invalid_input", `session ${id} is not loading`, id);
    this.#error("load_failed", `history of ${id} could not be loaded: ${reason}`, id);
    this.#forget(s);
    for (const d of s.deferred.splice(0)) if (d.type === "request") this.#runCommand(d.conn, d.id, d.command);
    this.#notify({ kind: "session_closed", session: id, reason: "load failed" });
  }

  /** Holds an input or request until the session is ready; starts loading a cold one. */
  #defer(s: S, deferred: Deferred): void {
    s.deferred.push(deferred);
    if (s.phase === "cold") this.#hydrate(s);
  }

  #announce(s: S): void {
    this.#markSummary(s);
    if (s.announced) return;
    s.announced = true;
    this.#notify({ kind: "session_opened", session: s.tl.session });
  }

  #request(pending: Pending): string {
    const request = `r${this.#nextRequest++}`;
    this.#pending.set(request, pending);
    return request;
  }

  #readChunk(): number {
    return this.#cfg("read_chunk", 65_536);
  }

  #historyPage(): number {
    return this.#cfg("history_page", 500);
  }

  /**
   * Reads the stored history: raw records prime the decoder, then the
   * current epoch's events rebuild the timeline. Raw records the stored
   * events do not cover (stored while the store could not be read) are
   * decoded after that, as new events.
   */
  #hydrate(s: S, from: { raw?: number; events?: number } = {}): void {
    // Imported and opened for the first time: the timeline is in memory, nothing to read back; following the record file decodes it now.
    if (!s.head) return this.#ready(s);
    if (s.phase !== "recording") s.phase = "hydrating";
    const head = s.head;
    if (head.decoder !== undefined && head.decoder !== this.#decoderId(s)) return this.#readUpgrade(s, head);
    const page = this.#historyPage();
    // The decoder is primed with what the stored events cover.
    const primed = s.undecoded > 0 ? Math.min(s.undecoded - 1, head.raw_seq) : head.raw_seq;
    const raw = from.raw ?? (from.events === undefined ? 1 : primed + 1);
    if (raw <= primed) {
      const to = Math.min(primed, raw + page - 1);
      const request = this.#request({ kind: "hydrate_raw", session: s.id, from: raw, to });
      this.#out.push({ type: "read_raw", session: s.id, request, from: raw, to });
      return;
    }
    const events = from.events ?? 1;
    if (events <= head.event_seq) {
      const to = Math.min(head.event_seq, events + page - 1);
      const request = this.#request({ kind: "hydrate_events", session: s.id, epoch: head.epoch, from: events, to });
      this.#out.push({ type: "read_events", session: s.id, request, epoch: head.epoch, from: events, to });
      return;
    }
    if (s.tl.seq !== head.event_seq) {
      this.#error("history_incomplete", `the store returned events up to ${s.tl.seq} of ${head.event_seq}`, s.id);
      s.tl.seq = head.event_seq;
    }
    s.head = undefined;
    // The timeline is whole: what the restart changes is numbered after it, at the time the session was opened.
    if (s.recording) s.recording.emitting = true;
    const eventMs = this.#eventMs;
    if (s.recording) this.#eventMs = s.openedAtMs;
    this.#recovered(s);
    this.#eventMs = eventMs;
    // Raw records stored without decoding: decoded now, in order.
    if (s.undecoded > 0) {
      s.catchUpFrom = s.undecoded;
      return this.#decodeStored(s, s.undecoded);
    }
    this.#ready(s);
  }

  /** After loading a stored session: what a restart changes (3.7). */
  #recovered(s: S): void {
    const at = this.#at();
    const patch: SessionPatch = { ...s.tl.pendingTitle };
    const savedRun = this.#restoreRun(s, s.tl.session);
    // The current facts win over stored ones: capabilities, run, presence.
    const live = s.spec.terminal !== undefined || s.spec.agent_link === true;
    const stored = s.tl.session.state.presence;
    // An observed external session that had not ended may still run elsewhere: that cannot be told until its hooks arrive again.
    const presence: SessionState["presence"] = live
      ? "live"
      : s.spec.external && stored !== "exited"
        ? "unknown"
        : s.tl.session.run
          ? "exited"
          : stored === "live" || stored === "starting"
            ? "exited"
            : stored;
    if (live) {
      const run = {
        id: s.spec.reattach?.run ?? s.spec.run ?? `${s.id}.${s.tl.seq}`,
        started_at: savedRun?.started_at ?? at,
        writable: s.facts.terminal_writable === true,
      };
      patch.run = run;
    } else if (s.tl.session.run) {
      patch.run = null;
    }
    if (!live && presence === "exited" && s.tl.session.native) patch.resumable = true;
    if (live && (s.tl.session.state.startup_blocked || s.tl.openInputs().some((input) => input.state === "queued"))) this.#waitForPrompt(s);
    patch.state = this.#normalizeState({ ...s.tl.session.state, presence, fresh: false, ...(s.startupDeadline === undefined ? { startup_blocked: undefined } : {}) }, s.tl.session.state, at);
    this.#patch(s, patch);
    this.#syncCapabilities(s);
    s.queue = s.tl
      .openInputs()
      .filter((i) => i.state === "queued")
      .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
      .map((i) => i.id);
    for (const id of s.inferredSteers) {
      const input = s.tl.inputs.get(id);
      if (!input?.native || input.state !== "sending") s.inferredSteers.delete(id);
    }
    for (const id of s.lapsedSteers) if (s.tl.inputs.get(id)?.state !== "unknown") s.lapsedSteers.delete(id);
    // The surviving terminal owns its queue. Reconstruct pending plans without retyping them.
    for (const input of s.tl.openInputs()) {
      if (input.native && live) {
        if (input.state === "sending") this.#awaitDelivery(s, input.id, "taken");
        continue;
      }
      if (input.native && input.state === "queued") this.#releaseNative(s, input);
      else if (input.state === "sending") this.#lostWrite(s, input, { name: "restarted", message: "the bridge restarted while it was sent" });
    }
    // What each queued input types was in memory: it comes back from the input itself, and from the `queued` record of a command or action.
    for (const input of s.tl.openInputs()) if ((input.state === "queued" || input.native) && !s.inputPlans.has(input.id)) s.inputPlans.set(input.id, this.#storedPlan(s, input));
    if (s.queue.length > 0 && !live) this.#pauseQueue(s, "exited");
    // Interactions: held hooks are gone; each open one is a new occurrence.
    for (const interaction of s.tl.openInteractions()) {
      this.#updateInteraction(s, { ...interaction, state: "pending", occurrence: s.tl.nextOccurrence(interaction.id) });
    }
  }

  /**
   * Writes again the projection rows that could not be stored, each at its
   * latest version: a turn or an interaction as the timeline has it now, an
   * item as it failed (a newer version would have replaced it). Rows of an
   * epoch that ended are dropped. A failure brings them back.
   */
  #writeUnstored(s: S): void {
    const rows = [...s.unstored.values()];
    s.unstored.clear();
    for (const row of rows) {
      if (row.epoch !== s.tl.epoch) continue;
      if (row.type === "store_turn") {
        const turn = s.tl.turns.get(row.turn.id);
        if (turn) this.#out.push({ ...row, turn });
      } else if (row.type === "store_interaction") {
        const interaction = s.tl.interactions.get(row.interaction.id);
        if (interaction) this.#out.push({ ...row, interaction });
      } else if (s.tl.items.get(row.item.id)?.rev === row.item.rev) {
        this.#out.push(row);
      }
    }
  }

  /** The plan of a stored queued input: a prompt from its parts; a command or an action as its `queued` record says. */
  #storedPlan(s: S, input: PendingInput): InputPlan {
    const stored = s.queuedPlans.get(input.id);
    const parts = [...input.parts];
    const kind = stored?.kind ?? (input.kind === "steer" ? "steer" : "prompt");
    return {
      kind,
      parts,
      text: kind === "command" ? inputText(parts) : this.#inputText(s, parts),
      ...(stored?.command ? { command: stored.command } : {}),
      ...(stored?.action ? { action: stored.action } : {}),
    };
  }

  /** Becomes live: deferred inputs and requests run now. */
  #ready(s: S): void {
    s.storeWake = undefined;
    if (s.recording || s.undecoded > 0) this.#endRecording(s);
    s.phase = "ready";
    const size = this.#mux.terminal(s.id);
    if (size && s.termSeq === 0) this.#storeTerm(s, { kind: "resize", cols: size.cols, rows: size.rows }, s.openedAtMs);
    this.#announce(s);
    if (s.link && s.form !== "terminal") {
      const handshake = (s.facet as StructuredFacet).handshake;
      if (handshake) {
        try {
          this.#enqueueRun(
            s,
            this.#newRun("handshake", handshake({ profile: s.profile }), { kind: "handshake" }, (step) => {
              if (step.type === "abort") this.#error("handshake_failed", step.abort.reason, s.id);
            }),
          );
        } catch (error) {
          this.#adapterFailed(s, error);
        }
      }
    }
    this.#followFiles(s);
    this.#watch(s);
    this.#refreshCommands(s);
    for (const d of s.deferred.splice(0)) {
      if (d.type === "request") {
        this.#runCommand(d.conn, d.id, d.command);
        continue;
      }
      if (!this.#sessions.has(s.id)) continue;
      const eventMs = this.#eventMs;
      if (d.type === "hook") {
        this.#eventMs = d.nowMs;
        this.#recordHook(s, d.identity, d.body);
      } else {
        if ("now_ms" in d.input) this.#eventMs = d.input.now_ms;
        this.#sessionInput(s, d.input);
      }
      this.#eventMs = eventMs;
    }
    this.#advanceQueue(s);
  }

  /**
   * Follows the session's record files: the main one the product named, and
   * those it read before (from their cursors), each in the role its cursor
   * names, or its raw records gave it (a cursor stored without one).
   */
  #followFiles(s: S): void {
    if (s.form !== "terminal") return;
    const transcriptPath = s.spec.transcript_path;
    if (transcriptPath !== undefined) this.#follow(s, { path: transcriptPath, role: "main" });
    for (const [path, cursor] of Object.entries(s.cursors)) {
      if (s.files.has(path)) continue;
      const label = cursor.role ?? s.fileRoles.get(path);
      const split = label === undefined ? -1 : label.indexOf(":");
      const role = (label === undefined ? "main" : split < 0 ? label : label.slice(0, split)) as FollowRequest["role"] | "watch";
      this.#follow(s, { path, role, ...(label !== undefined && split >= 0 ? { key: label.slice(split + 1) } : {}) });
    }
  }

  // ------------------------------------------------------------------ recording while the store cannot be read

  /**
   * The session's stored history cannot be read for now. Instead of waiting
   * with its sources in memory, the session records them: raw records and
   * the terminal log are stored as they come, without being decoded, so
   * nothing is lost and the agent never waits for the bridge; hooks are
   * answered at once and never held; clients' requests are refused with
   * `store_failed` (retryable). The first raw record not decoded is stored as
   * the `abp:undecoded` cursor, so a restart in between knows. The history
   * is read again on `tick`, waiting longer each time; once it is read, the
   * recorded raw records are decoded in order and the session is ready.
   */
  #startRecording(s: S, resume: Recording["resume"], from: number, reason: string): void {
    const recording = s.recording;
    if (recording) {
      recording.trying = false;
      recording.resume = resume;
      recording.from = from;
      if (resume === "hydrate") s.phase = "recording";
      // Decoding stored records on: the timeline was whole when it stopped.
      else recording.emitting = true;
      if (recording.retryNow) {
        recording.retryNow = false;
        recording.retryAtMs = this.#nowMs;
        recording.delayMs = RECORDING_RETRY_MS;
        return this.#retryRecording(s);
      }
      recording.retryAtMs = this.#nowMs + recording.delayMs;
      recording.delayMs = Math.min(recording.delayMs * 2, RECORDING_RETRY_MAX_MS);
      return;
    }
    s.recording = { resume, from, head: s.head, retryAtMs: this.#nowMs + RECORDING_RETRY_MS, delayMs: RECORDING_RETRY_MS * 2, trying: false, emitting: resume === "decode" };
    s.phase = "recording";
    s.undecoded = from;
    this.#out.push({ type: "store_cursor", session: s.id, path: UNDECODED_CURSOR, cursor: { offset: from } });
    this.#diagnostic({
      code: "history_unavailable",
      severity: "warning",
      session: s.id,
      message: `the stored history cannot be read now (${reason}); recording without decoding from raw record ${from} until it can`,
      data: { from },
    });
    const size = this.#mux.terminal(s.id);
    if (size && s.termSeq === 0) this.#storeTerm(s, { kind: "resize", cols: size.cols, rows: size.rows }, s.openedAtMs);
    // The record files go on being read, each in its role.
    this.#followFiles(s);
    this.#watch(s);
    // What waited for the load: recorded now; requests are refused.
    for (const d of s.deferred.splice(0)) {
      if (d.type === "request") {
        this.#replyError(d.conn, d.id, this.#recordingError(), s.id);
        continue;
      }
      const eventMs = this.#eventMs;
      this.#eventMs = d.type === "hook" ? d.nowMs : "now_ms" in d.input ? d.input.now_ms : eventMs;
      if (d.type === "hook") this.#recordHook(s, d.identity, d.body);
      else this.#recordInput(s, d.input);
      this.#eventMs = eventMs;
    }
    if (s.storeWake) {
      s.storeWake = undefined;
      s.recording.retryAtMs = this.#nowMs;
      s.recording.delayMs = RECORDING_RETRY_MS;
      this.#retryRecording(s);
    }
  }

  #recordingError(): RpcError {
    return abpError("store_failed", "the session's stored history cannot be read now", { retryable: true });
  }

  /** An input for a recording session: its sources are stored; what changes the session waits for it to be ready. */
  #recordInput(s: S, input: BridgeInput): void {
    switch (input.type) {
      case "terminal_output":
      case "terminal_resized":
      case "terminal_view_resized":
      case "screen":
      case "local_input":
      case "agent_bytes":
        return this.#sessionInput(s, input);
      default:
        return void s.deferred.push({ type: "input", input });
    }
  }

  /** Tries to read a recording session's history again. */
  #retryRecording(s: S): void {
    const recording = s.recording!;
    recording.trying = true;
    if (recording.resume === "decode") return this.#decodeStored(s, recording.from);
    // From the start: a fresh decoder and the session as opened, then what is stored.
    s.run = this.#runner(s.id, this.#makeDecoder(s.agent, s.facet, s.profile, s.decoderName));
    s.tl = new Timeline(s.opened, recording.head?.epoch ?? 0, 0, s.tl.options);
    s.lostSeq = undefined;
    s.head = recording.head;
    this.#hydrate(s);
  }

  /** The recorded raw records are decoded: the session is no longer recording, and nothing is left undecoded. */
  #endRecording(s: S): void {
    if (s.undecoded > 0) this.#out.push({ type: "store_cursor", session: s.id, path: UNDECODED_CURSOR, cursor: { offset: 0 } });
    s.undecoded = 0;
    if (!s.recording) return;
    s.recording = undefined;
    // What changed while nothing could be numbered: published now.
    this.#syncCapabilities(s);
    if (s.facts.transcript && s.tl.session.state.record !== "following") this.#setState(s, { record: "following" });
  }

  /** A hook record decoded at last: it binds the native id it names, as it would have when it came. */
  #hookIdentityOf(s: S, record: RawRecord): void {
    const hooks = this.#terminal(s)?.sources.hooks;
    const text = rawRecordText(record);
    const payload = text === undefined ? undefined : parseJson(text);
    if (!hooks || !payload?.ok) return;
    let identity: HookIdentity | undefined;
    try {
      identity = hooks.identify(payload.value as JsonValue);
    } catch (error) {
      return this.#adapterFailed(s, error);
    }
    if (identity?.role === "subagent") return;
    // A session the bridge only observes was there when its hook came.
    const presence = s.tl.session.state.presence;
    if (s.spec.external && (presence === "unknown" || presence === "detached")) this.#setState(s, { presence: "live", fresh: true });
    if (identity?.native_id === undefined) return;
    // An id the session had before is not taken again: this record was bound when it came, before a restart.
    if (s.tl.session.native?.previous?.includes(identity.native_id)) return;
    const native = s.tl.session.native;
    if (!native || native.id === identity.native_id) this.#bindNative(s, identity.native_id, "confirmed", false);
    else if (identity.switch) this.#bindNative(s, identity.native_id, "confirmed", true);
  }

  /** The projection cannot be read for a rebuild now: it is read again on `tick`, waiting longer each time; decoded output waits. */
  #rebuildLater(s: S): void {
    const r = s.rebuilding!;
    r.turns.length = 0;
    r.items.length = 0;
    r.interactions.length = 0;
    if (r.retryNow) {
      r.retryNow = false;
      r.retryAtMs = undefined;
      r.delayMs = RECORDING_RETRY_MS;
      return this.#rebuildPage(s, undefined);
    }
    const delay = r.delayMs ?? RECORDING_RETRY_MS;
    r.retryAtMs = this.#nowMs + delay;
    r.delayMs = Math.min(delay * 2, RECORDING_RETRY_MAX_MS);
  }

  /** Removes a session and everything that points at it. */
  #forget(s: S): void {
    this.#sessions.delete(s.id);
    this.#dirtySummaries.delete(s);
    for (const [key, id] of this.#byNative) if (id === s.id) this.#byNative.delete(key);
    for (const [path, id] of this.#byPath) if (id === s.id) this.#byPath.delete(path);
    for (const client of this.#clients.values()) client.subs.delete(s.id);
    for (const [request, read] of this.#pending) if ("session" in read && read.session === s.id) this.#pending.delete(request);
    for (const held of s.held.values()) if (held.state === "open" || held.state === "answering") this.#replyHook(s, held, { kind: "none" });
    this.#mux.close(s.id);
  }

  #forgetSession(s: S): void {
    for (const run of [...s.runs]) this.#finishRun(s, run, { type: "abort", abort: { reason: "unexpected", message: "session forgotten" } });
    this.#forget(s);
    this.#notify({ kind: "session_closed", session: s.id, reason: "forgotten" });
    this.#listChanged({ remove: [s.id] });
  }

  /** The agent process ended. */
  #processEnded(s: S, reason?: string, exit?: SessionExit): void {
    this.#endStartupWait(s);
    delete s.visibleQueue;
    delete s.hiddenQueue;
    delete s.visibleSteering;
    for (const input of s.tl.openInputs()) if (input.native && input.state === "queued") this.#releaseNative(s, input);
    if (s.queue.length) this.#pauseQueue(s, "exited");
    for (const run of [...s.runs]) this.#finishRun(s, run, { type: "abort", abort: { reason: "unexpected", message: "the agent exited" } });
    for (const held of s.held.values()) if (held.state === "open" || held.state === "answering") this.#replyHook(s, held, { kind: "none" });
    for (const interaction of s.tl.openInteractions()) this.#cancelInteraction(s, interaction, "session_closed");
    for (const input of s.tl.openInputs()) {
      if (input.state !== "sending") continue;
      // Still waiting for its attachments: nothing was typed.
      this.#lostWrite(s, input, { name: "agent_unreachable", message: "the agent exited" });
    }
    if (s.queue.length > 0) this.#pauseQueue(s, "exited");
    this.#mux.exited(s.id);
    const restarting = s.restart?.phase === "exiting";
    const at = this.#at();
    const patch: SessionPatch = {
      state: this.#normalizeState(
        { ...s.tl.session.state, presence: restarting ? "starting" : "exited", ...(restarting ? { activity: "unknown" as const } : {}), turn: undefined, waiting_on: undefined },
        s.tl.session.state,
        at,
      ),
      run: null,
    };
    if (s.tl.session.native && s.form === "terminal") patch.resumable = true;
    // In one step with the presence: whoever sees the session exited can tell how.
    if (exit !== undefined && !restarting) this.#metaPatch(s, { exit }, patch);
    else this.#patch(s, patch);
    s.facts = { ...s.facts, terminal_writable: false, agent_link: false };
    this.#syncCapabilities(s);
    s.stopAtMs = undefined;
    // An ordered rollover is not a session exit. The product can archive a failed relaunch, never its temporary gap.
    if (restarting) return this.#restartLaunch(s);
    if (reason !== undefined) this.#error("agent_exited", reason, s.id);
    if (s.restart?.phase === "waiting") {
      const done = s.restartDone;
      s.restartDone = undefined;
      s.restart = undefined;
      done?.({ ok: false, error: abpError("agent_unreachable", "the agent exited before the setting could be applied") });
    }
  }

  #takeOverTerminal(s: S, input: Extract<BridgeInput, { type: "take_over_terminal" }>): void {
    const current = s.tl.session;
    if (!this.#config.terminal_takeover || current.origin?.kind !== "external" || current.state.presence === "exited" || current.native?.id !== input.native_id || !input.terminal.writable)
      return this.#error("invalid_input", "terminal takeover requires the matching running external session", s.id);
    if (!s.spec.external) {
      if (current.run?.id === input.run && current.run.writable) return;
      return this.#error("invalid_input", "session already has a terminal", s.id);
    }
    if (input.ext) this.#checkExt(input.ext);
    this.#ownTerminal(s, input.terminal);
    this.#patch(s, { run: { id: input.run, started_at: current.run?.started_at ?? this.#at(), writable: true } });
    this.#syncCapabilities(s);
    this.#setState(s, { presence: "live", fresh: true });
    if (input.ext) {
      const ext = s.spec.reattach ? Object.fromEntries(Object.entries(input.ext).filter(([namespace]) => current.ext?.[namespace] === undefined)) : input.ext;
      this.#setMeta(s, { ext });
    }
  }

  #sessionFacts(s: S, input: Extract<BridgeInput, { type: "session_facts" }>): void {
    const reported = input.agent_version;
    const version = reported !== undefined && reported !== s.facts.agent_version;
    if (version) {
      s.facts = { ...s.facts, agent_version: reported };
      this.#patch(s, { agent: { ...s.tl.session.agent, version: reported } });
    }
    if (input.facts) s.facts = { ...s.facts, facts: { ...s.facts.facts, ...input.facts } };
    if (input.workspace) this.#patch(s, { workspace: input.workspace });
    if (input.native_id !== undefined) this.#bindNative(s, input.native_id, "confirmed", false);
    if (input.transcript_path !== undefined) {
      this.#follow(s, { path: input.transcript_path, role: "main" });
      this.#watch(s);
    }
    this.#syncCapabilities(s);
    if (version || input.facts) this.#refreshCommands(s);
  }

  /** Binds a native id (the first one, or a switch); later ids without a switch signal are not taken. */
  #bindNative(s: S, nativeId: string, confidence: "assigned" | "confirmed" | "inferred", isSwitch: boolean): void {
    const current = s.tl.session.native;
    if (current?.id === nativeId) {
      if (current.confidence !== "confirmed" && confidence === "confirmed") this.#patch(s, { native: { ...current, confidence } });
      return;
    }
    if (current && !isSwitch && current.confidence === "confirmed") {
      this.#diagnostic({
        code: "foreign_native_id",
        severity: "warning",
        session: s.id,
        message: `a hook for this session named native id ${nativeId}; kept ${current.id}`,
        data: { native_id: nativeId },
      });
      return;
    }
    const previous = current ? [...(current.previous ?? []), current.id] : undefined;
    this.#patch(s, { native: { id: nativeId, confidence, ...(previous ? { previous } : {}) } });
    this.#byNative.set(`${s.agent.id}\0${nativeId}`, s.id);
  }

  /** Resolves capabilities again (facts changed) and publishes changes. */
  #syncCapabilities(s: S): void {
    const profile = this.#resolveProfile(s.agent, s.facts);
    const before = s.profile;
    s.profile = profile;
    if (
      jsonEqual([profile.capabilities, profile.withheld], [before.capabilities, before.withheld]) &&
      jsonEqual(s.tl.session.capabilities, profile.capabilities) &&
      s.tl.session.agent.support === profile.status
    )
      return;
    const withheld = profile.withheld.map(({ missing: _m, ...w }) => w);
    const patch: SessionPatch = { capabilities: profile.capabilities, withheld: withheld.length > 0 ? withheld : null };
    if (s.tl.session.agent.support !== profile.status) patch.agent = { ...s.tl.session.agent, support: profile.status };
    this.#patch(s, patch);
    for (const interaction of s.tl.openInteractions()) this.#refreshAnswerable(s, interaction);
  }

  // ------------------------------------------------------------------ timeline

  #beginEpoch(s: S, epoch: number, reason: ResetReason | undefined): void {
    s.tl.beginEpoch(epoch);
    s.lostSeq = undefined;
    if (reason !== undefined) s.epochReason = reason;
    this.#out.push({ type: "begin_epoch", session: s.id, epoch, decoder: this.#decoderId(s) });
    if (epoch === 1 || (s.head && s.head.cursors[CREATED_AT_CURSOR]?.ident !== s.tl.session.created_at)) {
      this.#out.push({ type: "store_cursor", session: s.id, path: CREATED_AT_CURSOR, cursor: { offset: 0, ident: s.tl.session.created_at } });
    }
  }

  /** The whole session object as the first event of an epoch, so the store alone can rebuild it. */
  #emitFullSession(s: S): void {
    const empty = {
      id: s.id,
      agent: s.tl.session.agent,
      source: s.tl.session.source,
      state: s.tl.session.state,
      capabilities: {},
      created_at: s.tl.session.created_at,
      updated_at: s.tl.session.updated_at,
      last_activity_at: s.tl.session.last_activity_at,
    } as Session;
    const patch = diffSession(empty, s.tl.session);
    patch.state = s.tl.session.state;
    patch.capabilities = s.tl.session.capabilities;
    patch.agent = s.tl.session.agent;
    this.#emit(s, { type: "session_updated", patch });
  }

  /**
   * Numbers an event, stores it with its projection rows, and fans it out:
   * to the product, to subscribed clients (filtered per subscription, held
   * while a client catches up), and to the running step machine.
   */
  #emit(s: S, event: KnownEvent): EventEnvelope | undefined {
    // Built by the bridge, typed as a known event: nothing to parse.
    return this.#emitParsed(s, event, event);
  }

  /** {@link #emit} for an event parsed where it entered the bridge: `known` is the parse, `undefined` for one this version does not know. */
  #emitParsed(s: S, event: Event, known: KnownEvent | undefined): EventEnvelope | undefined {
    // Recording before the stored events were read: nothing can be numbered after them yet. What changed is published once the session is ready.
    if (s.recording && !s.recording.emitting) return undefined;
    const appended = s.tl.append(event, known);
    if (!appended) return undefined;
    const { envelope, writes } = appended;
    this.#out.push({ type: "store_event", session: s.id, envelope });
    for (const w of writes) {
      const row: ProjectionRow =
        w.kind === "turn"
          ? { type: "store_turn", session: s.id, epoch: envelope.epoch, turn: w.turn }
          : w.kind === "item"
            ? { type: "store_item", session: s.id, epoch: envelope.epoch, item: w.item }
            : { type: "store_interaction", session: s.id, epoch: envelope.epoch, interaction: w.interaction };
      // A newer version of a row that could not be stored replaces it.
      if (s.unstored.size > 0) s.unstored.delete(rowKey(row));
      this.#out.push(row);
    }
    // Rows that could not be stored go again with the session's next writes.
    if (s.unstored.size > 0) this.#writeUnstored(s);
    // Without a filter every client gets the same frame: encode it once.
    const shared = this.#encodeNotification(EVENT_METHOD, envelope);
    for (const client of this.#clients.values()) {
      const sub = client.subs.get(s.id);
      if (!sub || sub.reset || sub.catchUp.waiting) continue;
      this.#sendEnvelope(client.conn, envelope, appended.known, sub.filter, shared);
    }
    this.#notify({ kind: "event", session: s.id, epoch: envelope.epoch, seq: envelope.seq, event: envelope.event });
    const run = s.runs[0];
    if (run) run.events.push(envelope.event);
    this.#markSummary(s);
    return envelope;
  }

  /** Sends an event to one client; `known` is its parsed form (see {@link filterEvent}). */
  #sendEnvelope(conn: string, envelope: EventEnvelope, known: KnownEvent | undefined, filter: SubscribeFilter | undefined, shared?: Uint8Array): void {
    const event = filterEvent(envelope.event, known, filter);
    const bytes = event === envelope.event ? (shared ?? this.#encodeNotification(EVENT_METHOD, envelope)) : this.#encodeNotification(EVENT_METHOD, { ...envelope, event });
    this.#sendBytes(conn, bytes, envelope.session);
  }

  #encodeNotification(method: string, params: JsonObject | EventEnvelope): Uint8Array {
    return encodeRpc(notification(method, params as unknown as JsonObject));
  }

  #sendBytes(conn: string, bytes: Uint8Array, session?: string): void {
    const client = this.#clients.get(conn);
    if (!client) return;
    client.lastTxMs = this.#nowMs;
    this.#out.push(session === undefined ? { type: "client_send", conn, bytes } : { type: "client_send", conn, bytes, session, durable: true });
  }

  /** Emits a patch of the session object (stamping `updated_at`); empty patches are dropped. */
  #patch(s: S, patch: SessionPatch): boolean {
    const clean: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) continue;
      const current = (s.tl.session as Record<string, unknown>)[key];
      if (key !== "ext" && jsonEqual(current, value === null ? undefined : value)) continue;
      clean[key] = value;
    }
    if (Object.keys(clean).length === 0) return false;
    clean.updated_at = this.#at();
    this.#emit(s, { type: "session_updated", patch: clean as SessionPatch });
    return true;
  }

  /**
   * A full state object: `since` stamped when the activity changes, the
   * presence rules applied (exited → idle, detached or unknown → unknown).
   */
  #normalizeState(next: Partial<SessionState> & Pick<SessionState, "presence" | "activity">, previous: SessionState | undefined, at: string): SessionState {
    let activity = next.activity;
    if (next.presence === "exited") activity = "idle";
    else if (next.presence === "detached" || next.presence === "unknown") activity = "unknown";
    const out: Record<string, unknown> = { ...next, activity, fresh: next.fresh ?? true };
    out.since = previous && previous.activity === activity && previous.since ? previous.since : at;
    if (activity !== "waiting") delete out.waiting_on;
    if (next.presence !== "live") delete out.startup_blocked;
    if (next.presence === "exited") delete out.turn;
    for (const key of Object.keys(out)) if (out[key] === undefined) delete out[key];
    return out as SessionState;
  }

  /** Whether an agent in our own terminal still shows what it does, however long ago that began: a question stays open, a command runs for hours. */
  #showsActivity(s: S): boolean {
    const state = s.tl.session.state;
    if (s.spec.external || state.presence !== "live") return false;
    if (state.activity === "waiting") return s.tl.openInteractions().length > 0 || !!s.screenState?.dialog;
    return state.activity === "working" && s.screenState?.busy === true;
  }

  /** Changes the state (merging with the current one). */
  #setState(s: S, change: Partial<SessionState>): void {
    const current = s.tl.session.state;
    const merged = { ...current, ...change } as SessionState;
    this.#patch(s, { state: this.#normalizeState(merged, current, this.#at()) });
    this.#advanceQueue(s);
  }

  // ------------------------------------------------------------------ raw records and decoding

  #appendRaw(s: S, channel: RawChannel, data: RawData, extra: { label?: string; file?: { path: string; offset: number }; atMs?: number; termSeq?: number } = {}): RawRecord {
    const termSeq = extra.termSeq ?? s.termSeq;
    const record: RawRecord = {
      seq: ++s.rawSeq,
      channel,
      observed_at: timestampFromMillis(extra.atMs ?? this.#eventMs),
      ...(extra.label === undefined ? {} : { label: extra.label }),
      data,
      ...(termSeq > 0 ? { term_seq: termSeq } : {}),
      ...(extra.file ? { file: extra.file } : {}),
    };
    this.#out.push({ type: "store_raw", session: s.id, record });
    if (channel === "hook" || channel === "osc" || channel === "screen" || channel === "transcript") s.evidenceMs = this.#nowMs;
    // While stored records are decoded (or cannot be read), this one is decoded after them, in order.
    if (!s.redecoding && s.phase !== "recording") this.#decode(s, record);
    return record;
  }

  /** A runner for a session's decoder: a decoder that throws is reported, and its record counts as not decoded. */
  #runner(session: string, decoder: Decoder): DecoderRunner {
    return new DecoderRunner(decoder, (error, record) => {
      const s = this.#sessions.get(session);
      if (!s) return;
      this.#adapterFailed(s, error);
      if (record)
        this.#diagnostic({ code: "decode_failed", severity: "warning", session: s.id, message: `record ${record.seq} could not be decoded: ${String(error)}`, data: { raw_seq: record.seq } });
    });
  }

  #decode(s: S, record: RawRecord): void {
    let own: DecodeOutput | undefined;
    s.run.decode(
      record,
      (output, at) => {
        if (at === undefined) own = output;
        else this.#timerOutput(s, output, at);
      },
      this.#eventMs,
    );
    if (s.redecoding && record.channel === "input" && (record.label === "respond" || record.label === "approve_edited")) this.#replayAnswer(s, record);
    if (record.channel === "input" && record.label === "interrupt") this.#recordInterrupt(s, record);
    if (s.redecoding && record.channel === "input" && record.label === "meta") this.#replayMeta(s, record);
    if (own) this.#applyDecode(s, own);
  }

  /** Runs the decoder's timers up to `nowMs` (deadlines first, as in a replay). */
  #tickDecoder(s: S, nowMs: number): void {
    s.run.tick(nowMs, (output, at) => this.#timerOutput(s, output, at ?? nowMs));
  }

  /** What a timer gave: its events take the deadline as their time. */
  #timerOutput(s: S, output: DecodeOutput, at: number): void {
    const eventMs = this.#eventMs;
    this.#eventMs = at;
    this.#applyDecode(s, output);
    this.#eventMs = eventMs;
  }

  #applyDecode(s: S, output: DecodeOutput): void {
    if (s.rebuilding) {
      s.rebuilding.pending.push(output);
      return;
    }
    if (output.facts) {
      s.facts = { ...s.facts, facts: { ...s.facts.facts, ...output.facts } };
      const version = output.facts.agent_version;
      if (version !== undefined && version !== s.facts.agent_version) {
        s.facts = { ...s.facts, agent_version: version };
        this.#patch(s, { agent: { ...s.tl.session.agent, version } });
        this.#refreshCommands(s);
      }
      this.#syncCapabilities(s);
    }
    for (const event of output.events) {
      const rebuilding = s.rebuilding as S["rebuilding"];
      if (rebuilding) {
        rebuilding.pending.push({ events: output.events.slice(output.events.indexOf(event)) });
        break;
      }
      this.#emitDecoded(s, event);
    }
    // Opening and settling a dialog can each report working in the middle of a system turn.
    // Only the activity left after the whole record is evidence the agent started work.
    if (s.startupDeadline !== undefined && s.tl.session.state.activity === "working") this.#checkStartup(s);
    if (output.status) this.#updateStatus(s, { session: s.id, ...output.status });
    for (const stream of output.streams ?? []) this.#stream(s, stream.item, stream.field, stream.append);
    for (const follow of output.follow ?? []) this.#follow(s, follow);
    for (const native of output.bases ?? []) this.#readBase(s, native);
    for (const id of output.taken ?? []) {
      if (this.#queueCard(s)?.recall) this.#native(s, id, s.inputPlans.get(id)?.kind === "steer" ? "steering" : "native");
      else this.#awaitDelivery(s, id, "taken");
    }
    if (output.taken?.length) this.#advanceQueue(s);
    for (const id of output.unmatched ?? []) this.#unconfirmed(s, id, "taken");
    for (const d of output.diagnostics ?? []) this.#diagnostic({ ...d, session: s.id });
    if (output.rewind) this.#rewound(s, output.rewind.to);
    this.#poke(s);
  }

  /** Product-probed choices can fill a setting the decoder observes but cannot enumerate. */
  #configChoices(s: S, options: NonNullable<Session["config"]>): NonNullable<Session["config"]> {
    const offered = this.#lifecycle?.agents.find((a) => a.id === s.agent.id)?.config;
    if (!offered) return options;
    return options.map((option) => {
      const choices = option.choices?.length ? option.choices : offered.find((entry) => entry.id === option.id)?.choices;
      if (!choices?.length) return option;
      return { ...option, choices: option.value === undefined || choices.some((c) => c.value === option.value) ? choices : [...choices, { value: option.value }] };
    });
  }

  /** A decoder event, adjusted to what the bridge owns before it is numbered. */
  #emitDecoded(s: S, event: Event): void {
    const e = knownEvent(event);
    if (!e) {
      this.#emitParsed(s, event, undefined);
      return;
    }
    const at = this.#at();
    switch (e.type) {
      case "session_updated": {
        const patch: SessionPatch = { ...e.patch };
        if (patch.state) {
          // Presence belongs to the bridge; the decoder reports activity.
          delete s.launchBusy;
          const current = s.tl.session.state;
          const startup_blocked = patch.state.activity === "working" ? undefined : current.startup_blocked;
          patch.state = this.#normalizeState({ ...patch.state, presence: current.presence, startup_blocked, fresh: true }, current, at);
          if (patch.state.turn !== current.turn) patch.last_activity_at = at;
          if (patch.state.evidence === undefined && current.evidence !== undefined) patch.state = { ...patch.state, evidence: current.evidence };
        }
        if (patch.title !== undefined && s.tl.session.title_source === "user") {
          delete patch.title;
          delete patch.title_source;
        }
        if (patch.native) {
          this.#bindNative(s, patch.native.id, patch.native.confidence === "inferred" ? "inferred" : "confirmed", true);
          delete patch.native;
        }
        if (patch.commands !== undefined && this.#terminal(s)?.commands) {
          // What the decoder reports joins the built-in table and the command files.
          s.commandSets.decoded = patch.commands ?? [];
          const merged = this.#mergedCommands(s);
          patch.commands = merged.length > 0 ? merged : null;
        }
        if (patch.config) {
          patch.config = this.#configChoices(s, patch.config);
          // A model or effort can arrive before the first permission report.
          const mode = permissionMode(s.tl.session.config);
          if (mode?.value_source === "launch" && !permissionMode(patch.config)) patch.config = [...patch.config, mode];
        }
        delete patch.capabilities;
        delete patch.withheld;
        delete patch.run;
        if (this.#patch(s, patch) && patch.state?.subagents) this.#settleChildInteractions(s, patch.state.subagents);
        this.#advanceQueue(s);
        return;
      }
      case "turn_started":
      case "turn_updated": {
        const env = this.#emitParsed(s, e, e);
        if (env && e.type === "turn_started") this.#patch(s, { last_activity_at: at });
        if (env && e.turn.status !== "running") this.#turnEnded(s, e.turn);
        return;
      }
      case "item_added":
      case "item_updated": {
        const env = this.#emitParsed(s, e, e);
        if (env && s.tl.pendingTitle) this.#patch(s, s.tl.pendingTitle);
        const body = e.item.body as { type: string; input_id?: unknown };
        if (env && body.type === "user_message" && typeof body.input_id === "string") this.#delivered(s, body.input_id, e.item.id);
        return;
      }
      case "interaction_opened":
      case "interaction_updated":
        return this.#decodedInteraction(s, e.interaction);
      case "input_updated":
      case "filtered":
        return; // pending inputs belong to the bridge; placeholders are per subscription
    }
  }

  /** A child may end without a final tool result or another update to its parent's turn. */
  #settleChildInteractions(s: S, children: NonNullable<SessionState["subagents"]>): void {
    for (const interaction of s.tl.openInteractions()) {
      const owner = interaction.subagent?.id;
      if (!owner) continue;
      const status = children.find((child) => child.id === owner)?.status;
      if (status !== "completed" && status !== "failed" && status !== "cancelled") continue;
      this.#cancelInteraction(s, interaction, status === "cancelled" ? "interrupted" : undefined);
      this.#afterInteraction(s);
    }
  }

  #turnEnded(s: S, turn: Turn): void {
    const requested = s.tl.turns.get(turn.id)?.interrupt;
    const interrupted = turn.status === "interrupted" || (turn.status === "unknown" && requested !== undefined);
    const cancel_reason = s.tl.session.close ? "session_closed" : interrupted ? "interrupted" : "turn_ended";
    for (const interaction of s.tl.openInteractions()) {
      if (interaction.turn !== turn.id) continue;
      // A child can still be waiting when the parent finishes or reports its final usage later.
      const owner = interaction.subagent?.id;
      if (turn.status === "completed" && !s.tl.session.close && owner && s.tl.session.state.subagents?.some((child) => child.id === owner && child.status === "running")) continue;
      this.#cancelInteraction(s, interaction, cancel_reason);
    }
    this.#advanceQueue(s);
  }

  // ------------------------------------------------------------------ streamed text

  /** Streamed text for an item that is not final: a notification to clients that declared `stream.delta@1`, numbered per stored version. */
  #stream(s: S, itemId: string, field: "text" | "output", append: string): void {
    const meta = s.tl.items.get(itemId);
    if (!meta || meta.final || append === "") return;
    const key = `${itemId}\0${meta.rev}`;
    const chunk = s.streamKey === key ? (s.streamChunk ?? 0) + 1 : 1;
    s.streamKey = key;
    s.streamChunk = chunk;
    const params = { session: s.id, item: itemId, rev: meta.rev, chunk, field, append };
    // The same frame goes to every client that declared `stream.delta@1`: encode it once.
    let bytes: Uint8Array | undefined;
    for (const client of this.#clients.values()) {
      const sub = client.subs.get(s.id);
      if (!sub || sub.reset || sub.catchUp.waiting || !Object.hasOwn(client.caps, "stream.delta@1")) continue;
      bytes ??= this.#encodeNotification("session/item_stream", params);
      this.#sendBytes(client.conn, bytes);
    }
  }

  // ------------------------------------------------------------------ status

  #updateStatus(s: S, update: SessionStatus): void {
    const next = mergeStatus(s.status, update);
    if (jsonEqual(next, s.status)) return;
    s.status = next;
    // The change is sent, not the whole status: cleared fields go out as null.
    const delta: Record<string, unknown> = { ...s.statusDelta };
    for (const [key, value] of Object.entries(update)) if (key !== "session" && value !== undefined) delta[key] = value;
    s.statusDelta = delta as Partial<SessionStatus>;
    s.statusPending = true;
    this.#flushStatus(s);
  }

  #flushStatus(s: S): void {
    if (!s.statusPending) return;
    const min = this.#cfg("status_min_interval_ms", 250);
    if (this.#nowMs - s.statusSentMs < min && s.statusSentMs > 0) return;
    s.statusPending = false;
    s.statusSentMs = this.#nowMs;
    const params = { ...s.statusDelta, session: s.id } as unknown as JsonObject;
    s.statusDelta = {};
    // The same frame goes to every client that declared `session.status@1`: encode it once.
    let bytes: Uint8Array | undefined;
    for (const client of this.#clients.values()) {
      const sub = client.subs.get(s.id);
      if (!sub || sub.reset || !Object.hasOwn(client.caps, "session.status@1")) continue;
      bytes ??= this.#encodeNotification("session/status", params);
      this.#sendBytes(client.conn, bytes);
    }
  }

  // ------------------------------------------------------------------ summaries and the list stream

  #summary(s: S): SessionSummary {
    const session = s.tl.session;
    // The display name of the current model: the label of its value when the option lists one.
    const modelOption = session.config?.find((c) => c.category === "model");
    const model = modelOption?.choices?.find((o) => o.value === modelOption.value)?.label ?? modelOption?.value;
    const last = s.tl.latestTurn();
    return {
      id: session.id,
      ...(session.host ? { host: session.host } : {}),
      agent: session.agent,
      source: session.source,
      ...(session.workspace ? { workspace: session.workspace } : {}),
      ...(session.title !== undefined ? { title: session.title } : {}),
      ...(session.title_source !== undefined ? { title_source: session.title_source } : {}),
      ...(model !== undefined ? { model } : {}),
      state: session.state,
      pending_interactions: s.tl.openInteractions().length,
      pending_inputs: s.tl.openInputs().length,
      ...(last
        ? {
            last_turn: {
              status: last.status,
              ...(last.ended_at === undefined ? {} : { ended_at: last.ended_at }),
              ...(s.tl.preview.prompt === undefined ? {} : { prompt: s.tl.preview.prompt }),
              ...(s.tl.preview.reply === undefined ? {} : { reply: s.tl.preview.reply }),
            },
          }
        : {}),
      ...(session.origin ? { origin: session.origin } : {}),
      ...(session.parent ? { parent: session.parent } : {}),
      read_only: !Object.keys(session.capabilities).some((k) => WRITE_CAPABILITIES.has(k)),
      created_at: session.created_at,
      updated_at: session.updated_at,
      last_activity_at: session.last_activity_at,
      ...(session.close && { close: session.close }),
      ...(session.exit && { exit: session.exit }),
      ...(session.archived_at === undefined ? {} : { archived_at: session.archived_at }),
      ...(session.ext ? { ext: session.ext } : {}),
    };
  }

  #markSummary(s: S): void {
    this.#dirtySummaries.add(s);
    this.#flushSummary(s);
  }

  /**
   * Writes the summary if it changed since it was last written, and tells
   * watching clients; at most once per 250 ms per session unless `force`.
   */
  #flushSummary(s: S, force = false): void {
    if (!this.#dirtySummaries.has(s) || !s.announced) return;
    if (!force && s.summarySentMs > 0 && this.#nowMs - s.summarySentMs < SUMMARY_COALESCE_MS) return;
    this.#dirtySummaries.delete(s);
    s.summarySentMs = this.#nowMs;
    const summary = this.#summary(s);
    this.#out.push({ type: "put_summary", summary });
    this.#listChanged({ upsert: [summary] });
  }

  /** Where the session list stream stands. */
  #listCursor(): { epoch: number; seq: number } {
    return { epoch: this.#listEpoch || 1, seq: this.#listSeq };
  }

  #listChanged(change: { upsert?: SessionSummary[]; remove?: string[] }): void {
    this.#listSeq++;
    const params = { cursor: this.#listCursor(), ...change } as unknown as JsonObject;
    // The same frame goes to every watching client: encode it once.
    let bytes: Uint8Array | undefined;
    for (const client of this.#clients.values()) {
      if (!client.watching) continue;
      bytes ??= this.#encodeNotification("sessions/changed", params);
      this.#sendBytes(client.conn, bytes);
    }
  }

  // ------------------------------------------------------------------ store reads

  /** The pending read and the session it names, or `undefined` (a closed session or an unknown request). */
  #takeRead(session: string, request: string): { pending: Pending; s: S } | undefined {
    const pending = this.#takePending(request);
    const s = this.#sessions.get(session);
    return pending && s ? { pending, s } : undefined;
  }

  #takePending(request: string): Pending | undefined {
    const pending = this.#pending.get(request);
    if (pending) this.#pending.delete(request);
    else this.#error("unexpected_read", `nothing pending for ${request}`);
    return pending;
  }

  #rawRead(session: string, request: string, records: readonly RawRecord[]): void {
    const read = this.#takeRead(session, request);
    if (!read) return;
    const { pending, s } = read;
    if (pending.kind === "hydrate_raw") {
      // Priming: the decoder sees what it decoded before (those events are stored); files and native ids are found again.
      for (const record of records) {
        if (record.seq < pending.from || record.seq > pending.to) continue;
        this.#prime(s, record);
      }
      return this.#hydrate(s, { raw: pending.to + 1 });
    }
    if (pending.kind === "redecode_raw") {
      for (const record of records) {
        if (record.seq < pending.from || record.seq > pending.to) continue;
        const eventMs = this.#eventMs;
        this.#eventMs = record.observed_at === undefined ? eventMs : Date.parse(record.observed_at);
        this.#remember(s, record);
        if (s.catchUpFrom !== undefined && record.seq >= s.catchUpFrom && record.channel === "hook") this.#hookIdentityOf(s, record);
        this.#decode(s, record);
        this.#eventMs = eventMs;
      }
      // How far the stored events cover the raw records now, written with them.
      if (s.undecoded > 0) {
        s.undecoded = pending.to + 1;
        this.#out.push({ type: "store_cursor", session: s.id, path: UNDECODED_CURSOR, cursor: { offset: s.undecoded } });
      }
      return this.#decodeStored(s, pending.to + 1);
    }
    if (pending.kind === "fork_attachment") return pending.receive(records);
    if (pending.kind === "content_raw") return this.#contentRaw(s, pending, records);
  }

  /** A stored raw record while loading: feeds the decoder (its events are already stored) and restores what the bridge knows. */
  #prime(s: S, record: RawRecord): void {
    this.#remember(s, record);
    // The commands the decoder reported take part in Session.commands again.
    s.run.decode(
      record,
      (output) => {
        for (const event of output.events) {
          const e = knownEvent(event);
          if (e?.type === "session_updated" && e.patch.commands !== undefined) s.commandSets.decoded = e.patch.commands ?? [];
        }
      },
      this.#eventMs,
    );
  }

  /** What a raw record tells the bridge itself: native ids and files to follow. */
  #remember(s: S, record: RawRecord): void {
    if (record.channel === "hook" && s.form === "terminal") {
      const hooks = this.#terminal(s)?.sources.hooks;
      const text = rawRecordText(record);
      const payload = text === undefined ? undefined : parseJson(text);
      if (!hooks || !payload?.ok) return;
      try {
        const identity = hooks.identify(payload.value as JsonValue);
        if (identity?.native_id !== undefined && s.tl.session.native === undefined) this.#byNative.set(`${s.agent.id}\0${identity.native_id}`, s.id);
        if (identity?.transcript_path !== undefined && !(identity.transcript_path in s.cursors)) s.cursors[identity.transcript_path] = { offset: 0 };
      } catch (error) {
        this.#adapterFailed(s, error);
      }
    }
    // Which file a record came from, and its role there: files other than the main one are followed again in their role.
    if (
      record.channel === "transcript" &&
      record.file &&
      record.label !== undefined &&
      !["file_reset", "record_dropped", "imported", "base_read"].includes(record.label) &&
      !record.label.startsWith("base:")
    ) {
      s.fileRoles.set(record.file.path, record.label);
    }
    // How far each followed file was stored; a file read again from its start (replaced or cut) starts over.
    if (record.channel === "transcript" && record.file && !record.label?.startsWith("base:")) s.storedStarts.set(record.file.path, record.file.offset);
    if (record.channel === "transcript" && record.label === "file_reset") s.storedStarts.delete(rawRecordText(record) ?? "");
    if (record.channel === "input" && (record.label === "queued" || record.label === "terminal_queue" || record.label === "delivery")) {
      const text = rawRecordText(record);
      const data = text === undefined ? undefined : parseJson(text);
      const value = data?.ok && isJsonObject(data.value) ? data.value : undefined;
      if (typeof value?.input_id !== "string") return;
      if (record.label === "delivery") {
        const id = value.input_id;
        if (value.action === "unknown" && s.inferredSteers.has(id)) s.lapsedSteers.add(id);
        else s.lapsedSteers.delete(id);
        if (value.action === "steering" && value.inferred === true) s.inferredSteers.add(id);
        else s.inferredSteers.delete(id);
        return;
      }
      if (record.label === "terminal_queue") s.terminalRows.add(value.input_id);
      const command = isJsonObject(value.command) && typeof value.command.name === "string" ? (value.command as unknown as InputPlan["command"]) : undefined;
      const action = isJsonObject(value.action) && typeof value.action.id === "string" ? (value.action as unknown as InputPlan["action"]) : undefined;
      if (command || action) s.queuedPlans.set(value.input_id, command ? { kind: "command", command } : { kind: "action", action: action! });
    }
    if (record.channel === "transcript" && record.label === "imported") {
      const text = rawRecordText(record);
      const data = text === undefined ? undefined : parseJson(text);
      const path = data?.ok && isJsonObject(data.value) ? data.value.path : undefined;
      if (typeof path === "string" && !(path in s.cursors)) s.cursors[path] = { offset: 0 };
    }
  }

  #eventsRead(session: string, request: string, events: readonly EventEnvelope[]): void {
    const read = this.#takeRead(session, request);
    if (!read) return;
    const { pending, s } = read;
    if (pending.kind === "replay") {
      const client = this.#clients.get(pending.conn);
      const sub = client?.subs.get(s.id);
      if (client && sub) sub.catchUp.eventsRead(this.#catchUpIo(client, s, sub, pending.id, pending.terminal), request, events);
      return;
    }
    if (pending.kind === "fork_seed") {
      if (!events.some((event) => event.session === session && event.epoch === pending.cursor.epoch && event.seq === pending.cursor.seq))
        return pending.fail("the child fork history is missing from the store");
      return pending.launch();
    }
    if (pending.kind === "upgrade_events" && s.head) {
      const { saved } = pending;
      let expected = pending.from;
      for (const e of events) {
        if (e.session !== session || e.epoch !== pending.epoch || e.seq < pending.from || e.seq > pending.to) continue;
        if (e.seq !== expected) saved.incomplete = true;
        expected = e.seq + 1;
        if (e.event.type !== "session_updated" && e.event.type !== "input_updated") continue;
        const update = knownEvent(e.event);
        if (update?.type === "input_updated") {
          const { input } = update;
          if (inputFinal(input.state, input.retryable)) saved.inputs?.delete(input.id);
          else {
            saved.inputs ??= new Map();
            saved.inputs.set(input.id, input);
          }
          continue;
        }
        if (update?.type !== "session_updated") continue;
        for (const key of UPGRADE_FIELDS) {
          const value = update.patch[key];
          if (value !== undefined) Object.assign(saved, { [key]: value });
        }
      }
      if (expected <= pending.to) saved.incomplete = true;
      return this.#readUpgrade(s, s.head, saved, pending.to + 1);
    }
    if (pending.kind !== "hydrate_events") return;
    for (const envelope of events) {
      if (envelope.epoch !== pending.epoch || envelope.seq < pending.from || envelope.seq > pending.to) continue;
      // A hole in the stored events (an append that failed): replays from before it give a snapshot.
      if (envelope.seq > s.tl.seq + 1) s.lostSeq = envelope.seq - 1;
      s.tl.replay(envelope);
    }
    this.#hydrate(s, { events: pending.to + 1 });
  }

  #turnsRead(session: string, request: string, page: TurnPage): void {
    const read = this.#takeRead(session, request);
    if (!read) return;
    const { pending, s } = read;
    switch (pending.kind) {
      case "snapshot": {
        const client = this.#clients.get(pending.conn);
        const sub = client?.subs.get(s.id);
        if (client && sub) sub.catchUp.turnsRead(this.#catchUpIo(client, s, sub, pending.id, pending.terminal), request, page);
        return;
      }
      case "history":
        return this.#historyRead(s, pending, page);
      case "turn": {
        const result = turnFromPage(page, pending.turn);
        if (!result) return this.#replyError(pending.conn, pending.id, abpError("unknown_turn", `no turn ${pending.turn}`), s.id);
        return this.#reply(pending.conn, pending.id, result as unknown as JsonValue, s.id);
      }
      case "content_item": {
        const item = page.items.find((i) => i.id === pending.item);
        if (!item) return this.#replyError(pending.conn, pending.id, abpError("unknown_item", `no item ${pending.item}`), s.id);
        return this.#contentItem(s, pending, item);
      }
      case "fork_history":
        return pending.page(page);
      case "rebuild":
        return this.#rebuildRead(s, pending, page);
      default:
        return;
    }
  }

  #waitForHistory(s: S, reason: string): void {
    this.#startRecording(s, "hydrate", s.undecoded > 0 ? s.undecoded : (s.head?.raw_seq ?? s.rawSeq) + 1, reason);
  }

  #readFailed(session: string, request: string, reason: string, unavailable: boolean): void {
    const read = this.#takeRead(session, request);
    if (!read) return;
    const { pending, s } = read;
    if (pending.kind === "fork_history" || pending.kind === "fork_attachment" || pending.kind === "fork_seed") return pending.fail(reason);
    if (unavailable) {
      // The store cannot be reached for now: a session that loads records without decoding and tries again; a rebuild waits.
      if (pending.kind === "hydrate_raw" || pending.kind === "hydrate_events" || (pending.kind === "upgrade_events" && s.spec.reattach)) return this.#waitForHistory(s, reason);
      if (pending.kind === "redecode_raw") return this.#startRecording(s, "decode", pending.from, reason);
      if (pending.kind === "rebuild" && s.rebuilding) return this.#rebuildLater(s);
    }
    switch (pending.kind) {
      case "upgrade_events":
        // A later unreadable page could contain a delivery or cancellation.
        pending.saved.incomplete = true;
        if (s.head) this.#upgradeSummary(s, s.head, pending.saved);
        return;
      case "hydrate_raw":
        return this.#sessionLoadFailed(session, reason);
      case "hydrate_events": {
        // The stored events cannot be read, but the raw records could: decode them again into a new epoch (5.1).
        const head = s.head;
        if (!head) return this.#sessionLoadFailed(session, reason);
        this.#diagnostic({
          code: "events_unreadable",
          severity: "warning",
          session: s.id,
          message: `the stored events of epoch ${head.epoch} could not be read (${reason}); decoding the raw records again`,
          data: { epoch: head.epoch },
        });
        // A new epoch from the raw records: its events are numbered from the first, also while the session records.
        if (s.recording) s.recording.emitting = true;
        s.tl = new Timeline(s.opened, head.epoch, 0, s.tl.options);
        this.#beginEpoch(s, head.epoch + 1, "unreadable");
        this.#emitFullSession(s);
        s.recoverAfterRedecode = true;
        return this.#redecode(s);
      }
      case "redecode_raw":
      case "rebuild": {
        this.#error("store_failed", `rebuilding ${session}: ${reason}`, session);
        // The turns that were to go stay; what was decoded while the rebuild ran is not lost with it.
        const waiting = s.rebuilding?.pending ?? [];
        s.rebuilding = undefined;
        s.redecoding = false;
        if (s.phase !== "ready") this.#ready(s);
        for (const output of waiting) this.#applyDecode(s, output);
        return;
      }
      case "replay": {
        // Without the missed events the client starts over from a snapshot.
        const client = this.#clients.get(pending.conn);
        const sub = client?.subs.get(s.id);
        if (!client || !sub?.catchUp.failed(request)) return;
        return sub.catchUp.snapshot(this.#catchUpIo(client, s, sub, pending.id, pending.terminal), this.#snapshotPlan(client, pending.id, s, { reset: "unreadable", terminal: pending.terminal }));
      }
      case "snapshot":
      case "history":
      case "turn":
      case "content_item":
      case "content_raw":
        if (pending.kind === "snapshot") this.#clients.get(pending.conn)?.subs.get(s.id)?.catchUp.failed(request);
        return this.#replyError(pending.conn, pending.id, abpError("store_failed", reason, { retryable: true }), s.id);
      default:
        return;
    }
  }

  /**
   * A store append failed (the driver did not send what depended on it). An
   * event that is not stored must never reach a client, also not in a later
   * replay: subscribers are told the session lost events (`gap`) and take a
   * snapshot; replays from before it give a snapshot too.
   */
  #storeFailed(s: S, output: string, epoch: number | undefined, seq: number | undefined, reason: string, rows: readonly ProjectionRow[]): void {
    this.#diagnostic({ code: "store_failed", severity: "error", session: s.id, message: `${output} failed: ${reason}`, data: { output, ...(seq === undefined ? {} : { seq }) } });
    // Projection rows that were not stored are written again (a newer version written since needs nothing).
    let added = false;
    for (const row of rows) {
      if (row.epoch !== s.tl.epoch) continue;
      if (row.type === "store_item" && s.tl.items.get(row.item.id)?.rev !== row.item.rev) continue;
      s.unstored.set(rowKey(row), row);
      added = true;
    }
    // The next try, unless one is due already: a try that fails waits twice as long for the next.
    if (added && this.#nowMs >= s.unstoredRetryMs) {
      s.unstoredRetryMs = this.#nowMs + s.unstoredDelayMs;
      s.unstoredDelayMs = Math.min(s.unstoredDelayMs * 2, UNSTORED_RETRY_MAX_MS);
    }
    const lost = output === "store_event" ? (epoch === s.tl.epoch ? seq : undefined) : output === "begin_epoch" ? s.tl.seq : undefined;
    if (lost === undefined) return;
    s.lostSeq = Math.max(s.lostSeq ?? 0, lost);
    // Subscribers still catching up (a snapshot or a replay being read) are not reset: their catch-up starts over past the hole.
    this.#resetSubscribers(s, "gap", true);
  }

  // ------------------------------------------------------------------ epochs: rewind and re-decoding

  /** The decoder saw a rewind: the timeline from `to` on is gone. A new epoch starts from the projection without those turns. */
  #rewound(s: S, to: string): void {
    const turn = s.tl.turns.get(to);
    if (!turn) return this.#diagnostic({ code: "decode_failed", severity: "warning", session: s.id, message: `rewind to unknown turn ${to}` });
    s.rebuilding = { pending: [], reason: "rewound", turns: [], items: [], interactions: [], removeFrom: turn.pos, redecode: false };
    this.#rebuildPage(s, undefined);
  }

  #rebuildPage(s: S, beforePos: number | undefined): void {
    const request = this.#request({ kind: "rebuild", session: s.id, epoch: s.tl.epoch });
    this.#out.push({ type: "read_turns", session: s.id, request, epoch: s.tl.epoch, ...(beforePos === undefined ? {} : { before_pos: beforePos }), limit: this.#historyPage() });
  }

  #rebuildRead(s: S, pending: Extract<Pending, { kind: "rebuild" }>, page: TurnPage): void {
    const r = s.rebuilding;
    if (!r || pending.epoch !== s.tl.epoch) return;
    r.turns.unshift(...page.turns);
    r.items.push(...page.items);
    r.interactions.push(...page.interactions);
    const oldest = page.turns.reduce((min, t) => Math.min(min, t.pos), Number.POSITIVE_INFINITY);
    if (page.has_more_before && Number.isFinite(oldest)) return this.#rebuildPage(s, oldest);
    // Everything read: start the new epoch with what is kept.
    const keep = (pos: number) => r.removeFrom === undefined || pos < r.removeFrom;
    const turns = r.turns.filter((t) => keep(t.pos)).sort((a, b) => a.pos - b.pos);
    const kept = new Set(turns.map((t) => t.id));
    const items = r.items.filter((i) => kept.has(i.turn)).sort((a, b) => a.pos - b.pos);
    const interactions = r.interactions.filter((i) => kept.has(i.turn));
    const reason = r.reason;
    const inputs = s.tl.openInputs();
    s.rebuilding = undefined;
    this.#beginEpoch(s, s.tl.epoch + 1, reason);
    // Subscribers hear about the new epoch before any of its events.
    this.#resetSubscribers(s, reason);
    this.#emitFullSession(s);
    for (const turn of turns) {
      this.#emit(s, { type: "turn_started", turn });
      // The new epoch numbers them afresh (rev 1 again).
      for (const item of items.filter((i) => i.turn === turn.id)) this.#emit(s, { type: "item_added", item: { ...item, rev: 1 } });
      for (const interaction of interactions.filter((i) => i.turn === turn.id)) this.#emit(s, { type: "interaction_opened", interaction: { ...interaction, rev: 1 } });
    }
    for (const input of inputs) this.#emit(s, { type: "input_updated", input: { ...input, rev: 1 } });
    if (s.tl.session.state.turn !== undefined && !kept.has(s.tl.session.state.turn)) this.#setState(s, { turn: undefined });
    const queued = r.pending.splice(0);
    for (const output of queued) this.#applyDecode(s, output);
  }

  /** Decodes the stored raw records again, from the first, into the current (new) epoch. */
  #redecode(s: S): void {
    this.#resetSubscribers(s, s.epochReason ?? "epoch_changed");
    s.run = this.#runner(s.id, this.#makeDecoder(s.agent, s.facet, s.profile, s.decoderName));
    // The new epoch covers no raw record yet: a marker says so, in the writes that begin it.
    if (s.undecoded > 0) {
      s.undecoded = 1;
      this.#out.push({ type: "store_cursor", session: s.id, path: UNDECODED_CURSOR, cursor: { offset: 1 } });
    }
    this.#decodeStored(s, 1);
  }

  /**
   * Decodes stored raw records from `from` on, in order, into the current
   * epoch: all of them again for a new epoch, or those stored without being
   * decoded. Records stored meanwhile are not decoded as they come but here,
   * after the ones before them, up to the last one; then the session is
   * ready.
   */
  #decodeStored(s: S, from: number): void {
    s.redecoding = true;
    if (from <= s.rawSeq) {
      if (s.phase !== "recording") s.phase = "hydrating";
      const to = Math.min(s.rawSeq, from + this.#historyPage() - 1);
      const request = this.#request({ kind: "redecode_raw", session: s.id, from, to });
      this.#out.push({ type: "read_raw", session: s.id, request, from, to });
      return;
    }
    s.redecoding = false;
    s.catchUpFrom = undefined;
    s.head = undefined;
    if (s.recoverAfterRedecode) {
      s.recoverAfterRedecode = false;
      this.#recovered(s);
    }
    this.#endRecording(s);
    if (s.phase !== "ready") this.#ready(s);
  }

  /** Re-decoding: a client answer recorded as an `input` raw record settles its interaction again (with its `ext`). */
  #replayAnswer(s: S, record: RawRecord): void {
    const text = rawRecordText(record);
    const parsed = text === undefined ? undefined : parseJson(text);
    if (!parsed?.ok || !isJsonObject(parsed.value)) return;
    const data = parsed.value;
    const interaction = typeof data.interaction === "string" ? s.tl.interactions.get(data.interaction) : undefined;
    if (!interaction || !interactionOpen(interaction.state) || data.action !== "answered") return;
    const resolution = isJsonObject(data.resolution) ? (data.resolution as unknown as Resolution) : undefined;
    if (resolution) this.#updateInteraction(s, { ...interaction, state: "resolved", resolution });
  }

  #recordInterrupt(s: S, record: RawRecord): void {
    const raw = rawRecordText(record);
    const parsed = raw === undefined ? undefined : parseJson(raw);
    if (!parsed?.ok || !isJsonObject(parsed.value)) return;
    const turn = typeof parsed.value.turn === "string" ? s.tl.turns.get(parsed.value.turn) : s.tl.runningTurn();
    if (!turn || turn.interrupt) return;
    const ext = parsed.value.ext;
    this.#emit(s, { type: "turn_updated", turn: { ...turn, interrupt: { at: record.observed_at ?? this.#at(), ...(isJsonObject(ext) && { ext }) } } });
  }

  /** Re-decoding: metadata set by `session/create`, `session/fork` or `session/set_meta` (an `input` record labelled `meta`). */
  #replayMeta(s: S, record: RawRecord): void {
    const text = rawRecordText(record);
    const parsed = text === undefined ? undefined : parseJson(text);
    if (!parsed?.ok || !isJsonObject(parsed.value)) return;
    const raw = parsed.value.patch;
    if (!isJsonObject(raw)) return;
    const patch: SessionPatch = {};
    if (raw.origin !== undefined) {
      const origin = SessionOriginSchema.safeParse(raw.origin);
      if (origin.success) patch.origin = origin.data;
    }
    if (raw.title === null || typeof raw.title === "string") patch.title = raw.title;
    if (raw.title_source === null || typeof raw.title_source === "string") patch.title_source = raw.title_source as SessionPatch["title_source"];
    if (raw.archived_at === null || typeof raw.archived_at === "string") patch.archived_at = raw.archived_at;
    if (raw.close === null) patch.close = null;
    else if (raw.close !== undefined) {
      const close = OperationRequestSchema.safeParse(raw.close);
      if (close.success) patch.close = close.data;
    }
    if (raw.exit === null) patch.exit = null;
    else if (raw.exit !== undefined) {
      const exit = SessionExitSchema.safeParse(raw.exit);
      if (exit.success) patch.exit = exit.data;
    }
    if (isJsonObject(raw.ext)) {
      const ext = raw.ext as ExtPatch;
      const merged = mergeExt(s.tl.session.ext, ext);
      if (!jsonEqual(merged, s.tl.session.ext)) patch.ext = ext;
    }
    this.#patch(s, patch);
  }

  /** Tells every subscriber to subscribe again (they get nothing more until they do). */
  #resetSubscribers(s: S, reason: ResetReason, exceptCatchingUp = false): void {
    for (const client of this.#clients.values()) {
      const sub = client.subs.get(s.id);
      if (!sub || (exceptCatchingUp && sub.catchUp.waiting)) continue;
      sub.reset = true;
      sub.catchUp.end();
      this.#send(client.conn, notification("session/reset", { session: s.id, epoch: s.tl.epoch, reason }), s.id);
    }
  }

  // ------------------------------------------------------------------ interactions

  /** Where an interaction can be answered from now. */
  #answerable(s: S, interaction: Interaction): ("client" | "terminal")[] {
    const routes: ("client" | "terminal")[] = [];
    const capability = RESPOND_CAPABILITY[interaction.kind];
    const released = s.released.get(interaction.id) === interaction.occurrence;
    const held = [...s.held.values()].some((h) => h.hook.interaction === interaction.id && h.state === "open");
    if (capability && Object.hasOwn(s.tl.session.capabilities, capability) && !released && this.#withinCard(s, interaction)) {
      const groups = s.form === "terminal" ? (requirementGroups(s.agent.capabilities?.[capability]?.requires ?? [], s.form) ?? []) : [];
      const holdOnly = groups.length > 0 && groups.every((g) => g.some((r) => r.startsWith("hook_hold:")));
      if (!holdOnly || held) routes.push("client");
    }
    if (s.form === "terminal" && this.#mux.has(s.id)) routes.push("terminal");
    return routes;
  }

  /**
   * Whether a question fits what `interaction.question@1` declares: several
   * questions need `multi_question`, multiple choice `multi_select`, free
   * text (a text question, or "other" beside the options) `free_text`.
   * Others are answered at the terminal only (7.7).
   */
  #withinCard(s: S, interaction: Interaction): boolean {
    if (interaction.kind !== "question") return true;
    const params = (s.tl.session.capabilities["interaction.question@1"] ?? {}) as AnswerParams;
    const questions = interaction.questions ?? [];
    if (questions.length > 1 && params.multi_question !== true) return false;
    for (const q of questions) {
      if (q.mode === "multi" && params.multi_select !== true) return false;
      if ((q.mode !== "single" && q.mode !== "multi") || q.allow_other === true) {
        if (params.free_text !== true) return false;
      }
    }
    return true;
  }

  /** Emits a changed interaction with fresh answer routes. */
  #cancelInteraction(s: S, interaction: Interaction, cancel_reason?: Resolution["cancel_reason"]): void {
    this.#updateInteraction(s, { ...interaction, state: "cancelled", resolution: { outcome: "cancelled", cancel_reason, by: { route: "agent" }, default: true, at: this.#at() } });
  }

  #updateInteraction(s: S, interaction: Interaction): void {
    const next = { ...interaction, answerable: this.#answerable(s, interaction) };
    this.#emit(s, { type: "interaction_updated", interaction: next });
    if (!interactionOpen(next.state)) {
      // Settled elsewhere (the terminal, the agent): a held hook gets "no decision".
      for (const held of s.held.values()) {
        if (held.hook.interaction === next.id && (held.state === "open" || held.state === "answering")) this.#replyHook(s, held, { kind: "none" });
      }
      this.#markSummary(s);
    }
  }

  #refreshAnswerable(s: S, interaction: Interaction): void {
    const routes = this.#answerable(s, interaction);
    if (!jsonEqual(routes, interaction.answerable)) this.#updateInteraction(s, interaction);
  }

  /** An interaction from the decoder: the bridge owns `occurrence`, `rev` and `answerable`; ended ones never reopen. */
  #decodedInteraction(s: S, received: Interaction): void {
    const resolution = received.resolution;
    const decoded = s.tl.session.close && resolution?.outcome === "cancelled" && resolution.cancel_reason ? { ...received, resolution: { ...resolution, cancel_reason: "session_closed" } } : received;
    const known = s.tl.interactions.get(decoded.id);
    if (!known) {
      const interaction: Interaction = { ...decoded, occurrence: s.tl.nextOccurrence(decoded.id), state: decoded.state ?? "pending" };
      // A hook this bridge holds that the decoder turned into this interaction.
      for (const held of s.held.values()) {
        if (held.hook.interaction === undefined && held.state === "open" && (decoded.source.records ?? []).includes(held.rawSeq)) {
          (held.hook as { interaction?: string }).interaction = decoded.id;
        }
      }
      this.#emit(s, { type: "interaction_opened", interaction: { ...interaction, answerable: this.#answerable(s, interaction) } });
      if (interactionOpen(interaction.state)) this.#setState(s, { activity: "waiting", waiting_on: interaction.kind });
      this.#markSummary(s);
      return;
    }
    if (!interactionOpen(known.state)) {
      // Over already: only the agent's own record may correct the resolution (never back to pending).
      if (interactionOpen(decoded.state) || !decoded.resolution || !known.resolution) return;
      if (decoded.resolution.outcome === known.resolution.outcome && decoded.resolution.option === known.resolution.option) return;
      const resolution: Resolution = { ...decoded.resolution, ...(known.resolution.ext ? { ext: known.resolution.ext } : {}) };
      return this.#updateInteraction(s, { ...known, state: decoded.state, resolution });
    }
    const optionsChanged = !jsonEqual(
      known.options.map((o) => o.id),
      decoded.options.map((o) => o.id),
    );
    const inFlight = known.state === "resolving" && interactionOpen(decoded.state);
    const next: Interaction = {
      ...decoded,
      ...(inFlight ? { state: "resolving" as const } : {}),
      occurrence: optionsChanged && !inFlight ? s.tl.nextOccurrence(decoded.id) : known.occurrence,
      rev: known.rev,
      ...(decoded.resolution && known.resolution?.ext ? { resolution: { ...decoded.resolution, ext: known.resolution.ext } } : {}),
    };
    if (jsonEqual({ ...next, answerable: known.answerable }, known)) return;
    this.#updateInteraction(s, next);
    if (!interactionOpen(next.state)) this.#afterInteraction(s);
  }

  #afterInteraction(s: S): void {
    if (s.tl.session.state.activity !== "waiting" || s.tl.openInteractions().length > 0) return;
    // Dismissing a startup card says nothing about whether the terminal takes input yet.
    this.#setState(s, { activity: s.startupDeadline === undefined ? "working" : "unknown" });
  }

  // ------------------------------------------------------------------ held hooks

  #replyHook(s: S | undefined, held: Held, decision: HookDecision): void {
    if (held.state === "answered" || held.state === "closed") return;
    held.state = decision.kind === "none" ? "closed" : "answered";
    const hooks = s ? this.#terminal(s)?.sources.hooks : undefined;
    let reply: { status: number; body?: JsonValue } = { status: 200 };
    if (decision.kind !== "none" || hooks?.reply) {
      try {
        reply = hooks?.reply?.(held.hook, decision) ?? reply;
      } catch (error) {
        if (s) this.#adapterFailed(s, error);
      }
    }
    this.#hookResponse(held.hook.id, reply.status, reply.body);
    if (s && decision.kind === "none" && held.hook.interaction) {
      const interaction = s.tl.interactions.get(held.hook.interaction);
      // The answer route changed: a new occurrence, answered from the screen or the terminal now.
      if (interaction && interactionOpen(interaction.state)) {
        this.#updateInteraction(s, { ...interaction, state: "pending", occurrence: s.tl.nextOccurrence(interaction.id) });
      }
    }
  }

  #hookResponse(hookId: string, status: number, body?: JsonValue): void {
    this.#out.push({
      type: "hook_response",
      hook_id: hookId,
      status,
      headers: body === undefined ? {} : { "content-type": "application/json" },
      body: body === undefined ? new Uint8Array() : utf8Encode(JSON.stringify(body)),
    });
  }

  // ------------------------------------------------------------------ inputs

  /** A receipt for an input. */
  #receipt(input: PendingInput, replayed: boolean): InputReceipt {
    return { input_id: input.id, state: input.state, ...(input.item === undefined ? {} : { item: input.item }), replayed, ...(input.ext ? { ext: input.ext } : {}) };
  }

  /** Changes a pending input and emits it. */
  #setInput(s: S, id: string, change: Partial<PendingInput>, draft = false): PendingInput | undefined {
    const input = s.tl.inputs.get(id);
    if (!input) return undefined;
    const next: PendingInput = { ...input, ...change, updated_at: this.#at() };
    if (next.state !== "queued") delete next.position;
    if ((next.state !== "queued" && next.state !== "sending") || !next.native) delete next.native;
    if (next.state !== "failed") delete next.retryable;
    if (next.state !== "failed" && next.state !== "unknown" && change.error === undefined) delete next.error;
    this.#emit(s, { type: "input_updated", input: next });
    const autoReleased = change.error?.name === "timed_out" && s.deliveryDeadlines.get(id)?.stage === "verified";
    if (next.state === "unknown" && s.inferredSteers.has(id)) s.lapsedSteers.add(id);
    else if (next.state !== "unknown") s.lapsedSteers.delete(id);
    if (next.state !== "sending") {
      s.deliveryDeadlines.delete(id);
      s.inferredSteers.delete(id);
    }
    // Start or cancel the decoder's late match window at the same point on replay.
    if ((input.state === "sending" && next.state === "unknown") || ((input.state === "unknown" || input.native) && next.state === "cancelled")) {
      this.#appendRaw(
        s,
        "input",
        { text: JSON.stringify({ kind: "delivery", input_id: id, action: next.state, ...(autoReleased && { auto_released: true }), ...(draft && { draft }) }) },
        { label: "delivery" },
      );
    }
    if (next.state === "delivered" || next.state === "failed" || next.state === "cancelled") {
      s.inputPlans.delete(id);
      s.terminalRows.delete(id);
      s.queuedPlans.delete(id);
    }
    return s.tl.inputs.get(id);
  }

  /** Re-numbers the queue after a change. */
  #renumber(s: S): void {
    s.queue = s.queue.filter((id) => s.tl.inputs.get(id)?.state === "queued");
    s.queue.forEach((id, i) => {
      const input = s.tl.inputs.get(id)!;
      if (input.position !== i + 1) this.#setInput(s, id, { position: i + 1 });
    });
  }

  #pauseQueue(s: S, reason: string, inputId?: string): void {
    const paused = s.tl.session.queue_paused;
    if (paused?.input_id !== undefined || (paused?.reason === reason && inputId === undefined)) return;
    this.#patch(s, { queue_paused: { reason, ...(inputId === undefined ? {} : { input_id: inputId }) } });
  }

  #lostWrite(s: S, input: PendingInput, error: { name: string; message: string }): void {
    // A promotion may already have reached the agent. Only unsent rows can be resumed.
    if (input.native) this.#setInput(s, input.id, { state: "unknown", error });
    else this.#inputError(s, input.id, s.inputPlans.get(input.id)?.staging ? "failed" : "unknown", error);
  }

  #inputError(s: S, id: string, state: "unknown" | "failed", error: { name: string; message: string }): void {
    const retryable = state === "failed" && s.inputPlans.get(id)?.kind === "prompt" && s.tl.session.queue_paused?.input_id === undefined;
    this.#setInput(s, id, { state, error, ...(retryable ? { retryable: true } : {}) });
    this.#pauseQueue(s, state === "failed" ? "send_failed" : "delivery_unknown", retryable || state === "unknown" ? id : undefined);
  }

  #sendPaused(s: S): boolean {
    const reason = s.tl.session.queue_paused?.reason;
    return reason === "send_failed" || reason === "delivery_unknown";
  }

  #resumeQueue(s: S, retry: CommandParams<"input/resume">["retry"]): void {
    const pausedId = s.tl.session.queue_paused?.input_id;
    const input = pausedId === undefined ? undefined : s.tl.inputs.get(pausedId);
    if (retry) {
      if (input?.id !== retry.input_id || input.rev !== retry.expected_rev) throw abpError("stale_request", "the paused input changed");
      if (input.state === "failed" && input.retryable) {
        this.#require(s, "session.prompt@1");
        this.#checkParts(s, input.parts);
        s.inputPlans.set(input.id, this.#storedPlan(s, input));
        s.queue.unshift(input.id);
        this.#setInput(s, input.id, { state: "queued", position: 1 });
        this.#renumber(s);
      } else if (input.state !== "unknown") throw abpError("input_not_editable", "the input cannot be retried");
      // An uncertain terminal write is never repeated. Keep tracking a late confirmation.
    } else if (input?.retryable) {
      this.#setInput(s, input.id, { state: "cancelled" });
    }
    this.#patch(s, { queue_paused: null });
    this.#advanceQueue(s);
  }

  /** Whether the agent is free for the next queued input: nothing running, and nothing else in the way. */
  #canSend(s: S): boolean {
    return s.screenState?.input?.empty !== false && s.runs.length === 0 && !this.#mux.localActive(s.id, this.#nowMs) && this.#canSendIgnoringRuns(s);
  }

  #queueCard(s: S): QueueParams | undefined {
    return s.tl.session.capabilities["session.queue@1"] as QueueParams | undefined;
  }

  #composerFree(s: S, allowWritten = false): boolean {
    return (
      s.promptFrame !== "waiting" &&
      s.phase === "ready" &&
      !s.launching &&
      !s.rebuilding &&
      s.startupDeadline === undefined &&
      s.tl.session.state.presence === "live" &&
      !s.runs.length &&
      !s.tl.openInteractions().length &&
      !s.screenState?.blocker &&
      !s.screenState?.dialog &&
      s.screenState?.input?.ready === true &&
      s.screenState.input.empty === true &&
      !this.#mux.localActive(s.id, this.#nowMs) &&
      !s.tl.openInputs().some((i) => i.state === "sending" && !i.native && (!allowWritten || s.inputPlans.get(i.id)?.staging))
    );
  }

  #nativeRows(s: S): PendingInput[] {
    return s.queue.flatMap((id) => {
      const i = s.tl.inputs.get(id);
      return i?.native && i.state === "queued" ? [i] : [];
    });
  }

  #native(s: S, id: string, evidence: "native" | "missing" | "steering", index?: number): void {
    const input = s.tl.inputs.get(id);
    const back = input?.state === "unknown" && s.lapsedSteers.has(id) && evidence !== "missing";
    if (!input || !(back || input.state === "sending" || (input.native && input.state === "queued"))) return;
    const steer = evidence !== "native";
    const unchanged = input.native && (input.state === "sending") === steer;
    // A lingering preview cannot undo a promotion key or a row seen in the steering area.
    if (input.native && input.state === "sending" && !s.inferredSteers.has(id)) return;
    if (unchanged && evidence !== "steering") return;
    const action = steer ? "steering" : "native";
    const inferred = evidence === "missing";
    if (inferred) s.inferredSteers.add(id);
    else s.inferredSteers.delete(id);
    this.#appendRaw(s, "input", { text: JSON.stringify({ kind: "delivery", input_id: id, action, ...(inferred && { inferred }) }) }, { label: "delivery" });
    // Confirmation changes what a later redraw can do, without renewing a delivery deadline.
    if (unchanged) return;
    s.deliveryDeadlines.delete(id);
    if (steer) {
      this.#setInput(s, id, { state: "sending", native: true });
      this.#awaitDelivery(s, id, "taken");
    } else {
      const at = index ?? this.#nativeRows(s).length;
      s.queue.splice(at, 0, id);
      this.#setInput(s, id, { state: "queued", native: true, position: at + 1 });
    }
    this.#renumber(s);
  }

  /** A group shortcut also promotes rows missing from the latest preview. A single-row shortcut only affects its target. */
  #confirmPromotion(s: S, target: string): void {
    const all = this.#queueCard(s)?.recall === "all";
    for (const row of s.tl.openInputs()) {
      if (row.id === target || (all && row.native && (row.state === "queued" || s.inferredSteers.has(row.id)))) this.#native(s, row.id, "steering");
    }
  }

  #releaseNative(s: S, input: PendingInput): void {
    this.#appendRaw(s, "input", { text: JSON.stringify({ kind: "delivery", input_id: input.id, action: "cancelled" }) }, { label: "delivery" });
    if (!s.queue.includes(input.id)) s.queue.push(input.id);
    this.#setInput(s, input.id, { native: false, state: "queued", position: s.queue.indexOf(input.id) + 1 });
    s.inputPlans.set(input.id, this.#storedPlan(s, { ...input, kind: "prompt" }));
  }

  #rowText(s: S, input: PendingInput): string {
    return s.inputPlans.get(input.id)?.text ?? inputText(input.parts);
  }

  #rowMatches(s: S, input: PendingInput, text: string): boolean {
    const own = this.#rowText(s, input);
    // A row typed at the terminal is known only as the preview first showed it, perhaps cut off.
    if (s.terminalRows.has(input.id) && own.endsWith("…") && queueTextMatches(own, text)) return true;
    return queueTextMatches(text, own) || (input.parts.some((part) => part.type === "image") && queueTextMatches(text, inputText(input.parts)));
  }

  #terminalRow(s: S, text: string, index: number, kind: "prompt" | "steer"): string {
    const id = `terminal-${s.rawSeq}-${index}`;
    if (!s.tl.inputs.has(id)) {
      const at = this.#at();
      const parts: InputPart[] = [{ type: "text", text }];
      this.#emit(s, { type: "input_updated", input: { id, parts, kind, state: "sending", created_at: at, updated_at: at, rev: 1 } });
      s.terminalRows.add(id);
      s.inputPlans.set(id, { text, parts, kind });
      this.#appendRaw(s, "input", { text: JSON.stringify({ kind: "terminal_queue", input_id: id, text }) }, { label: "terminal_queue" });
    }
    return id;
  }

  /** Attribute each visible row once. A redraw can lag the transcript. */
  #observeQueue(s: S, recalled: readonly PendingInput[] = []): void {
    const screen = s.screenState;
    if (!this.#queueCard(s)?.recall || !screen?.input?.ready || screen.dialog || screen.blocker || s.editingQueue || s.rebuilding) return;
    const rows = screen.queue?.rows ?? [];
    const run = s.runs[0];
    const draft = run?.writePhase === "draft" ? run.input : undefined;
    // An older timed-out submit can still surface in either preview area.
    // When ownership is ambiguous keep the current write's deadline intact.
    const uncertain = s.tl.openInputs().filter((i) => i.state === "unknown");
    const canClaim = (input: PendingInput, text: string) => {
      if (input.id === draft) return false;
      if (!uncertain.length || s.deliveryDeadlines.get(input.id)?.stage !== "verified") return true;
      return this.#rowMatches(s, input, text) && !uncertain.some((old) => this.#rowText(s, old) !== this.#rowText(s, input) && this.#rowMatches(s, old, text));
    };
    const previous = s.visibleQueue ?? [];
    const allowLocal = s.localQueueInput || (s.spec.reattach !== undefined && s.visibleQueue === undefined);
    if (screen.input.empty) delete s.localQueueInput;
    const native = this.#nativeRows(s);
    const lapsed = s.tl.openInputs().filter((i) => s.lapsedSteers.has(i.id));
    const clipped = screen.queue?.clipped === true;
    const used = new Set<string>();
    const visible: { id: string; text: string }[] = [];
    let insertAt = 0;
    for (const [index, text] of rows.entries()) {
      const old = previous[index];
      const same = old && old.text === text && !used.has(old.id) && (previous.length === rows.length || s.tl.inputs.get(old.id)?.state === "queued");
      const match = native.find((i) => !used.has(i.id) && this.#rowMatches(s, i, text));
      let id = same ? old.id : match?.id;
      const back = id ? undefined : lapsed.find((i) => !used.has(i.id) && this.#rowMatches(s, i, text));
      if (back) {
        id = back.id;
        this.#native(s, id, "native", insertAt);
      }
      if (!id) {
        const writes = s.tl.openInputs().filter((i) => !used.has(i.id) && i.state === "sending" && canClaim(i, text));
        const sent = writes.find((i) => this.#rowMatches(s, i, text)) ?? (!allowLocal ? writes.find((i) => !i.native && s.deliveryDeadlines.has(i.id)) : undefined);
        if (!sent && !allowLocal) {
          const hidden = native.find((i) => !used.has(i.id) && !rows.slice(index + 1).some((row) => this.#rowMatches(s, i, row)));
          if (!hidden) continue;
          id = hidden.id;
        } else {
          id = sent?.id ?? this.#terminalRow(s, text, index, "prompt");
          this.#native(s, id, "native", insertAt);
        }
      }
      // Missing rows remain until both areas have been matched. The last queued row's
      // one-based position is the next insertion index. Promoted previews have no position.
      insertAt = s.tl.inputs.get(id)?.position ?? insertAt;
      used.add(id);
      visible.push({ id, text });
    }
    s.visibleQueue = visible;
    const steering = screen.queue?.steering ?? [];
    s.visibleSteering = steering.flatMap((text, index) => {
      const old = s.visibleSteering?.[index];
      const same = old && old.text === text && !used.has(old.id) && (s.visibleSteering?.length === steering.length || s.tl.inputs.get(old.id)?.state === "sending");
      // The first screen after reattaching may already show a promotion.
      const matches = (i: PendingInput) => !used.has(i.id) && this.#rowMatches(s, i, text);
      const open = s.tl.openInputs().filter((i) => canClaim(i, text));
      const match = open.find((i) => i.state === "sending" && matches(i)) ?? open.find((i) => i.native && i.state === "queued" && matches(i)) ?? lapsed.find(matches);
      const write = match ?? (!allowLocal ? open.find((i) => i.state === "sending" && !i.native && !used.has(i.id) && s.deliveryDeadlines.has(i.id)) : undefined);
      if (!same && !write && !allowLocal) return [];
      const id = same ? old.id : (write?.id ?? this.#terminalRow(s, text, index, "steer"));
      this.#native(s, id, "steering");
      used.add(id);
      return [{ id, text }];
    });
    const hidden = new Set<string>();
    if (clipped) {
      const last = Math.max(-1, ...visible.map((row) => s.queue.indexOf(row.id)));
      for (const i of native) if (!used.has(i.id) && s.queue.indexOf(i.id) > last) hidden.add(i.id);
      // A prompt the composer let go of joins the end of a queue that has no room to show it.
      const sent = visible.length > 0 && screen.input.empty ? s.tl.openInputs().find((i) => this.#joinedUnseen(s, i, used)) : undefined;
      if (sent) {
        this.#native(s, sent.id, "native");
        hidden.add(sent.id);
      }
    }
    const before = s.hiddenQueue;
    s.hiddenQueue = hidden;
    // Only infer a promotion after accounting for both visible areas.
    const missing = native.filter((i) => !used.has(i.id) && !hidden.has(i.id) && (before?.has(i.id) || previous.some((row) => row.id === i.id)));
    if (missing.length) {
      const matched = queueDraftMatches(screen.input, missing.map((i) => this.#rowText(s, i)).join("\n"), "observe");
      // A recall began with an empty composer. Even an unreadable new draft
      // accounts for the vanished targets, but cannot be cleared or returned.
      for (const i of missing) {
        const inDraft = screen.input.empty === false && recalled.some((row) => row.id === i.id) && !steering.some((text) => this.#rowMatches(s, i, text));
        if (matched || inDraft) this.#setInput(s, i.id, { state: "cancelled" }, true);
        else this.#native(s, i.id, "missing");
      }
      this.#renumber(s);
    }
    for (const i of s.tl.openInputs()) {
      if (!i.native) continue;
      if (used.has(i.id) || s.hiddenQueue?.has(i.id)) s.deliveryDeadlines.delete(i.id);
      else if (i.state === "sending" && !s.deliveryDeadlines.has(i.id)) this.#awaitDelivery(s, i.id, "taken");
    }
  }

  #joinedUnseen(s: S, input: PendingInput, used: ReadonlySet<string>): boolean {
    return input.state === "sending" && !input.native && !used.has(input.id) && s.inputPlans.get(input.id)?.kind === "prompt" && s.deliveryDeadlines.has(input.id);
  }

  #withdraw(s: S, rows: PendingInput[], returned: boolean): PendingInput[] {
    const withdrawn: PendingInput[] = [];
    for (const row of rows) {
      if (s.tl.inputs.get(row.id)?.state !== "queued") continue;
      const changed = this.#setInput(s, row.id, { state: "cancelled", ...(returned ? { returned: true } : {}) });
      if (changed) withdrawn.push(changed);
    }
    this.#renumber(s);
    return withdrawn;
  }

  #editContent(s: S, rows: PendingInput[]) {
    const images = rows.flatMap((i) => i.parts).filter((p) => p.type === "image").length;
    return { texts: rows.map((i) => this.#rowText(s, i)), ...(images && { images, plain: rows.map((i) => inputText(i.parts)) }) };
  }

  /** A native edit can span redraws. A matching line from history is no longer ours once delivery wins. */
  #guardEdit(s: S, rows: PendingInput[], strategy: InputStrategy): InputStrategy {
    return {
      step: (obs) => {
        if (rows.some((row) => s.tl.inputs.get(row.id)?.state !== "queued") || obs.local_active)
          return { type: "abort", abort: { reason: "input_not_editable", message: "the queue changed during recall" } };
        return strategy.step(obs);
      },
    };
  }

  #editNative(conn: string, id: RequestId, s: S, inputId: string, action: "cancel" | "promote", all: boolean): void {
    const rows = this.#nativeRows(s);
    const group = this.#queueCard(s)?.recall === "all";
    const targets = group ? rows : rows.slice(-1);
    const factory = s.facet.input.editQueue;
    if (!factory || rows.at(-1)?.id !== inputId || (!all && targets.length !== 1)) throw abpError("input_not_editable", "the agent can only edit the last message or the entire queue together");
    if (!this.#composerFree(s) || s.editingQueue || s.visibleQueue?.at(-1)?.id !== inputId || s.visibleQueue.length !== rows.length)
      throw abpError("input_not_editable", "the terminal queue has changed or is not editable");
    if (rows.some((row, index) => s.visibleQueue?.[index]?.id !== row.id)) throw abpError("input_not_editable", "the terminal queue order changed");
    if (action === "promote") this.#require(s, "session.steering@1");
    const strategy = this.#plan(s, "input", () => factory(this.#inputContext(s), { action, ...this.#editContent(s, targets) }));
    s.editingQueue = true;
    this.#enqueueRun(
      s,
      this.#newRun("prompt", this.#guardEdit(s, targets, strategy), { kind: action }, (step, run) => {
        delete s.editingQueue;
        if (step.type !== "done" || !targets.some((i) => s.tl.inputs.get(i.id)?.state === "queued")) {
          this.#replyError(conn, id, abpError("input_not_editable", "the requested message was no longer queued"), s.id);
        } else if (action === "promote") {
          if (step.queue !== "queued") this.#confirmPromotion(s, inputId);
          this.#reply(conn, id, {}, s.id);
        } else {
          this.#reply(conn, id, { returned: this.#withdraw(s, targets, false) } as unknown as JsonValue, s.id);
        }
        // Promotion can also recall into the composer before submitting.
        this.#observeQueue(s, step.type === "abort" && run.wrote ? targets : []);
      }),
    );
  }

  #advanceQueue(s: S): void {
    if (s.phase === "ready" && !s.rebuilding && !s.editingQueue && s.tl.session.state.activity === "idle" && !s.screenState?.busy && s.visibleQueue?.length === 0 && !s.visibleSteering?.length) {
      for (const row of s.tl.openInputs()) if (row.native && s.terminalRows.has(row.id) && row.state === "sending") this.#setInput(s, row.id, { state: "cancelled" });
    }
    if (s.phase !== "ready" || s.tl.session.queue_paused || s.queue.length === 0 || s.rebuilding || s.editingQueue) return;
    const id = s.queue.find((id) => !s.tl.inputs.get(id)?.native);
    if (!id) return;
    const plan = s.inputPlans.get(id);
    if (!plan) return;
    const working = s.tl.session.state.activity === "working";
    if (working && this.#queueCard(s)?.recall && (plan.kind === "prompt" || plan.kind === "steer")) {
      if (!this.#composerFree(s)) return;
      plan.queue = plan.kind === "prompt";
    } else if (!this.#canSend(s) || s.queue[0] !== id) return;
    else if (plan.kind === "steer") plan.kind = "prompt";
    s.queue.splice(s.queue.indexOf(id), 1);
    this.#renumber(s);
    this.#startSending(s, id);
  }

  /**
   * Accepts an input (prompt, steer, command, action that types): replays a
   * repeated `input_id`, refuses or queues while the agent is busy, else
   * starts typing it. The answer goes out once the input is stored.
   */
  #acceptInput(
    conn: string,
    id: RequestId,
    s: S,
    request: {
      kind: "prompt" | "steer" | "command" | "action";
      input_id: string;
      parts: InputPart[];
      ext?: Ext;
      when_busy?: "queue" | "reject" | "steer";
      turn?: string;
      command?: { name: string; args?: string };
      action?: { id: string; params?: Record<string, string> };
      expected_run?: string;
    },
    replyShape: (receipt: InputReceipt) => JsonValue = (r) => r as unknown as JsonValue,
  ): void {
    const text = request.kind === "command" ? `/${request.command!.name}${request.command!.args ? ` ${request.command!.args}` : ""}` : this.#inputText(s, request.parts);
    const parts: InputPart[] = request.kind === "command" ? [{ type: "text", text }] : request.parts;
    const immediate = request.when_busy === "steer";
    const existing = s.tl.inputs.get(request.input_id);
    if (existing) {
      const plan = s.inputPlans.get(request.input_id);
      const same =
        plan && !immediate
          ? jsonEqual([plan.kind, plan.parts, plan.command ?? null, plan.action ?? null], [request.kind, parts, request.command ?? null, request.action ?? null])
          : jsonEqual(existing.parts, parts);
      if (!same) throw abpError("idempotency_mismatch", `input ${request.input_id} was sent before with other content`, { current: this.#receipt(existing, true) as unknown as JsonValue });
      return this.#reply(conn, id, replyShape(this.#receipt(existing, true)), s.id);
    }
    this.#checkSize(parts, request.ext);
    if (request.expected_run !== undefined && request.expected_run !== s.tl.session.run?.id) throw abpError("stale_request", "the agent process changed");
    this.#checkParts(s, parts);
    const state = s.tl.session.state;
    const nativeQueue = this.#queueCard(s)?.recall;
    const pendingWrite = !!nativeQueue && s.tl.openInputs().some((i) => i.state === "sending" && !i.native);
    const heldRows = s.queue.filter((id) => !s.tl.inputs.get(id)?.native);
    const barrier = heldRows.some((id) => !["prompt", "steer"].includes(s.inputPlans.get(id)?.kind ?? ""));
    if (immediate && state.activity === "working" && this.#composerFree(s, true) && !this.#sendPaused(s) && !barrier && s.tl.session.capabilities["session.steering@1"]) request.kind = "steer";
    const waitForDraft = Object.hasOwn(s.tl.session.capabilities, "session.queue@1") && s.screenState?.input?.empty === false;
    const held = s.startupDeadline !== undefined || this.#sendPaused(s);
    if (held && request.kind === "steer") throw abpError("not_idle", "the queue is waiting for an earlier input");
    const blocked = !!(s.promptFrame === "waiting" || s.screenState?.dialog || s.screenState?.blocker || s.tl.openInteractions().length || this.#mux.localActive(s.id, this.#nowMs) || s.runs.length);
    const busy = held || waitForDraft || blocked || this.#busy(state) || [...s.tl.inputs.values()].some((i) => i.state === "sending" && !i.native);
    if (request.kind === "steer" && (waitForDraft || blocked || barrier)) throw abpError("not_idle", "the terminal is not available");
    let queued = request.kind === "steer" && !!nativeQueue && (pendingWrite || heldRows.length > 0);
    if (queued && s.queue.length >= this.#cfg("queue_max", 10)) throw abpError("queue_full", "the input queue is full");
    if (request.kind !== "steer") {
      if (busy || (s.queue.length > 0 && !s.tl.session.queue_paused) || !this.#canSendIgnoringRuns(s)) {
        const canQueue = Object.hasOwn(s.tl.session.capabilities, "session.queue@1") || state.presence === "starting";
        const whenBusy = request.when_busy ?? (canQueue ? "queue" : "reject");
        if (whenBusy === "reject" && busy) throw abpError("not_idle", "the agent is busy", { current: state as unknown as JsonValue });
        if (busy || s.queue.length > 0 || state.presence !== "live") {
          if (!canQueue) throw abpError("not_idle", "the agent is busy", { current: state as unknown as JsonValue });
          if (s.queue.length >= this.#cfg("queue_max", 10)) throw abpError("queue_full", "the input queue is full");
          queued = true;
        }
      }
    }
    const at = this.#at();
    const input: PendingInput = {
      id: request.input_id,
      rev: 1,
      kind: request.kind === "steer" ? "steer" : "prompt",
      parts,
      state: queued ? "queued" : "sending",
      ...(queued ? { position: s.queue.length + 1 } : {}),
      created_at: at,
      updated_at: at,
      ...(request.ext ? { ext: request.ext } : {}),
    };
    s.inputPlans.set(input.id, {
      kind: request.kind,
      parts,
      text,
      ...(request.command ? { command: request.command } : {}),
      ...(request.action ? { action: request.action } : {}),
      ...(request.turn === undefined ? {} : { turn: request.turn }),
    });
    this.#emit(s, { type: "input_updated", input });
    if (queued) s.queue.push(input.id);
    // A queued command or action outlives a restart only if what it runs is stored; a prompt's parts say it all.
    if (queued && (request.kind === "command" || request.kind === "action")) {
      const what = request.kind === "command" ? { command: request.command! } : { action: request.action! };
      s.queuedPlans.set(input.id, { kind: request.kind, ...what });
      this.#appendRaw(s, "input", { text: JSON.stringify({ kind: "queued", input_id: input.id, ...what }) }, { label: "queued" });
    }
    const receipt = this.#receipt(s.tl.inputs.get(input.id)!, false);
    if (immediate && queued && request.kind !== "steer") receipt.now_refused = { name: "not_idle", message: "the terminal is not available for steering" };
    this.#reply(conn, id, replyShape(receipt), s.id);
    if (!queued) this.#startSending(s, input.id, true);
    else this.#advanceQueue(s);
  }

  /** Free except for a step machine still finishing (a prompt may follow right after). */
  #canSendIgnoringRuns(s: S): boolean {
    const state = s.tl.session.state;
    if (s.launching || state.presence !== "live" || s.startupDeadline !== undefined || s.promptFrame === "waiting") return false;
    if (s.screenState?.dialog || s.screenState?.blocker || s.tl.openInteractions().length > 0) return false;
    if ([...s.tl.inputs.values()].some((i) => i.state === "sending")) return false;
    return state.activity === "idle" || (state.activity === "unknown" && s.screenState?.input?.ready === true);
  }

  /** File references and attachments need their cards; attachments stay within `input.attachments@1`'s parameters. */
  #checkParts(s: S, parts: readonly InputPart[]): void {
    const attachments = parts.filter((p) => p.type === "image" || p.type === "attachment");
    for (const part of parts) {
      if ((part.type === "image" || part.type === "attachment") && !Object.hasOwn(s.tl.session.capabilities, "input.attachments@1")) {
        throw abpError("capability_missing", "attachments need input.attachments@1", { capability: "input.attachments@1" });
      }
      if (part.type === "file" && !Object.hasOwn(s.tl.session.capabilities, "input.mentions@1")) {
        throw abpError("capability_missing", "file references need input.mentions@1", { capability: "input.mentions@1" });
      }
    }
    if (attachments.length === 0) return;
    const limits = s.tl.session.capabilities["input.attachments@1"] as AttachmentParams | undefined;
    if (limits?.images === false && attachments.some((p) => p.type === "image")) throw invalidParams("this session takes no images");
    if (limits?.files === false && attachments.some((p) => p.type === "attachment")) throw invalidParams("this session takes no file attachments");
    if (limits?.max_count !== undefined && attachments.length > limits.max_count) throw invalidParams(`at most ${limits.max_count} attachments per input`);
    for (const part of attachments) {
      if (part.type === "image" && limits?.image_formats !== undefined && !limits.image_formats.includes(part.mime)) {
        throw invalidParams(`image format ${part.mime} is not accepted by this session`);
      }
      if (part.type === "attachment" && limits?.file_formats !== undefined && (part.mime === undefined || !limits.file_formats.includes(part.mime))) {
        throw invalidParams(`file format ${part.mime ?? "unknown"} is not accepted by this session`);
      }
    }
  }

  /** Size limit in bytes for a staged attachment `ref`, from `input.attachments@1` (`image_max_bytes` / `file_max_bytes`, falling back to `max_bytes`). */
  #attachmentLimit(s: S, parts: readonly InputPart[], ref: string): number | undefined {
    const limits = s.tl.session.capabilities["input.attachments@1"] as AttachmentParams | undefined;
    if (!limits) return undefined;
    let limit: number | undefined;
    for (const part of parts) {
      if ((part.type !== "image" && part.type !== "attachment") || part.ref !== ref) continue;
      const own = part.type === "image" ? (limits.image_max_bytes ?? limits.max_bytes) : (limits.file_max_bytes ?? limits.max_bytes);
      if (own !== undefined) limit = limit === undefined ? own : Math.min(limit, own);
    }
    return limit;
  }

  /** An input's text the adapter's way: file references and the attachments staged so far written into it. */
  #inputText(s: S, parts: readonly InputPart[]): string {
    const staged: Record<string, string> = {};
    for (const part of parts) {
      if (part.type !== "image" && part.type !== "attachment") continue;
      const path = s.staged.get(part.ref);
      if (typeof path === "string") staged[part.ref] = path;
    }
    try {
      return composeInputText(parts, staged, s.facet.references);
    } catch (error) {
      this.#adapterFailed(s, error);
      return composeInputText(parts, staged);
    }
  }

  #checkSize(parts: readonly InputPart[], ext: Ext | undefined): void {
    const bytes = utf8Encode(JSON.stringify(parts)).length;
    if (bytes > this.#cfg("max_input_bytes", 256 * 1024)) throw invalidParams(`the input is larger than max_input_bytes`);
    this.#checkExt(ext);
  }

  /** `ext` fits in `max_ext_bytes`. */
  #checkExt(ext: Ext | undefined): void {
    if (ext && utf8Encode(JSON.stringify(ext)).length > this.#cfg("max_ext_bytes", 16 * 1024)) throw invalidParams("`ext` is larger than max_ext_bytes");
  }

  /** Starts typing an accepted input: `sending` is stored before anything reaches the terminal. */
  #startSending(s: S, id: string, alreadySending = false): void {
    const plan = s.inputPlans.get(id);
    const input = s.tl.inputs.get(id);
    if (!plan || !input) return;
    if (!alreadySending) this.#setInput(s, id, { state: "sending" });
    this.#stageThenType(s, id);
  }

  /**
   * Attachments first (6.1): the product puts each one where the agent can
   * read it (`stage_attachment` → `attachment_staged`). Once all are there,
   * their paths are written into the text and the input is typed; one that
   * could not be staged fails the input (`attachment_unavailable`) before
   * anything is typed.
   */
  #stageThenType(s: S, id: string): void {
    const plan = s.inputPlans.get(id);
    const input = s.tl.inputs.get(id);
    if (!plan || input?.state !== "sending") return;
    const fail = (name: string, message: string) => {
      this.#inputError(s, id, "failed", { name, message });
    };
    const refs = [...new Set(plan.parts.flatMap((p) => (p.type === "image" || p.type === "attachment" ? [p.ref] : [])))];
    const missing = refs.filter((ref) => !s.staged.has(ref));
    if (missing.length > 0) {
      plan.staging = true;
      for (const ref of missing) {
        if (s.staging.has(ref)) continue;
        s.staging.add(ref);
        this.#out.push({ type: "stage_attachment", session: s.id, ref });
      }
      return;
    }
    // Size limits (`image_max_bytes` / `file_max_bytes` / `max_bytes`): the size of each limited staged file, asked of the product (`stat_file`).
    const limitsByRef = new Map<string, number>();
    for (const ref of refs) {
      const limit = this.#attachmentLimit(s, plan.parts, ref);
      if (limit !== undefined) limitsByRef.set(ref, limit);
    }
    const unsized = refs.filter((ref) => limitsByRef.has(ref) && typeof s.staged.get(ref) === "string" && !s.stagedSizes.has(ref));
    if (unsized.length > 0) {
      plan.staging = true;
      for (const ref of unsized) {
        const path = s.staged.get(ref)!;
        if (this.#attachmentStats.has(path)) continue;
        this.#attachmentStats.set(path, { session: s.id, ref });
        this.#out.push({ type: "stat_file", path, session: s.id });
      }
      return;
    }
    plan.staging = false;
    const unavailable = refs.filter((ref) => s.staged.get(ref) === null);
    const tooLarge = refs.filter((ref) => {
      const limit = limitsByRef.get(ref);
      return limit !== undefined && (s.stagedSizes.get(ref) ?? 0) > limit;
    });
    const attachments: Record<string, string> = {};
    for (const ref of refs) if (typeof s.staged.get(ref) === "string") attachments[ref] = s.staged.get(ref)!;
    if (refs.length > 0) plan.text = this.#inputText(s, plan.parts);
    // Each input stages its attachments afresh: the product may have cleaned up, or have the file by now.
    for (const ref of refs) {
      s.staged.delete(ref);
      s.stagedSizes.delete(ref);
    }
    if (unavailable.length > 0) return fail("attachment_unavailable", `could not put ${unavailable.join(", ")} where the agent can read it`);
    if (tooLarge.length > 0) {
      const detail = tooLarge.map((ref) => `${ref} (${limitsByRef.get(ref)} bytes)`).join(", ");
      return fail("attachment_unavailable", `${detail} exceeds the attachment size limit`);
    }
    const kind: InputKind = plan.kind;
    const factory = s.facet.input[kind] as ((ctx: InputContext, req: never) => InputStrategy) | undefined;
    if (!factory) return fail("adapter_failed", `${s.agent.name} cannot ${kind} in this form`);
    // An action queued before a restart may be gone since.
    const action = kind === "action" ? s.tl.session.actions?.find((a) => a.id === plan.action?.id) : undefined;
    if (kind === "action" && !action) return fail("action_unavailable", `no action ${plan.action?.id ?? ""}`);
    const textRequest: TextInputRequest = { ...(plan.queue ? { queue: true } : {}), input_id: id, parts: plan.parts, text: plan.text, ...(refs.length > 0 ? { attachments } : {}) };
    const request =
      kind === "command"
        ? { input_id: id, name: plan.command!.name, ...(plan.command!.args === undefined ? {} : { args: plan.command!.args }) }
        : kind === "action"
          ? { action: action!, ...(plan.action!.params ? { params: plan.action!.params } : {}), input_id: id }
          : kind === "steer"
            ? { ...textRequest, ...(plan.turn === undefined ? {} : { turn: plan.turn }) }
            : textRequest;
    const strategy = this.#plan(s, "input", () => factory(this.#inputContext(s), request as never));
    this.#enqueueRun(
      s,
      this.#newRun(
        kind,
        strategy,
        { kind, input_id: id, text: plan.text, ...(input!.ext ? { ext: input!.ext } : {}) },
        (step, run) => {
          const current = s.tl.inputs.get(id);
          if (step.type === "done" && step.queue === "promoted") {
            this.#confirmPromotion(s, id);
            return;
          }
          if (current?.state !== "sending") return;
          if (step.type === "done") {
            // Only a new screen row or a decoder acknowledgement establishes native ownership.
            if (!current.native) this.#awaitDelivery(s, id, run.writePhase === "verified" ? "verified" : "written");
            return;
          }
          if (step.type !== "abort") return;
          const { reason, message } = step.abort;
          if (!run.wrote && step.abort.requeue && this.#queueCard(s) && (plan.kind === "prompt" || plan.kind === "steer")) {
            s.promptFrame = "waiting";
            const at = this.#nativeRows(s).length;
            s.queue.splice(at, 0, id);
            this.#setInput(s, id, { state: "queued", position: at + 1 });
            this.#renumber(s);
            return;
          }
          this.#diagnostic({ code: "step_aborted", severity: "warning", session: s.id, message: `input ${id}: ${reason}${message ? ` (${message})` : ""}`, data: { reason, input_id: id } });
          if (reason === "cancelled") return void this.#setInput(s, id, { state: "cancelled" });
          if (run.writePhase === "draft" && (reason === "paste_unconfirmed" || reason === "local_input")) {
            return void this.#setInput(s, id, { state: "unknown", error: { name: reason, message: message ?? reason } });
          }
          if (!run.wrote) return fail(reason, message ?? reason);
          this.#inputError(s, id, "unknown", { name: reason, message: message ?? reason });
        },
        id,
      ),
    );
  }

  /** The size of a staged attachment came back (null: unknown). Returns whether the stat was one. */
  #attachmentSized(path: string, size: number | null): boolean {
    const asked = this.#attachmentStats.get(path);
    if (!asked) return false;
    this.#attachmentStats.delete(path);
    const s = this.#sessions.get(asked.session);
    if (!s) return true;
    s.stagedSizes.set(asked.ref, size);
    for (const [id, plan] of [...s.inputPlans]) if (plan.staging) this.#stageThenType(s, id);
    return true;
  }

  #awaitDelivery(s: S, id: string, stage: DeliveryStage = "written"): void {
    // Neither a repeated acknowledgement nor the last typing step can reset the first acceptance deadline.
    if (s.tl.inputs.get(id)?.state !== "sending" || s.deliveryDeadlines.get(id)?.stage === "taken") return;
    const timeout = this.#cfg("delivery_timeout_ms", 15_000);
    const wait = stage === "taken" ? Math.max(TAKEN_TIMEOUT_MS, timeout) : timeout;
    s.deliveryDeadlines.set(id, { stage, atMs: this.#nowMs + wait });
  }

  /** A verified submit or an agent acceptance can time out without holding later inputs. */
  #unconfirmed(s: S, id: string, stage: DeliveryStage): void {
    if (s.deliveryDeadlines.get(id)?.stage !== stage) return;
    if (stage === "taken") {
      this.#setInput(s, id, { state: "unknown", error: { name: "taken_unmatched", message: "the agent took the input but no matching user message was found" } });
    } else {
      const error = { name: "timed_out", message: "the agent's records never showed the input" };
      if (stage === "verified") this.#setInput(s, id, { state: "unknown", error });
      else this.#inputError(s, id, "unknown", error);
    }
    this.#diagnostic({ code: "delivery_unknown", severity: "warning", session: s.id, message: `no user message matched input ${id}`, data: { input_id: id } });
  }

  /** The decoder matched a user message to an input. */
  #delivered(s: S, inputId: string, item: string): void {
    const input = s.tl.inputs.get(inputId);
    if (!input || input.state === "delivered" || input.state === "cancelled" || input.state === "failed") return;
    this.#setInput(s, inputId, { state: "delivered", item });
    if (input.state === "queued") this.#renumber(s);
    if (s.tl.session.queue_paused?.input_id === inputId) this.#patch(s, { queue_paused: null });
    this.#advanceQueue(s);
  }

  #inputContext(s: S): InputContext {
    return {
      wait_for_prompt: !!this.#promptTimeout(s),
      ...(s.facts.facts ? { facts: s.facts.facts } : {}),
      profile: s.profile,
      session: s.tl.session,
      interactions: s.tl.openInteractions(),
      ...(s.screenState ? { screen_state: s.screenState } : {}),
    };
  }

  // ------------------------------------------------------------------ step machines

  #newRun(kind: Run["kind"], strategy: InputStrategy, record: Run["record"], finish: Run["finish"], input?: string, interaction?: string): Run {
    return {
      kind,
      strategy,
      ...(input === undefined ? {} : { input }),
      ...(interaction === undefined ? {} : { interaction }),
      record,
      finish,
      actions: [],
      timedOut: false,
      wrote: false,
      cancelled: false,
      events: [],
      screenChanged: false,
    };
  }

  #enqueueRun(s: S, run: Run): void {
    // A startup card must be answered before the fork can enter its native rewind UI.
    if (run.interaction && s.runs[0]?.gate === "agent_free") s.runs.unshift(run);
    else s.runs.push(run);
    this.#advance(s);
  }

  /** Re-evaluates the active run after something observable changed. */
  #poke(s: S): void {
    const run = s.runs[0];
    if (!run || s.advancing) return;
    if (run.wait) {
      if (!conditionMet(run.wait.condition, this.#observe(s, run))) return;
      run.wait = undefined;
    }
    if (run.delayUntilMs !== undefined || run.heldSinceMs !== undefined) return;
    this.#advance(s);
  }

  #observe(s: S, run: Run): Observation {
    const held = [...s.held.values()].filter((h) => h.state === "open").map((h) => h.hook);
    return {
      now_ms: this.#nowMs,
      ...(s.screen === undefined ? {} : { screen: s.screen }),
      ...(s.screenState === undefined ? {} : { screen_state: s.screenState }),
      ...(s.oscStatus === undefined ? {} : { status: s.oscStatus }),
      events: run.events,
      held_hooks: held,
      ...(run.rpc === undefined ? {} : { rpc: run.rpc }),
      timed_out: run.timedOut,
      cancelled: run.cancelled,
      screen_changed: run.screenChanged,
      screen_stale: s.promptFrame !== undefined,
      bracketed_paste: this.#mux.modes(s.id)?.bracketedPaste === true,
      local_active: this.#mux.localActive(s.id, this.#nowMs),
    };
  }

  /** Drives runs until the active one waits or none are left. Never re-entered for a session. */
  #advance(s: S): void {
    if (s.advancing) return;
    s.advancing = true;
    try {
      for (;;) {
        const run = s.runs[0];
        if (!run || run.wait || !this.#sessions.has(s.id)) return;
        const outcome = this.#drive(s, run);
        if (outcome === "waiting") return;
        this.#finishRun(s, run, outcome);
      }
    } finally {
      s.advancing = false;
    }
  }

  #drive(s: S, run: Run): "waiting" | Step {
    const unexpected = (message: string): Step => ({ type: "abort", abort: { reason: "unexpected", message } });
    // A run ahead of the queue for a new agent: nothing before the agent is up and free.
    if (run.gate === "agent_free") {
      if (s.phase !== "ready" || s.rebuilding || this.#mux.localActive(s.id, this.#nowMs) || !this.#canSendIgnoringRuns(s)) return "waiting";
      if (run.kind === "rewind") {
        const routes = requirementGroups(s.agent.capabilities?.["session.rewind@1"]?.requires ?? [], s.form);
        if (routes?.length && routes.every((route) => route.includes("screen")) && !s.screenState?.input?.ready) return "waiting";
      }
      run.gate = undefined;
    }
    for (let steps = 0; steps < MAX_STEPS; steps++) {
      while (run.actions.length > 0) {
        const next = run.actions[0]!;
        if (run.delayUntilMs !== undefined) {
          if (this.#nowMs < run.delayUntilMs) return "waiting";
          run.delayUntilMs = undefined;
        }
        // Keys and text wait while the local user types, so the two never interleave.
        if ((next.type === "paste" || next.type === "keys" || next.type === "type") && this.#mux.localActive(s.id, this.#nowMs)) {
          run.heldSinceMs ??= this.#nowMs;
          return "waiting";
        }
        run.heldSinceMs = undefined;
        const problem = this.#perform(s, run, run.actions.shift()!);
        if (problem === "wait") return "waiting";
        if (problem !== undefined) return unexpected(problem);
      }
      if (run.delayUntilMs !== undefined) {
        if (this.#nowMs < run.delayUntilMs) return "waiting";
        run.delayUntilMs = undefined;
      }
      const obs = this.#observe(s, run);
      run.timedOut = false;
      run.events = [];
      run.screenChanged = false;
      let step: Step;
      try {
        step = run.strategy.step(obs);
      } catch (error) {
        this.#adapterFailed(s, error);
        return unexpected("adapter failed");
      }
      if (step.type === "do") {
        run.actions = [...step.actions];
        this.#recordStep(s, run, step);
        continue;
      }
      if (step.type === "wait") {
        if (conditionMet(step.condition, this.#observe(s, run))) continue;
        run.wait = { condition: step.condition, deadlineMs: this.#nowMs + step.timeout_ms, fromAction: false };
        return "waiting";
      }
      return step;
    }
    return unexpected("too many steps");
  }

  /** Stores what a step does as an `input` raw record (input id, the text on the first non-draft step, `ext`). */
  #recordStep(s: S, run: Run, { actions, draft }: Extract<Step, { type: "do" }>): void {
    if (run.kind === "handshake") return;
    const summary = actions.map((a) => (a.type === "keys" ? `keys:${a.keys.length}` : a.type)).join(",");
    const first = !draft && (run.writePhase === undefined || run.writePhase === "draft");
    if (first) run.writePhase = run.writePhase === "draft" ? "verified" : "written";
    else if (draft) run.writePhase ??= "draft";
    const data: Record<string, JsonValue> = { kind: run.record.kind, action: summary };
    if (run.record.input_id !== undefined) data.input_id = run.record.input_id;
    if (run.record.interaction !== undefined) data.interaction = run.record.interaction;
    if (first && run.record.turn !== undefined) data.turn = run.record.turn;
    if (first && run.record.text !== undefined) {
      data.text = run.record.text;
      if (this.#config.delivery_timeout_ms !== undefined) data.delivery_timeout_ms = this.#config.delivery_timeout_ms;
    }
    if (first && run.record.ext !== undefined) data.ext = run.record.ext as JsonValue;
    this.#appendRaw(s, "input", { text: JSON.stringify(data) }, { label: run.record.kind });
  }

  #write(s: S, run: Run, bytes: Uint8Array): string | undefined {
    if (s.form !== "terminal" || !this.#mux.terminal(s.id)?.writable) return "the session has no writable terminal";
    // The first write of an input waits until its `sending` state is stored.
    this.#out.push({ type: "terminal_write", session: s.id, bytes, ...(run.input !== undefined && !run.wrote ? { durable: true } : {}) });
    run.wrote = true;
    return undefined;
  }

  /** Performs one action; returns `"wait"`, an error message, or `undefined`. */
  #perform(s: S, run: Run, action: Action): string | undefined {
    const modes = this.#mux.modes(s.id) ?? DEFAULT_MODES;
    switch (action.type) {
      case "paste":
        return this.#write(s, run, encodePaste(action.text, action.bracketed && modes.bracketedPaste));
      case "type": {
        const chars = Array.from(action.text);
        if (chars.length === 0) return undefined;
        const problem = this.#write(s, run, encodePaste(chars[0]!, false));
        if (problem) return problem;
        if (chars.length > 1) {
          run.actions.unshift({ type: "type", text: chars.slice(1).join(""), ...(action.per_char_ms === undefined ? {} : { per_char_ms: action.per_char_ms }) });
          if ((action.per_char_ms ?? 0) > 0) run.delayUntilMs = this.#nowMs + action.per_char_ms!;
        }
        return undefined;
      }
      case "keys": {
        const encoded = encodeKeys(keyEncoder, action.keys, modes);
        if (!encoded.ok) return `key cannot be encoded: ${encoded.error.key}`;
        return this.#write(s, run, encoded.value);
      }
      case "delay":
        run.delayUntilMs = this.#nowMs + action.ms;
        return undefined;
      case "waitFor": {
        if (conditionMet(action.condition, this.#observe(s, run))) return undefined;
        run.wait = { condition: action.condition, deadlineMs: this.#nowMs + action.timeout_ms, fromAction: true };
        return "wait";
      }
      case "hook_reply": {
        const held = s.held.get(action.hook);
        if (held?.state !== "open") return "the hook is no longer held";
        held.state = "answering";
        this.#replyHook(s, held, action.decision);
        run.wrote = true;
        return undefined;
      }
      case "rpc": {
        const link = s.link;
        if ((s.facet as StructuredFacet).framing !== "jsonrpc_lines" || !link?.open) return "the session has no JSON-RPC agent connection";
        const id = `abp-${link.nextId++}`;
        link.pending.set(id, { deadlineMs: this.#nowMs + this.#cfg("rpc_timeout_ms", 30_000) });
        run.rpc = undefined;
        run.awaitingRpc = id;
        const params = action.params;
        const message = params === undefined || params === null || typeof params !== "object" ? rpcRequestMessage(id, action.method) : rpcRequestMessage(id, action.method, params as JsonObject);
        return this.#sendToAgent(s, messageToJson(message));
      }
      case "send":
        return this.#sendToAgent(s, action.message);
    }
  }

  #finishRun(s: S, run: Run, step: Step): void {
    const index = s.runs.indexOf(run);
    if (index < 0) return;
    s.runs.splice(index, 1);
    try {
      run.finish(step, run);
    } finally {
      this.#advanceQueue(s);
      if (s.runs.length > 0) this.#advance(s);
    }
  }

  // ------------------------------------------------------------------ terminal

  #terminalOutput(s: S, bytes: Uint8Array): void {
    if (!s.launching && !this.#mux.has(s.id)) return this.#error("no_terminal", "the session has no terminal", s.id);
    this.#storeTerm(s, { kind: "output", bytes });
    // Data plane first: clients see the bytes whatever the control plane makes of them.
    this.#muxOut(this.#mux.output(s.id, bytes, s.launching?.output));
    s.osc ??= new OscScanner();
    for (const found of s.osc.push(bytes)) {
      if (!found.message.ok) continue;
      const message = found.message.value;
      if (message.type === "probe") {
        // Only the bridge answers OSC 7501 probes; the product's emulator never does (8.5).
        const osc = this.#terminal(s)?.sources.osc;
        if (!osc?.answerProbe) continue;
        if (s.launching) s.launching.probe = oscProbeReply(found.terminator);
        else if (this.#mux.terminal(s.id)?.writable) this.#out.push({ type: "terminal_write", session: s.id, bytes: oscProbeReply(found.terminator) });
        continue;
      }
      s.oscStatus = message.report;
      if (!s.launching && !s.facts.osc) {
        s.facts = { ...s.facts, osc: true };
        this.#syncCapabilities(s);
      }
      this.#appendRaw(s, "osc", rawDataFromBytes(found.body), { label: message.report.state });
      if (s.launching || s.launchBusy) this.#launchActivity(s, message.report.state);
    }
    this.#poke(s);
  }

  /** A session decoder can suppress a repeated working report across processes, or stay silent through the matching idle. */
  #launchActivity(s: S, report: StatusReport["state"]): void {
    const state = s.tl.session.state;
    if (state.turn !== undefined || s.tl.openInteractions().length > 0) return;
    if (s.launching && report === "working" && state.activity === "unknown") {
      s.launchBusy = true;
      this.#setState(s, { activity: "working", evidence: "osc", fresh: true });
    } else if (s.launchBusy && (report === "idle" || report === "done")) {
      delete s.launchBusy;
      this.#setState(s, { activity: "idle", evidence: "osc", fresh: true });
    }
  }

  #screen(s: S, snapshot: ScreenSnapshot, atMs = this.#eventMs, termSeq = s.termSeq): void {
    // Only the current screen can authorize input when the launcher hands over the terminal.
    if (s.launching) {
      s.launching.screen = { snapshot, atMs, termSeq };
      return;
    }
    if (!this.#mux.has(s.id)) return this.#error("no_terminal", "the session has no terminal", s.id);
    s.screen = snapshot;
    this.#mux.screen(s.id, snapshot);
    const run = s.runs[0];
    if (run) run.screenChanged = true;
    if (!s.facts.screen) {
      s.facts = { ...s.facts, screen: true };
      this.#syncCapabilities(s);
    }
    if (s.screenParser) {
      let state: ScreenState | undefined;
      try {
        state = s.screenParser.parse(snapshot);
      } catch (error) {
        this.#adapterFailed(s, error);
      }
      if (state && (s.promptFrame === "edited" || (state.input?.ready && state.input.empty && !state.dialog && !state.blocker))) delete s.promptFrame;
      if (state && screenStateChanged(s.screenState, state)) {
        const record = s.spec.reattach && !s.screenState && state.dialog ? { ...state, reattached: true } : state;
        s.screenState = state;
        const rules = this.#terminal(s)?.sources.screen?.rules ?? "0";
        this.#appendRaw(s, "screen", { text: JSON.stringify(record) }, { label: state.dialog?.rule ?? `screen@${rules}`, atMs, termSeq });
        const draft = state.input?.empty === undefined ? undefined : !state.input.empty;
        if (draft !== undefined && draft !== s.status.input_draft) this.#updateStatus(s, { session: s.id, input_draft: draft });
      } else if (state) {
        s.screenState = state;
      }
    }
    if (s.screenState?.input?.ready && s.screenState.input.empty) {
      for (const [id, delivery] of s.deliveryDeadlines) {
        const plan = s.inputPlans.get(id);
        if (delivery.stage !== "taken" && plan && !plan.queue && plan.kind === "prompt") plan.emptyAfterWrite = true;
      }
    }
    this.#checkStartup(s);
    this.#observeQueue(s);
    this.#poke(s);
    this.#advanceQueue(s);
  }

  #pastStartup(s: S): boolean {
    if (s.screenState?.dialog || s.screenState?.blocker) return false;
    // An answer can run during startup. A gated fork hasn't started its steps yet.
    const run = s.runs[0];
    return s.screenState?.input?.ready === true || s.tl.session.state.activity === "working" || (run !== undefined && run.interaction === undefined && run.gate !== "agent_free");
  }

  #promptTimeout(s: S): number | undefined {
    return s.facts.screen && s.facts.terminal_writable && this.#terminal(s)?.sources.screen?.waitForPrompt ? this.#config.startup_timeout_ms : undefined;
  }

  #waitForPrompt(s: S): void {
    const timeout = this.#promptTimeout(s);
    if (timeout && !this.#pastStartup(s)) {
      s.startupDeadline = this.#nowMs + timeout;
      this.#updateStatus(s, { session: s.id, awaiting_prompt: true });
    }
  }

  #endStartupWait(s: S): void {
    if (s.startupDeadline === undefined) return;
    s.startupDeadline = undefined;
    this.#updateStatus(s, { session: s.id, awaiting_prompt: null });
  }

  #checkStartup(s: S): void {
    if (s.startupDeadline === undefined || s.tl.session.state.presence !== "live") return;
    const started = this.#pastStartup(s);
    const dialog = s.screenState?.dialog || s.tl.openInteractions().length > 0;
    const blocked = !started && !dialog && this.#nowMs >= s.startupDeadline;
    if (started) this.#endStartupWait(s);
    else if (dialog) s.startupDeadline = this.#nowMs + this.#config.startup_timeout_ms!;
    if (blocked !== !!s.tl.session.state.startup_blocked) this.#setState(s, { startup_blocked: blocked || undefined });
  }

  #localInput(s: S): void {
    s.localQueueInput = true;
    if (s.typing?.where !== "local" || s.typing.untilMs <= this.#nowMs) {
      // A local keystroke after a pause ends the chance of matching an earlier remote input (6.3).
      this.#appendRaw(s, "input", { text: JSON.stringify({ kind: "local_input" }) }, { label: "local_input" });
    }
    this.#muxOut(this.#mux.localInput(s.id, this.#nowMs));
    this.#typing(s, { where: "local" });
  }

  #typing(s: S, who: { where: "local" | "remote"; conn?: string }): void {
    const untilMs = this.#nowMs + this.#cfg("local_input_hold_ms", 1500);
    const changed = s.typing?.where !== who.where || s.typing.conn !== who.conn || s.typing.untilMs <= this.#nowMs;
    s.typing = { ...who, untilMs };
    if (changed) this.#updateStatus(s, { session: s.id, typing: who.conn === undefined ? { where: who.where } : { where: who.where, conn: who.conn } });
    // Even a brief edit can invalidate the draft before the next snapshot.
    const run = s.runs[0];
    if (run?.writePhase === "draft") {
      s.promptFrame = "waiting";
      this.#finishRun(s, run, { type: "abort", abort: { reason: "local_input", message: "terminal input interrupted the draft" } });
    } else s.promptFrame ??= "edited";
  }

  #keepsTermLog(): boolean {
    return this.#config.terminal_log !== false;
  }

  #storeTerm(s: S, entry: { kind: "output"; bytes: Uint8Array } | { kind: "resize"; cols: number; rows: number }, atMs = this.#eventMs): void {
    if (!this.#keepsTermLog()) return;
    this.#out.push({ type: "store_term", session: s.id, entry: { seq: ++s.termSeq, at_ms: atMs, ...entry } });
  }

  /** Carries out what the terminal mux asked for. */
  #muxOut(outputs: readonly MuxOutput[]): void {
    const dropped = new Map<string, { conn: string; session: string; channel: number; from: number; to: number; reason: string }>();
    for (const o of outputs) {
      switch (o.type) {
        case "send":
          // Terminal frames keep their place among the session's frames but do not wait for stores.
          if (this.#clients.has(o.conn)) this.#out.push({ type: "client_send", conn: o.conn, bytes: o.bytes, session: o.session });
          break;
        case "write": {
          this.#out.push({ type: "terminal_write", session: o.session, bytes: o.bytes });
          const s = this.#sessions.get(o.session);
          if (s) {
            s.localQueueInput = true;
            this.#typing(s, { where: "remote", conn: o.conn });
          }
          break;
        }
        case "dropped": {
          const key = `${o.conn}\0${o.channel}\0${o.reason}`;
          const range = dropped.get(key);
          if (range && range.to + 1 === o.frame) range.to = o.frame;
          else dropped.set(key, { conn: o.conn, session: o.session, channel: o.channel, from: o.frame, to: o.frame, reason: o.reason });
          break;
        }
        case "display":
          this.#out.push({ type: "terminal_display", session: o.session, display: o.display });
          break;
        case "resize": {
          this.#out.push({ type: "terminal_resize", session: o.session, cols: o.cols, rows: o.rows });
          const s = this.#sessions.get(o.session);
          if (s) this.#storeTerm(s, { kind: "resize", cols: o.cols, rows: o.rows });
          this.#muxOut(this.#mux.ptyResized(o.session, o.cols, o.rows));
          break;
        }
        case "state":
          this.#send(o.conn, notification("terminal/state", { channel: o.channel, cols: o.cols, rows: o.rows, controller: o.controller as unknown as JsonObject }));
          break;
      }
    }
    for (const d of dropped.values()) {
      this.#send(d.conn, notification("terminal/input_dropped", { channel: d.channel, from: d.from, to: d.to, reason: d.reason }));
    }
  }

  #terminalInfo(s: S, channel: number): TerminalInfo | undefined {
    const t = this.#mux.terminal(s.id);
    return t ? { channel, writable: t.writable, cols: t.cols, rows: t.rows, controller: t.controller as Controller } : undefined;
  }

  // ------------------------------------------------------------------ hooks

  #hookHttp(hookId: string, request: HookRequest): void {
    const header = (name: string): string | undefined => {
      const wanted = name.toLowerCase();
      for (const [key, value] of Object.entries(request.headers)) if (key.toLowerCase() === wanted) return value;
      return undefined;
    };
    const token = this.#config.hook_token;
    if (!token || !constantTimeEqual(header(HOOK_TOKEN_HEADER) ?? "", token)) return this.#rejectHook(hookId, 401, "hook request with a missing or wrong token");
    const agentId = header(HOOK_AGENT_HEADER) ?? "";
    const named = this.#sessions.get(header(HOOK_SESSION_HEADER) ?? "");
    return this.#receiveHook(hookId, agentId, named?.agent.id === agentId ? named : undefined, request.body);
  }

  #rejectHook(hookId: string, status: number, message: string): void {
    this.#diagnostic({ code: "hook_rejected", severity: "warning", message });
    this.#hookResponse(hookId, status);
  }

  #receiveHook(hookId: string, agentId: string, s: S | undefined, body: Uint8Array): void {
    const agent = this.#adapters.get(agentId);
    const hooks = agent?.forms.terminal?.sources.hooks;
    if (!agent || !hooks) return this.#rejectHook(hookId, 400, "hook request for an unknown agent");
    const text = utf8DecodeStrict(body);
    const payload = text === undefined ? undefined : parseJson(text);
    if (!payload?.ok) return this.#rejectHook(hookId, 400, "hook body is not JSON");
    let identity: HookIdentity | undefined;
    try {
      identity = hooks.identify(payload.value as JsonValue);
    } catch (error) {
      this.#error("adapter_failed", `identify: ${String(error)}`);
    }
    if (!identity) return this.#rejectHook(hookId, 400, "hook payload names no event");
    if (!s && identity.native_id !== undefined) s = this.#sessions.get(this.#byNative.get(`${agent.id}\0${identity.native_id}`) ?? "");
    // The record file it names is checked with that session's facts (its own config directory); a hook of no known session with the defaults.
    const transcript = agent.forms.terminal!.sources.transcript;
    if (identity.transcript_path !== undefined && transcript) {
      let accepted = false;
      try {
        accepted = transcriptAccepts(transcript, identity.transcript_path, this.#pathContext(s));
      } catch (error) {
        this.#error("adapter_failed", `transcript path check: ${String(error)}`);
      }
      if (!accepted) {
        this.#diagnostic({
          code: "transcript_path_rejected",
          severity: "warning",
          ...(s ? { session: s.id } : {}),
          message: `transcript path outside the agent's directories: ${identity.transcript_path}`,
        });
        return this.#hookResponse(hookId, 403);
      }
    }
    if (!s) {
      if ((this.#config.external_sessions ?? "observe") === "ignore" || identity.native_id === undefined || !this.#ids) return this.#hookResponse(hookId, 200);
      // Observed only: its hooks show the process runs (`live`), and the decoder says what it does (3.4).
      s = this.#open(
        {
          id: this.#ids.session(),
          agent: agent.id,
          source: "terminal",
          native_id: identity.native_id,
          external: true,
          ...(identity.transcript_path ? { transcript_path: identity.transcript_path } : {}),
        },
        this.#nowMs,
        { origin: { kind: "external" }, presence: "live" },
      );
      if (!s) return this.#hookResponse(hookId, 200);
    }
    if (s.phase === "recording") {
      // The history cannot be read: recorded now, answered at once (never held).
      this.#recordHook(s, identity, body);
      return this.#hookResponse(hookId, 200);
    }
    if (s.phase !== "ready") {
      // Not loaded yet: answered now (never held), recorded once it is.
      this.#defer(s, { type: "hook", identity, body, nowMs: this.#nowMs });
      return this.#hookResponse(hookId, 200);
    }
    this.#hookForSession(s, hookId, identity, payload.value as JsonValue, body);
  }

  /** Records a hook payload: native id, the record file it names, the raw record (and its decoding). */
  #recordHook(s: S, identity: HookIdentity, body: Uint8Array): RawRecord {
    // A session the bridge only observes is there again once its hooks arrive.
    const presence = s.tl.session.state.presence;
    if (s.spec.external && (presence === "unknown" || presence === "detached")) this.#setState(s, { presence: "live", fresh: true });
    const native = s.tl.session.native;
    if (identity.native_id !== undefined && identity.role !== "subagent") {
      if (!native || native.id === identity.native_id) this.#bindNative(s, identity.native_id, "confirmed", false);
      else if (identity.switch) this.#bindNative(s, identity.native_id, "confirmed", true);
      else
        this.#diagnostic({
          code: "foreign_native_id",
          severity: "warning",
          session: s.id,
          message: `hook from native session ${identity.native_id} kept apart`,
          data: { native_id: identity.native_id },
        });
    }
    const record = this.#appendRaw(s, "hook", rawDataFromBytes(body), { label: identity.event });
    if (identity.transcript_path !== undefined && identity.role !== "subagent") this.#follow(s, { path: identity.transcript_path, role: "main" });
    // More files of the session may have appeared (sub-agents, a new segment).
    this.#watch(s);
    if (identity.cwd !== undefined && identity.cwd !== s.cwd && identity.role !== "subagent") {
      s.cwd = identity.cwd;
      this.#refreshCommands(s);
    }
    return record;
  }

  #hookForSession(s: S, hookId: string, identity: HookIdentity, payload: JsonValue, body: Uint8Array): void {
    const hooks = (s.facet as TerminalFacet).sources.hooks!;
    const record = this.#recordHook(s, identity, body);
    const held: HeldHook = { id: hookId, identity, payload };
    let budget: number | undefined;
    try {
      budget = (this.#config.permission_hold ?? "on") === "on" ? hooks.holdBudgetMs?.(held) : undefined;
    } catch (error) {
      this.#adapterFailed(s, error);
    }
    if (budget !== undefined && budget > 0) {
      const entry: Held = { hook: held, rawSeq: record.seq, untilMs: this.#nowMs + budget, state: "open" };
      s.held.set(hookId, entry);
      // The decoder already turned the record into an interaction: link them.
      for (const interaction of s.tl.openInteractions()) {
        if ((interaction.source.records ?? []).includes(record.seq)) {
          (held as { interaction?: string }).interaction = interaction.id;
          this.#refreshAnswerable(s, interaction);
        }
      }
      return;
    }
    let reply: { status: number; body?: JsonValue } | undefined;
    try {
      reply = hooks.observeReply?.(identity, payload);
    } catch (error) {
      this.#adapterFailed(s, error);
    }
    this.#hookResponse(hookId, reply?.status ?? 200, reply?.body);
  }

  // ------------------------------------------------------------------ session record files

  /** The terminal facet, when the session is bridged through a terminal. */
  #terminal(s: S): TerminalFacet | undefined {
    return s.form === "terminal" ? (s.facet as TerminalFacet) : undefined;
  }

  #transcriptSource(s: S) {
    return this.#terminal(s)?.sources.transcript;
  }

  /**
   * Follows a session record file (the main one, a sub-agent's, a new
   * segment), after checking the path. `role` is the decoder's
   * (`FollowRequest`), `watch` for a file found in a watched directory.
   */
  #follow(s: S, request: { readonly path: string; readonly role: FollowRequest["role"] | "watch"; readonly key?: string }): void {
    const source = this.#transcriptSource(s);
    if (!source) return;
    if (s.files.has(request.path)) return this.#requestRead(s, s.files.get(request.path)!);
    let accepted = false;
    try {
      accepted = transcriptAccepts(source, request.path, this.#pathContext(s));
    } catch (error) {
      this.#adapterFailed(s, error);
    }
    if (!accepted) {
      return this.#diagnostic({ code: "transcript_path_rejected", severity: "warning", session: s.id, message: `not following ${request.path}: outside the agent's directories` });
    }
    const cursor = s.cursors[request.path] ?? { offset: 0 };
    const file: FileState = {
      path: request.path,
      role: request.role,
      ...(request.key === undefined ? {} : { key: request.key }),
      cursor,
      buffer: new Uint8Array(),
      skipped: 0,
      reading: false,
      requestedAt: 0,
      readPending: false,
      lastPollMs: this.#nowMs,
      statting: false,
      statPending: false,
    };
    s.files.set(request.path, file);
    this.#byPath.set(request.path, s.id);
    if (!s.facts.transcript && request.role === "main") {
      s.facts = { ...s.facts, transcript: true };
      this.#syncCapabilities(s);
      this.#setState(s, { record: "following" });
    }
    // A stored position: check the file is still the same one before reading on.
    if (cursor.offset > 0) return this.#stat(s, file);
    this.#requestRead(s, file);
  }

  #stat(s: S, file: FileState): void {
    file.statPending = true;
    this.#continueFile(s, file);
  }

  #requestRead(s: S, file: FileState): void {
    file.readPending = true;
    this.#continueFile(s, file);
  }

  /** Check for replacement first, keeping any read already due even if the stat fails. */
  #continueFile(s: S, file: FileState): void {
    if (file.reading || file.statting) return;
    if (file.statPending) {
      file.statPending = false;
      file.statting = true;
      this.#out.push({ type: "stat_file", path: file.path, session: s.id });
      return;
    }
    if (!file.readPending || (s.phase !== "ready" && s.phase !== "recording" && !s.redecoding)) return;
    file.reading = true;
    file.readPending = false;
    file.requestedAt = file.checking ? 0 : file.cursor.offset + file.skipped + file.buffer.length;
    // A long record is read in growing pieces, so that its start is not copied and searched over and over.
    const length = file.checking ? this.#readChunk() : Math.max(this.#readChunk(), file.buffer.length);
    this.#out.push({ type: "read_file", path: file.path, offset: file.requestedAt, length, session: s.id });
  }

  #fileOf(path: string): { s: S; file: FileState } | undefined {
    const s = this.#sessions.get(this.#byPath.get(path) ?? "");
    const file = s?.files.get(path);
    return s && file ? { s, file } : undefined;
  }

  #fileChanged(path: string): void {
    const found = this.#fileOf(path);
    if (!found) return;
    this.#stat(found.s, found.file);
    this.#watch(found.s);
  }

  #fileStat(path: string, size?: number, fileId?: string): void {
    if (this.#importStat(path, size)) return;
    if (this.#attachmentSized(path, size ?? null)) return;
    const found = this.#fileOf(path);
    if (!found) return;
    const { s, file } = found;
    file.statting = false;
    file.lastPollMs = this.#nowMs;
    if (size === undefined) return this.#continueFile(s, file);
    const end = file.cursor.offset + file.skipped + file.buffer.length;
    const replaced = file.cursor.file_id !== undefined && fileId !== undefined && fileId !== file.cursor.file_id;
    const check = file.checking;
    if (check || size < file.cursor.offset || replaced) {
      // Keep the smallest observed size so regrowth cannot hide a truncation when the first record matches.
      const minSize = check ? Math.min(check.size, size) : size;
      const latestFileId = fileId ?? check?.fileId;
      file.checking = { size: minSize, ...(latestFileId === undefined ? {} : { fileId: latestFileId }) };
      return this.#requestRead(s, file);
    }
    if (fileId !== undefined && file.cursor.file_id === undefined) file.cursor = { ...file.cursor, file_id: fileId };
    if (size > end) file.readPending = true;
    this.#continueFile(s, file);
  }

  #fileRead(path: string, offset: number, bytes: Uint8Array): void {
    const job = this.#importRead(path, offset, bytes);
    if (job) return;
    if (this.#commandFileRead(path, bytes)) return;
    if (this.#baseRead(path, offset, bytes)) return;
    const found = this.#fileOf(path);
    if (!found) return this.#error("unexpected_read", `no read pending for ${path}`);
    const { s, file } = found;
    if (!file.reading || offset !== file.requestedAt) return;
    file.reading = false;
    file.lastPollMs = this.#nowMs;
    const source = this.#transcriptSource(s);
    const split = source?.split ?? splitLines;
    if (file.checking) {
      const check = file.checking;
      file.checking = undefined;
      const first = split(bytes, file).records[0];
      const ident = first ? this.#ident(s, first) : undefined;
      if (ident !== undefined && file.cursor.ident !== undefined && ident === file.cursor.ident && check.size >= file.cursor.offset) {
        file.cursor = { ...file.cursor, ...(check.fileId === undefined ? {} : { file_id: check.fileId }) };
        return this.#requestRead(s, file);
      }
      // Replaced or cut: start over from the beginning, and say so in the raw log.
      this.#appendRaw(s, "transcript", { text: file.path }, { label: "file_reset" });
      s.storedStarts.delete(file.path);
      this.#diagnostic({ code: "transcript_reset", severity: "info", session: s.id, message: `${file.path} was replaced or truncated; reading it again`, data: { path: file.path } });
      file.cursor = { offset: 0, ...(check.fileId === undefined ? {} : { file_id: check.fileId }) };
      file.buffer = new Uint8Array();
      file.skipped = 0;
      this.#storeCursor(s, file);
      return this.#requestRead(s, file);
    }
    if (bytes.length > 0) {
      file.buffer = concatBytes(file.buffer, bytes);
      this.#skipRecord(s, file);
      let result: SplitResult;
      try {
        result = split(file.buffer, file);
      } catch (error) {
        this.#adapterFailed(s, error);
        result = { records: [], consumed: 0 };
      }
      // Where in the buffer the next record is looked for: right after the one before.
      let at = 0;
      for (const record of result.records) {
        if (!this.#sessions.has(s.id)) return;
        const start = file.cursor.offset + indexOfRecord(file.buffer, record, at);
        if (file.cursor.ident === undefined && start === 0) file.cursor = { ...file.cursor, ident: this.#ident(s, record) };
        at = start - file.cursor.offset + record.length;
        // Stored before a restart whose cursor was not stored: the decoder has it already.
        if (start <= (s.storedStarts.get(file.path) ?? -1)) continue;
        s.storedStarts.set(file.path, start);
        const kept = this.#trimRecord(s, file.path, record);
        if (kept === undefined) this.#dropRecord(s, file.path, start, record.length);
        else {
          this.#appendRaw(s, "transcript", rawDataFromBytes(kept), {
            label: file.role === "main" ? undefined! : file.key === undefined ? file.role : `${file.role}:${file.key}`,
            file: { path: file.path, offset: start },
          });
        }
      }
      // The cursor stays before a record that is too long, so that a restart does not begin in the middle of it.
      if (result.consumed === 0 && file.buffer.length > MAX_READ_RECORD_BYTES) {
        file.skipped += file.buffer.length;
        file.buffer = new Uint8Array();
      }
      file.buffer = file.buffer.slice(result.consumed);
      file.cursor = { ...file.cursor, offset: file.cursor.offset + result.consumed };
      if (result.consumed > 0) this.#storeCursor(s, file);
    }
    if (bytes.length >= this.#readChunk()) file.readPending = true;
    this.#continueFile(s, file);
  }

  /** Goes on past the end of a record whose start was thrown away. */
  #skipRecord(s: S, file: FileState): void {
    if (file.skipped === 0) return;
    const end = file.buffer.indexOf(0x0a);
    if (end < 0) {
      file.skipped += file.buffer.length;
      file.buffer = new Uint8Array();
      return;
    }
    const start = file.cursor.offset;
    const length = file.skipped + end;
    if (start > (s.storedStarts.get(file.path) ?? -1)) {
      s.storedStarts.set(file.path, start);
      this.#dropRecord(s, file.path, start, length);
    }
    file.buffer = file.buffer.slice(end + 1);
    file.skipped = 0;
    file.cursor = { ...file.cursor, offset: start + length + 1 };
    this.#storeCursor(s, file);
  }

  /** A record as it is stored: image data that does not fit is left out. Nothing when the rest is too large as well. */
  #trimRecord(s: S, path: string, record: Uint8Array): Uint8Array | undefined {
    const kept = record.length > MAX_READ_RECORD_BYTES ? undefined : trimRecord(record);
    if (kept && kept.length < record.length) {
      this.#diagnostic({
        code: "record_trimmed",
        severity: "info",
        session: s.id,
        message: `${record.length - kept.length} bytes of image data in a ${record.length}-byte record in ${path} were left out`,
      });
    }
    return kept;
  }

  #dropRecord(s: S, path: string, offset: number, length: number): void {
    this.#appendRaw(s, "transcript", { text: JSON.stringify({ path, offset, length }) }, { label: "record_dropped" });
    this.#diagnostic({ code: "record_dropped", severity: "warning", session: s.id, message: `a ${length}-byte record in ${path} was dropped` });
  }

  // ------------------------------------------------------------------ other sessions' files (a fork's history)

  /**
   * The decoder asked for the records of another session of the same agent
   * (`DecodeOutput.bases`): the files the bridge follows for it are read once,
   * from the start, as they are now. Their records go to this session's raw
   * plane with the label `base:<native id>`, then a `base_read` record.
   */
  #readBase(s: S, native: string): void {
    if (s.baseNatives.has(native) || s.redecoding || s.phase !== "ready") return;
    s.baseNatives.add(native);
    const from = this.#sessions.get(this.#byNative.get(`${s.agent.id}\0${native}`) ?? "");
    const files = from && from !== s ? [...from.files.values()].filter((f) => f.role === "main" || f.role === "segment" || f.role === "watch") : [];
    if (!from || from === s)
      this.#diagnostic({
        code: "base_unavailable",
        severity: "info",
        session: s.id,
        message: `no session ${native} of ${s.agent.id} is known: the records this session builds on cannot be read`,
        data: { native_id: native },
      });
    for (const file of files) {
      if (s.bases.has(file.path)) continue;
      const read: BaseRead = { path: file.path, native, offset: 0, buffer: new Uint8Array(), requestedAt: 0, done: false };
      s.bases.set(file.path, read);
      this.#out.push({ type: "read_file", path: read.path, offset: 0, length: this.#readChunk(), session: s.id });
    }
    this.#baseDone(s, native);
  }

  /** A read for another session's file (undefined bytes: it failed). Returns whether it was one. */
  #baseRead(path: string, offset: number, bytes: Uint8Array | undefined): boolean {
    for (const s of this.#sessions.values()) {
      const read = s.bases.get(path);
      if (!read || read.done || read.requestedAt !== offset) continue;
      if (bytes === undefined) {
        read.done = true;
        this.#diagnostic({
          code: "base_unavailable",
          severity: "warning",
          session: s.id,
          message: `${path} could not be read for the records this session builds on`,
          data: { path, native_id: read.native },
        });
        this.#baseDone(s, read.native);
        return true;
      }
      if (bytes.length > 0) {
        read.buffer = concatBytes(read.buffer, bytes);
        const source = this.#transcriptSource(s);
        let result: SplitResult;
        try {
          result = (source?.split ?? splitLines)(read.buffer, { path, role: "base", key: read.native });
        } catch (error) {
          this.#adapterFailed(s, error);
          result = { records: [], consumed: read.buffer.length };
        }
        let at = 0;
        for (const record of result.records) {
          const start = indexOfRecord(read.buffer, record, at);
          const kept = this.#trimRecord(s, path, record);
          if (kept) this.#appendRaw(s, "transcript", rawDataFromBytes(kept), { label: `base:${read.native}`, file: { path, offset: read.offset + start } });
          at = start + record.length;
        }
        read.buffer = read.buffer.slice(result.consumed);
        read.offset += result.consumed;
      }
      if (bytes.length >= this.#readChunk()) {
        read.requestedAt = read.offset + read.buffer.length;
        this.#out.push({ type: "read_file", path, offset: read.requestedAt, length: this.#readChunk(), session: s.id });
      } else {
        read.done = true;
        this.#baseDone(s, read.native);
      }
      return true;
    }
    return false;
  }

  /** Once every file of `native` was read: the `base_read` record says so (and which files). */
  #baseDone(s: S, native: string): void {
    const reads = [...s.bases.values()].filter((r) => r.native === native);
    if (reads.some((r) => !r.done)) return;
    this.#appendRaw(s, "transcript", { text: JSON.stringify({ native_id: native, files: reads.map((r) => r.path) }) }, { label: "base_read" });
  }

  #ident(s: S, record: Uint8Array): string {
    const source = this.#transcriptSource(s);
    try {
      return source?.ident?.(record) ?? recordDigest(record);
    } catch (error) {
      this.#adapterFailed(s, error);
      return recordDigest(record);
    }
  }

  #storeCursor(s: S, file: FileState): void {
    // The role goes with the cursor: a restart follows the file in it again before reading any raw record back.
    const role = file.role === "main" ? undefined : file.key === undefined ? file.role : `${file.role}:${file.key}`;
    const { role: _old, ...cursor } = file.cursor;
    file.cursor = role === undefined ? cursor : { ...cursor, role };
    s.cursors[file.path] = file.cursor;
    this.#out.push({ type: "store_cursor", session: s.id, path: file.path, cursor: file.cursor });
  }

  #fileReadFailed(path: string, offset: number, reason: string): void {
    if (this.#importReadFailed(path)) return;
    if (this.#commandFileRead(path, undefined)) return;
    if (this.#baseRead(path, offset, undefined)) return;
    const found = this.#fileOf(path);
    if (!found || found.file.requestedAt !== offset) return;
    found.file.reading = false;
    found.file.checking = undefined;
    this.#error("read_failed", `${path}: ${reason}`, found.s.id);
    this.#continueFile(found.s, found.file);
  }

  #dirListed(request: string, path: string, entries: readonly string[]): void {
    const pending = this.#takePending(request);
    if (!pending) return;
    if (pending.kind === "import_dir") return this.#importListed(pending, path, entries);
    if (pending.kind === "watch_dir") return this.#watchListed(pending.session, pending.dir, entries);
    if (pending.kind === "command_dir") return this.#commandDirListed(pending.session, pending.dir, entries);
  }

  #dirListFailed(request: string, reason: string): void {
    const pending = this.#takePending(request);
    if (pending?.kind === "import_dir") {
      this.#error("list_failed", reason);
      pending.job.outstanding--;
      this.#importDone(pending.job);
    }
    // A watched directory that cannot be listed counts as empty (it may not exist yet).
    if (pending?.kind === "watch_dir") return this.#watchListed(pending.session, pending.dir, []);
    if (pending?.kind === "command_dir") return this.#commandDirListed(pending.session, pending.dir, []);
  }

  /** The current main record file of the session. */
  #mainPath(s: S): string | undefined {
    return [...s.files.values()].filter((f) => f.role === "main").at(-1)?.path;
  }

  /**
   * Lists the directories `TranscriptSource.watch` names for the session's
   * main record file (sub-agent files, a new segment in a new date
   * directory). Asked for when a hook arrives, when a followed file changes
   * and on the transcript poll; one listing per directory at a time.
   */
  #watch(s: S, rescan?: string): void {
    const source = this.#transcriptSource(s);
    if (!source?.watch || (s.phase !== "ready" && s.phase !== "recording")) return;
    // The main file followed last (the agent may have switched to another native session).
    const main = this.#mainPath(s);
    if (main === undefined) return;
    let dirs: string[] = [];
    try {
      dirs = source.watch(main, { ...this.#pathContext(s), now_ms: this.#nowMs });
    } catch (error) {
      this.#adapterFailed(s, error);
    }
    const first = !s.watchStarted;
    s.watchStarted = true;
    for (const dir of new Set(dirs)) {
      // A rescan must not mark other in-flight directories for yet another listing.
      if (rescan !== undefined && dir !== rescan) continue;
      let w = s.watchDirs.get(dir);
      if (!w) {
        w = { listing: false, again: false, first };
        s.watchDirs.set(dir, w);
      }
      if (w.listing) {
        w.again = true;
        continue;
      }
      w.listing = true;
      const request = this.#request({ kind: "watch_dir", session: s.id, dir });
      this.#out.push({ type: "list_dir", request, path: dir, session: s.id });
    }
  }

  /**
   * A watched directory's entries: files that appeared since the session's
   * first listing are followed, each with its own cursor, when `accepts`
   * allows them and no session follows them yet. What a directory held at
   * the first listing belongs to the time before (another session's records
   * in a shared directory); a directory that shows up later (a new date
   * directory) has no such past.
   */
  #watchListed(session: string, dir: string, entries: readonly string[]): void {
    const s = this.#sessions.get(session);
    const w = s?.watchDirs.get(dir);
    if (!s || !w) return;
    w.listing = false;
    const source = this.#transcriptSource(s);
    if (w.seen === undefined) {
      w.seen = new Set(w.first ? entries : []);
      if (w.first) entries = [];
    }
    for (const name of [...entries].sort()) {
      if (w.seen.has(name) || name.includes("/") || name.includes("\\")) continue;
      w.seen.add(name);
      const path = joinPath(dir, name);
      if (s.files.has(path) || this.#byPath.has(path) || !source) continue;
      let accepted = false;
      try {
        const main = this.#mainPath(s);
        accepted = transcriptAccepts(source, path, this.#pathContext(s)) && (main === undefined || source.belongs?.(main, path) !== false);
      } catch (error) {
        this.#adapterFailed(s, error);
      }
      if (accepted) this.#follow(s, { path, role: "watch" });
    }
    if (w.again) {
      w.again = false;
      this.#watch(s, dir);
    }
  }

  // ------------------------------------------------------------------ slash commands

  /**
   * `Session.commands` (6.9): the adapter's built-in commands for the agent
   * version, the command files in its directories (read by the product,
   * parsed by the adapter), and what the decoder reports; a later source
   * wins for the same name. Built again when the version or the working
   * directory becomes known.
   */
  #refreshCommands(s: S): void {
    const source = this.#terminal(s)?.commands;
    if (!source || s.phase !== "ready") return;
    try {
      s.commandSets.builtin = source.builtin(s.facts.agent_version);
    } catch (error) {
      this.#adapterFailed(s, error);
    }
    let dirs: string[] = [];
    try {
      dirs = source.dirs && source.parse ? source.dirs({ ...this.#pathContext(s), ...(s.cwd === undefined ? {} : { cwd: s.cwd }) }) : [];
    } catch (error) {
      this.#adapterFailed(s, error);
    }
    for (const path of [...s.commandSets.files.keys()]) if (!dirs.some((d) => pathWithin(path, [withoutTrailingSeparators(d)]))) s.commandSets.files.delete(path);
    for (const dir of new Set(dirs)) {
      const request = this.#request({ kind: "command_dir", session: s.id, dir });
      this.#out.push({ type: "list_dir", request, path: dir, session: s.id });
    }
    this.#publishCommands(s);
  }

  #commandDirListed(session: string, dir: string, entries: readonly string[]): void {
    const s = this.#sessions.get(session);
    if (!s) return;
    const base = withoutTrailingSeparators(dir);
    const paths = new Set(entries.filter((name) => !name.includes("/") && !name.includes("\\")).map((name) => joinPath(dir, name)));
    for (const path of [...s.commandSets.files.keys()]) if (pathWithin(path, [base]) && !paths.has(path)) s.commandSets.files.delete(path);
    for (const path of [...paths].sort()) {
      this.#commandReads.set(path, s.id);
      this.#out.push({ type: "read_file", path, offset: 0, length: this.#readChunk(), session: s.id });
    }
    this.#publishCommands(s);
  }

  /** A command file was read: the adapter parses it. Returns whether the read was one. */
  #commandFileRead(path: string, bytes: Uint8Array | undefined): boolean {
    const session = this.#commandReads.get(path);
    if (session === undefined) return false;
    this.#commandReads.delete(path);
    const s = this.#sessions.get(session);
    const source = s ? this.#terminal(s)?.commands : undefined;
    if (!s || !source?.parse) return true;
    let command: SlashCommand | undefined;
    try {
      command = bytes === undefined ? undefined : source.parse(path, bytes);
    } catch (error) {
      this.#adapterFailed(s, error);
    }
    if (command) s.commandSets.files.set(path, command);
    else s.commandSets.files.delete(path);
    this.#publishCommands(s);
    return true;
  }

  #mergedCommands(s: S): SlashCommand[] {
    const byName = new Map<string, SlashCommand>();
    const files = [...s.commandSets.files.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, c]) => c);
    for (const command of [...s.commandSets.builtin, ...files, ...s.commandSets.decoded]) {
      byName.delete(command.name);
      byName.set(command.name, command);
    }
    return [...byName.values()];
  }

  #publishCommands(s: S): void {
    const merged = this.#mergedCommands(s);
    this.#patch(s, { commands: merged.length > 0 ? merged : null });
  }

  // ------------------------------------------------------------------ agent links (structured forms)

  #agentBytes(s: S, bytes: Uint8Array): void {
    const link = s.link;
    if (!link?.open) return this.#error("no_link", "the session has no open agent connection", s.id);
    const facet = s.facet as StructuredFacet;
    link.buffer = concatBytes(link.buffer, bytes);
    const { records, consumed } = splitLines(link.buffer);
    link.buffer = link.buffer.slice(consumed);
    for (const line of records) {
      const channel: RawChannel = facet.framing === "jsonrpc_lines" ? "rpc" : "sdk";
      this.#appendRaw(s, channel, rawDataFromBytes(line), { label: "in" });
      if (facet.framing !== "jsonrpc_lines") continue;
      const text = utf8DecodeStrict(line);
      const json = text === undefined ? undefined : parseJson(text);
      if (!json?.ok) continue;
      const message = parseMessage(json.value);
      if (!message.ok || message.value.kind !== "response" || message.value.id === null) continue;
      const id = String(message.value.id);
      if (!link.pending.delete(id)) continue;
      const response = message.value;
      this.#rpcAnswered(s, id, isErrorResponse(response) ? { ok: false, error: response.error as unknown as JsonValue } : { ok: true, value: response.result });
    }
  }

  #agentClosed(s: S): void {
    const link = s.link;
    if (!link) return this.#error("no_link", "the session has no agent connection", s.id);
    link.open = false;
    for (const id of [...link.pending.keys()]) {
      link.pending.delete(id);
      this.#rpcAnswered(s, id, { ok: false, error: { code: AbpErrorCode.Internal, message: "connection closed" } });
    }
    s.facts = { ...s.facts, agent_link: false };
    this.#syncCapabilities(s);
  }

  #rpcAnswered(s: S, id: string, outcome: RpcOutcome): void {
    const run = s.runs[0];
    if (run?.awaitingRpc === id) {
      run.awaitingRpc = undefined;
      run.rpc = outcome;
      this.#poke(s);
    }
  }

  #sendToAgent(s: S, message: JsonValue): string | undefined {
    if (!s.link?.open) return "the session has no open agent connection";
    const text = JSON.stringify(message);
    const facet = s.facet as StructuredFacet;
    this.#out.push({ type: "agent_send", session: s.id, bytes: utf8Encode(`${text}\n`) });
    this.#appendRaw(s, facet.framing === "jsonrpc_lines" ? "rpc" : "sdk", { text }, { label: "out" });
    return undefined;
  }

  // ------------------------------------------------------------------ time

  /** The store can be reached again: sessions waiting on a retry timer try reading history at once. */
  #storeConnected(): void {
    for (const s of [...this.#sessions.values()]) {
      if (s.recording) {
        s.recording.retryAtMs = this.#nowMs;
        s.recording.delayMs = RECORDING_RETRY_MS;
        if (s.recording.trying) s.recording.retryNow = true;
        else this.#retryRecording(s);
      } else if (s.phase === "loading" || s.phase === "hydrating") {
        s.storeWake = true;
      }
      if (s.rebuilding) {
        if (s.rebuilding.retryAtMs !== undefined) {
          s.rebuilding.retryAtMs = undefined;
          s.rebuilding.delayMs = RECORDING_RETRY_MS;
          this.#rebuildPage(s, undefined);
        } else {
          s.rebuilding.retryNow = true;
        }
      }
    }
  }

  #tick(): void {
    const now = this.#nowMs;
    for (const s of [...this.#sessions.values()]) {
      if (s.recording && !s.recording.trying && now >= s.recording.retryAtMs) this.#retryRecording(s);
      if (s.rebuilding?.retryAtMs !== undefined && now >= s.rebuilding.retryAtMs) {
        s.rebuilding.retryAtMs = undefined;
        this.#rebuildPage(s, undefined);
      }
      if (s.unstored.size > 0 && now >= s.unstoredRetryMs) this.#writeUnstored(s);
      // Written again and nothing failed for a while: the next failure starts the back-off over.
      else if (s.unstored.size === 0 && now >= s.unstoredRetryMs + UNSTORED_RETRY_MS) s.unstoredDelayMs = UNSTORED_RETRY_MS;
      if (s.phase === "recording") {
        // The record files are read on while the session records, as for a live one.
        const poll = this.#cfg("transcript_poll_ms", 2000);
        if (poll > 0) for (const file of s.files.values()) if (!file.reading && !file.statting && now - file.lastPollMs >= poll) this.#stat(s, file);
        continue;
      }
      if (s.phase !== "ready") continue;
      this.#checkStartup(s);
      this.#tickDecoder(s, now);
      if (s.link) {
        for (const [id, pending] of [...s.link.pending]) {
          if (pending.deadlineMs > now) continue;
          s.link.pending.delete(id);
          this.#rpcAnswered(s, id, { ok: false, error: { code: AbpErrorCode.Internal, message: "timed out" } });
        }
      }
      // Step machines: local typing holds, fixed delays, waits that ran out.
      const run = s.runs[0];
      if (run?.heldSinceMs !== undefined) {
        if (now - run.heldSinceMs >= this.#cfg("local_input_max_wait_ms", 10_000)) this.#finishRun(s, run, { type: "abort", abort: { reason: "local_input", message: "the local user kept typing" } });
        else if (!this.#mux.localActive(s.id, now)) {
          run.heldSinceMs = undefined;
          this.#advance(s);
        }
      }
      if (run && run.delayUntilMs !== undefined && run.delayUntilMs <= now && s.runs[0] === run) this.#advance(s);
      if (run?.wait && run.wait.deadlineMs <= now && s.runs[0] === run) {
        const fromAction = run.wait.fromAction;
        run.wait = undefined;
        if (fromAction) this.#finishRun(s, run, { type: "abort", abort: { reason: "timed_out" } });
        else {
          run.timedOut = true;
          this.#advance(s);
        }
      }
      // Held hooks that ran out of budget go back to the agent with no decision.
      for (const held of [...s.held.values()]) {
        if (held.state !== "open" || held.untilMs > now) continue;
        this.#diagnostic({ code: "hook_hold_expired", severity: "info", session: s.id, message: `held ${held.hook.identity.event} hook released after its budget` });
        this.#replyHook(s, held, { kind: "none" });
      }
      for (const [key, held] of s.held) if (held.state === "answered" || held.state === "closed") s.held.delete(key);
      // Inputs typed but never confirmed.
      for (const [id, deadline] of [...s.deliveryDeadlines]) {
        if (deadline.atMs <= now) this.#unconfirmed(s, id, deadline.stage);
      }
      // Typing stopped.
      if (s.typing && s.typing.untilMs <= now) {
        s.typing = undefined;
        this.#updateStatus(s, { session: s.id, typing: null });
      }
      // Evidence too old: the state may be out of date, unless the agent still shows it. A session the bridge only observes may be gone: its presence cannot be told.
      const state = s.tl.session.state;
      if (state.fresh && now - s.evidenceMs >= this.#cfg("stale_after_ms", 30 * 60_000)) {
        const observed = s.spec.external === true && state.presence === "live";
        if (this.#showsActivity(s)) s.evidenceMs = now;
        else this.#setState(s, { fresh: false, ...(state.activity === "working" || state.activity === "waiting" ? { activity: "unknown" } : {}), ...(observed ? { presence: "unknown" } : {}) });
      }
      // Closing: the normal exit took too long.
      if (s.stopAtMs !== undefined && s.stopAtMs <= now) {
        s.stopAtMs = undefined;
        this.#out.push({ type: "stop_agent", session: s.id });
      }
      if (s.restart?.phase === "waiting") this.#restartWhenIdle(s);
      // Files: products that do not report changes get polled.
      const poll = this.#cfg("transcript_poll_ms", 2000);
      if (poll > 0 && state.presence === "live") {
        for (const file of s.files.values()) if (!file.reading && !file.statting && now - file.lastPollMs >= poll) this.#stat(s, file);
        if (now - s.watchPolledMs >= poll) {
          s.watchPolledMs = now;
          this.#watch(s);
        }
      }
      this.#flushStatus(s);
      this.#flushSummary(s);
      this.#advanceQueue(s);
    }
    for (const [key, entry] of this.#bridgeIdem) if (entry.expiresMs <= now && entry.outcome) this.#bridgeIdem.delete(key);
    for (const s of this.#sessions.values()) for (const [key, entry] of s.idem) if (entry.expiresMs <= now && entry.outcome) s.idem.delete(key);
    // Clients: ping when idle, close when silent.
    for (const client of [...this.#clients.values()]) this.#front.keepAlive(client, now);
  }

  // ------------------------------------------------------------------ clients

  #clientConnected(conn: string): void {
    if (this.#clients.has(conn)) return this.#error("invalid_input", `client ${conn} is already connected`, undefined, conn);
    this.#clients.set(conn, { ...frontClient(conn, this.#nowMs, this.#maxPayload), subs: new Map(), watching: false });
  }

  #clientClosed(conn: string): void {
    const client = this.#clients.get(conn);
    if (!client) return;
    this.#clients.delete(conn);
    this.#muxOut(this.#mux.disconnect(conn));
  }

  #closeClient(client: Client, reason: string): void {
    this.#clients.delete(client.conn);
    this.#muxOut(this.#mux.disconnect(client.conn));
    this.#out.push({ type: "client_close", conn: client.conn, reason });
  }

  /** Without terminal.input@1 (withheld for an untested version, an external session, …) remote terminal input is dropped, never written. */
  readonly #remoteInputPermitted = (session: string): boolean => Object.hasOwn(this.#sessions.get(session)?.tl.session.capabilities ?? {}, "terminal.input@1");

  #clientBytes(conn: string, bytes: Uint8Array): void {
    const client = this.#clients.get(conn);
    if (!client) return this.#error("unknown_conn", `no client ${conn}`, undefined, conn);
    this.#terminalInput.length = 0;
    this.#front.received(client, bytes, this.#nowMs);
  }

  /** A request past the client front: waits while its session loads. */
  #clientRequest(client: Client, id: RequestId, command: Command): void {
    const s = this.#sessions.get(commandSession(command) ?? "");
    if (s?.phase === "recording") return this.#replyError(client.conn, id, this.#recordingError(), s.id);
    if (s && s.phase !== "ready") return this.#defer(s, { type: "request", conn: client.conn, id, command, nowMs: this.#nowMs });
    this.#runCommand(client.conn, id, command);
  }

  #bridgeCapabilities(): Capabilities {
    this.#bridgeCaps ??= this.#computeBridgeCapabilities();
    return this.#bridgeCaps;
  }

  #updateCapabilities(lifecycle: BridgeConfig["lifecycle"], importCfg: BridgeConfig["import"]): void {
    const prev = this.#bridgeCaps;
    if (lifecycle !== undefined) this.#lifecycle = { agents: [...lifecycle.agents] };
    if (importCfg !== undefined) this.#importCfg = { agents: [...importCfg.agents] };
    const next = this.#computeBridgeCapabilities();
    this.#bridgeCaps = next;
    if (prev !== undefined && jsonEqual(prev, next)) return;
    const host = this.#config.host ?? { id: this.#config.server.name };
    const lastSeenAt = timestampFromMillis(this.#nowMs);
    for (const client of this.#clients.values()) {
      if (!client.initialized) continue;
      const info: HostInfo = {
        host,
        status: "connected",
        last_seen_at: lastSeenAt,
        ...(client.protocolVersion === undefined ? {} : { protocol_version: client.protocolVersion }),
        capabilities: next,
        mirror: false,
      };
      this.#send(client.conn, notification("hosts/changed", { host: info as unknown as JsonObject }));
    }
  }

  #computeBridgeCapabilities(): Capabilities {
    const caps: Capabilities = { "bridge.sessions@1": {} };
    const lifecycle = this.#lifecycle;
    if (lifecycle) {
      caps["bridge.lifecycle@1"] = {
        agents: lifecycle.agents.flatMap((a) => {
          const agent = this.#adapters.get(a.id);
          if (!agent) return [];
          return [
            {
              id: a.id,
              name: agent.name,
              config: (a.config ?? []) as JsonValue[],
              ...(a.version === undefined ? {} : { version: a.version, support: manifestStatus(manifestOf(agent, "terminal"), a.version) }),
              ...(a.unavailable ? { unavailable: a.unavailable as unknown as JsonObject } : {}),
              ...(a.external_auth ? { external_auth: true } : {}),
              ...(a.command ? { command: true } : {}),
            },
          ];
        }),
      } as JsonObject;
    }
    if (this.#config.terminal_takeover) caps["bridge.terminal_takeover@1"] = {};
    if (this.#importCfg) caps["bridge.import@1"] = { agents: this.#importCfg.agents.filter((a) => this.#adapters.get(a)?.forms.terminal?.history) };
    return caps;
  }

  #runCommand(conn: string, id: RequestId, command: Command): void {
    const client = this.#clients.get(conn);
    if (!client) return;
    const handler = this.#handlers[command.method as keyof Handlers] as Handler<CommandMethod>;
    try {
      handler({ client, conn, id, method: command.method }, command.params);
    } catch (error) {
      if (error instanceof RpcError) this.#replyError(conn, id, error, commandSession(command));
      else throw error;
    }
  }

  /** The session a method names; checks the capability the method needs. */
  #sessionFor(method: CommandMethod, id: string): S {
    const s = this.#sessions.get(id);
    if (!s) throw abpError("unknown_session", `no session ${id}`);
    const capability = METHOD_CAPABILITY[method];
    if (capability !== undefined && !capability.startsWith("bridge.")) this.#require(s, capability);
    return s;
  }

  /** A handler for a method that names a session: finds it and checks the capability first. */
  #inSession<P extends { session: string }>(handler: (call: Call, s: S, params: P) => void): (call: Call, params: P) => void {
    return (call, params) => handler(call, this.#sessionFor(call.method, params.session), params);
  }

  #require(s: S, capability: string): void {
    if (!Object.hasOwn(s.tl.session.capabilities, capability)) throw abpError("capability_missing", `the session does not offer ${capability}`, { capability });
  }

  #requireBridge(capability: string): void {
    if (!Object.hasOwn(this.#bridgeCapabilities(), capability)) throw abpError("capability_missing", `the bridge does not offer ${capability}`, { capability });
  }

  /** Runs `work` once per idempotency key; repeats get the first outcome, other parameters `idempotency_mismatch`. */
  #idempotent(
    table: Map<string, IdempotencyEntry>,
    conn: string,
    id: RequestId,
    key: string | undefined,
    params: unknown,
    sessionId: string | undefined,
    work: (done: (outcome: { ok: true; value: JsonValue } | { ok: false; error: RpcError }, retry?: "retry") => void) => void,
  ): void {
    if (key === undefined) {
      return work((outcome) => (outcome.ok ? this.#reply(conn, id, outcome.value, sessionId) : this.#replyError(conn, id, outcome.error, sessionId)));
    }
    const { idempotency_key: _key, ...rest } = params as { idempotency_key?: string };
    const fingerprint = canonicalJson(rest);
    const entry = table.get(key);
    if (entry) {
      if (entry.fingerprint !== fingerprint) throw abpError("idempotency_mismatch", `key ${key} was used with other parameters`);
      if (!entry.outcome) return void entry.waiters.push({ conn, id });
      return entry.outcome.ok ? this.#reply(conn, id, entry.outcome.value, sessionId) : this.#replyError(conn, id, entry.outcome.error, sessionId);
    }
    const created: IdempotencyEntry = { fingerprint, expiresMs: this.#nowMs + this.#cfg("idempotency_ttl_ms", 600_000), waiters: [{ conn, id }] };
    table.set(key, created);
    const done = (outcome: { ok: true; value: JsonValue } | { ok: false; error: RpcError }, retry?: "retry") => {
      if (!outcome.ok && retry === "retry") {
        if (table.get(key) === created) table.delete(key);
      } else created.outcome = outcome;
      for (const w of created.waiters.splice(0)) outcome.ok ? this.#reply(w.conn, w.id, outcome.value, sessionId) : this.#replyError(w.conn, w.id, outcome.error, sessionId);
    };
    try {
      work(done);
    } catch (error) {
      table.delete(key);
      throw error;
    }
  }

  /** One handler per client method; a method without one fails the type check. */
  readonly #handlers: Handlers = {
    "sessions/list": (c, p) => this.#list(c.conn, c.id, p),
    "sessions/watch": (c, p) => {
      c.client.watching = p.watch;
      const cursor = this.#listCursor();
      const reset = p.after !== undefined && (p.after.epoch !== cursor.epoch || p.after.seq !== cursor.seq);
      this.#reply(c.conn, c.id, { cursor, reset });
    },
    "sessions/import": (c, p) => this.#import(c.conn, c.id, p),
    "session/create": (c, p) => this.#create(c.conn, c.id, p),
    "session/resume": this.#inSession((c, s, p) => this.#idempotent(this.#bridgeIdem, c.conn, c.id, p.idempotency_key, p, s.id, (done) => this.#resume(s, p, done))),
    "session/close": this.#inSession((c, s, p) => this.#idempotent(s.idem, c.conn, c.id, p.idempotency_key, p, s.id, (done) => this.#close(s, p.mode, p.ext, done))),
    "session/adopt": this.#inSession((c, s, p) => this.#idempotent(this.#bridgeIdem, c.conn, c.id, p.idempotency_key, p, s.id, (done) => this.#adopt(s, p, done))),
    "hosts/list": () => {
      throw abpError("capability_missing", "this bridge is not an aggregator", { capability: "bridge.hosts@1" });
    },
    "session/subscribe": this.#inSession((c, s, p) => this.#subscribe(c.client, c.id, s, p)),
    "session/unsubscribe": this.#inSession((c, s) => {
      c.client.subs.delete(s.id);
      this.#muxOut(this.#mux.detach(c.conn, s.id));
      this.#reply(c.conn, c.id, {}, s.id);
    }),
    "session/history": this.#inSession((c, s, p) => this.#history(c.client, c.id, s, p)),
    "session/turn": this.#inSession((c, s, p) => {
      if (p.epoch !== s.tl.epoch) throw abpError("epoch_changed", "the timeline has a new epoch");
      const turn = s.tl.turns.get(p.turn);
      if (!turn) throw abpError("unknown_turn", `no turn ${p.turn}`);
      const request = this.#request({ kind: "turn", session: s.id, conn: c.conn, id: c.id, turn: turn.id });
      this.#out.push({ type: "read_turns", session: s.id, request, epoch: s.tl.epoch, before_pos: turn.pos + 1, limit: 1 });
    }),
    "session/set_meta": this.#inSession((c, s, p) =>
      this.#idempotent(s.idem, c.conn, c.id, p.idempotency_key, p, s.id, (done) => {
        this.#setMeta(s, p);
        done({ ok: true, value: {} });
      }),
    ),
    "session/prompt": this.#inSession((c, s, p) => {
      // Text starting with `/` is a slash command, typed as it is; one that opens a picker in the terminal is refused (6.1).
      const slash = /^\/(\S+)/.exec(inputText(p.parts));
      const named = slash ? s.tl.session.commands?.find((command) => command.name === slash[1]) : undefined;
      if (named?.interactive && !s.tl.inputs.has(p.input_id)) throw abpError("command_interactive", `/${named.name} opens a screen in the terminal: use session/set_config or session/command`);
      this.#acceptInput(c.conn, c.id, s, {
        kind: "prompt",
        input_id: p.input_id,
        parts: p.parts,
        ...(p.ext ? { ext: p.ext } : {}),
        ...(p.when_busy ? { when_busy: p.when_busy } : {}),
        ...(p.expected_run === undefined ? {} : { expected_run: p.expected_run }),
      });
    }),
    "session/steer": this.#inSession((c, s, p) => {
      const running = s.tl.runningTurn();
      if (s.tl.session.state.activity !== "working" || !running) throw abpError("not_working", "the agent is not working");
      if (p.turn !== undefined && p.turn !== running.id) throw abpError("not_working", `turn ${p.turn} is not the running turn`);
      if (s.tl.openInteractions().length > 0 || s.screenState?.dialog || s.screenState?.blocker) throw abpError("interaction_pending", "answer the pending interaction first");
      this.#acceptInput(c.conn, c.id, s, {
        kind: "steer",
        input_id: p.input_id,
        parts: p.parts,
        turn: running.id,
        ...(p.ext ? { ext: p.ext } : {}),
        ...(p.expected_run === undefined ? {} : { expected_run: p.expected_run }),
      });
    }),
    "session/interrupt": this.#inSession((c, s, p) => this.#idempotent(s.idem, c.conn, c.id, p.idempotency_key, p, s.id, (done) => this.#interrupt(s, p.turn, p.ext, done))),
    "session/agent_message": this.#inSession((c, s, p) => {
      this.#idempotent(s.idem, c.conn, c.id, p.idempotency_key, p, s.id, (done) => {
        const factory = s.facet.input.agent_message;
        if (!factory) throw abpError("capability_missing", "cannot message a sub-agent here", { capability: "session.agent_message@1" });
        checkAgentMessage(s.tl.session, p.agent);
        this.#checkSize([{ type: "text", text: p.text }], undefined);
        const strategy = this.#plan(s, "agent_message", () => factory(this.#inputContext(s), { agent: p.agent, text: p.text }));
        this.#enqueueRun(
          s,
          this.#newRun("agent_message", strategy, { kind: "agent_message" }, (step) => {
            if (step.type !== "done") return done(this.#outcome(step, () => ({})));
            const receipt = COMMAND_RESULTS["session/agent_message"].safeParse(step.value);
            done(receipt.success ? { ok: true, value: receipt.data } : { ok: false, error: abpError("adapter_failed", "missing sub-agent delivery state") });
          }),
        );
      });
    }),
    "session/background_stop": this.#inSession((c, s, p) => {
      this.#idempotent(s.idem, c.conn, c.id, p.idempotency_key, p, s.id, (done) => {
        const factory = s.facet.input.background_stop;
        if (!factory) throw abpError("capability_missing", "cannot stop background work here", { capability: "session.background_stop@1" });
        const target = stopTarget(s.tl.session, p);
        const strategy = this.#plan(s, "background_stop", () => factory(this.#inputContext(s), target));
        this.#enqueueRun(
          s,
          this.#newRun("background_stop", strategy, { kind: "background_stop" }, (step) => done(this.#outcome(step, () => ({})))),
        );
      });
    }),
    "input/cancel": this.#inSession((c, s, p) => this.#inputCancel(c.conn, c.id, s, p.input_id, p.all)),
    "input/resume": this.#inSession((c, s, p) => {
      this.#resumeQueue(s, p.retry);
      this.#reply(c.conn, c.id, {}, s.id);
    }),
    "input/send_now": this.#inSession((c, s, p) => this.#inputSendNow(c.conn, c.id, s, p.input_id)),
    "session/rewind": this.#inSession((c, s, p) => this.#rewind(c.conn, c.id, s, p)),
    "session/fork": this.#inSession((c, s, p) => this.#fork(c.conn, c.id, s, p)),
    "session/set_config": this.#inSession((c, s, p) => this.#idempotent(s.idem, c.conn, c.id, p.idempotency_key, p, s.id, (done) => this.#setConfig(c.conn, c.id, s, p, done))),
    "session/command": this.#inSession((c, s, p) => {
      const known = s.tl.session.commands?.find((command) => command.name === p.name);
      if (!known) throw abpError("command_unknown", `no command /${p.name}`);
      if (known.interactive) throw abpError("command_interactive", `/${p.name} opens a screen in the terminal`);
      this.#acceptInput(c.conn, c.id, s, {
        kind: s.facet.input.command ? "command" : "prompt",
        input_id: p.input_id,
        parts: [],
        command: { name: p.name, ...(p.args === undefined ? {} : { args: p.args }) },
        ...(p.ext ? { ext: p.ext } : {}),
        ...(p.expected_run === undefined ? {} : { expected_run: p.expected_run }),
      });
    }),
    "session/action": this.#inSession((c, s, p) => this.#action(c.conn, c.id, s, p)),
    "interaction/respond": this.#inSession((c, s, p) => this.#idempotent(s.idem, c.conn, c.id, p.idempotency_key, p, s.id, (done) => this.#respond(s, p, undefined, done))),
    "interaction/approve_edited": this.#inSession((c, s, p) =>
      this.#idempotent(s.idem, c.conn, c.id, p.idempotency_key, p, s.id, (done) =>
        this.#respond(s, { session: p.session, interaction: p.interaction, occurrence: p.occurrence, ...(p.ext ? { ext: p.ext } : {}) }, p.edited_input, done),
      ),
    ),
    "interaction/release": this.#inSession((c, s, p) => this.#release(c.conn, c.id, s, p.interaction, p.occurrence)),
    "item/content": this.#inSession((c, s, p) => this.#itemContent(c.conn, c.id, s, p)),
    "terminal/attach": this.#inSession((c, s) => this.#attach(c.client, c.id, s)),
    "terminal/detach": this.#inSession((c, s) => {
      this.#muxOut(this.#mux.detach(c.conn, s.id));
      this.#reply(c.conn, c.id, {}, s.id);
    }),
    "terminal/resize": this.#inSession((c, s, p) => {
      if (!this.#mux.has(s.id)) throw abpError("no_terminal", "the session has no terminal");
      const result = this.#mux.clientResize(c.conn, s.id, p.cols, p.rows, this.#nowMs, p.display);
      if (result === "not_controller") throw abpError("not_controller", "take control of the terminal first");
      this.#muxOut(result);
      this.#reply(c.conn, c.id, {}, s.id);
    }),
    "terminal/take_control": this.#inSession((c, s, p) => {
      if (!this.#mux.has(s.id)) throw abpError("no_terminal", "the session has no terminal");
      const result = this.#mux.takeControl(c.conn, s.id, p, this.#nowMs);
      if (result === "not_controller") throw abpError("not_controller", "the local user is typing");
      this.#muxOut(result);
      const attached = this.#mux.channelOf(c.conn, s.id);
      // A client that was not attached gets the answer naming its channel first, then the picture (as with terminal/attach).
      const channel = attached ?? this.#attachChannel(c.client, s, true);
      this.#reply(c.conn, c.id, this.#terminalInfo(s, channel) as unknown as JsonValue, s.id);
      if (attached === undefined) this.#sendPicture(c.client, s);
    }),
  };

  // ------------------------------------------------------------------ subscribe, snapshots, replays, history

  #subscribe(client: Client, id: RequestId, s: S, params: CommandParams<"session/subscribe">): void {
    if (params.filter && !Object.hasOwn(s.tl.session.capabilities, "sync.filter@1")) {
      throw abpError("capability_missing", "filters need sync.filter@1", { capability: "sync.filter@1" });
    }
    if (params.fold && !Object.hasOwn(s.tl.session.capabilities, "history.fold@1")) {
      throw abpError("capability_missing", "folding needs history.fold@1", { capability: "history.fold@1" });
    }
    const terminal = params.terminal === true && this.#mux.has(s.id);
    if (params.terminal && !Object.hasOwn(s.tl.session.capabilities, "terminal.view@1") && this.#mux.has(s.id)) {
      throw abpError("capability_missing", "the terminal needs terminal.view@1", { capability: "terminal.view@1" });
    }
    const sub: Sub = { ...(params.filter ? { filter: params.filter } : {}), catchUp: new CatchUp(), reset: false };
    client.subs.set(s.id, sub);
    this.#muxOut(this.#mux.detach(client.conn, s.id));
    const io = this.#catchUpIo(client, s, sub, id, terminal);
    const after = params.after;
    const reset =
      after === undefined
        ? undefined
        : resetReasonFor(after, s.tl, {
            ...(s.lostSeq === undefined ? {} : { lostSeq: s.lostSeq }),
            replayMax: this.#cfg("replay_max", 500),
            ...(s.epochReason === "rewound" ? { rewound: true } : {}),
          });
    if (after === undefined || reset) {
      return sub.catchUp.snapshot(
        io,
        this.#snapshotPlan(client, id, s, { terminal, ...(reset ? { reset } : {}), ...(params.tail_turns === undefined ? {} : { tail: params.tail_turns }), fold: params.fold === true }),
      );
    }
    sub.catchUp.replay(io, after);
  }

  /** What a subscriber's catch-up does on this bridge: its reads, its answers, its events. */
  #catchUpIo(client: Client, s: S, sub: Sub, id: RequestId, terminal: boolean): CatchUpIo<SnapshotPending> {
    return {
      get tl() {
        return s.tl;
      },
      get olderTurns() {
        return s.tl.turns.size > 0;
      },
      filtered: sub.filter !== undefined,
      lost: (seq) => s.lostSeq !== undefined && s.lostSeq > seq,
      plan: (reset, like) => this.#snapshotPlan(client, id, s, { terminal, ...(reset ? { reset } : {}), ...(like ? { tail: like.tail, fold: like.fold } : {}) }),
      readTurns: (plan) => {
        const request = this.#request(plan);
        this.#out.push({ type: "read_turns", session: s.id, request, epoch: s.tl.epoch, limit: plan.tail });
        return request;
      },
      readEvents: (from, to) => {
        const request = this.#request({ kind: "replay", session: s.id, conn: client.conn, id, after: from - 1, to, terminal });
        this.#out.push({ type: "read_events", session: s.id, request, epoch: s.tl.epoch, from, to });
        return request;
      },
      snapshot: (page, plan, emptyBefore) => this.#replySnapshot(client, s, sub, plan, page, emptyBefore),
      replay: () => this.#replyReplay(client, id, s, terminal),
      event: (envelope, known) => this.#sendEnvelope(client.conn, envelope, known, sub.filter),
      synced: () => this.#send(client.conn, notification("session/synced", { session: s.id, cursor: s.tl.cursor }), s.id),
    };
  }

  #replyReplay(client: Client, id: RequestId, s: S, terminal: boolean): void {
    const channel = terminal ? this.#attachChannel(client, s, true) : undefined;
    const info = channel === undefined ? undefined : this.#terminalInfo(s, channel);
    this.#reply(client.conn, id, { mode: "replay", cursor: s.tl.cursor, ...(info ? { terminal: info } : {}) } as unknown as JsonValue, s.id);
    if (channel !== undefined) this.#sendPicture(client, s);
  }

  /** A snapshot planned now: the session object, open interactions and inputs as they are; its turns come from the projection. */
  #snapshotPlan(client: Client, id: RequestId, s: S, options: { terminal: boolean; reset?: ResetReason; tail?: number; fold?: boolean }): SnapshotPending {
    const status = Object.hasOwn(client.caps, "session.status@1") ? s.status : undefined;
    return {
      kind: "snapshot",
      session: s.id,
      conn: client.conn,
      id,
      cursor: s.tl.cursor,
      sessionObject: s.tl.session,
      open: s.tl.openInteractions(),
      inputs: s.tl.openInputs(),
      ...(status ? { status } : {}),
      tail: options.tail ?? this.#cfg("tail_turns", 20),
      fold: options.fold === true,
      ...(options.reset ? { reset: options.reset } : {}),
      terminal: options.terminal,
    };
  }

  #replySnapshot(client: Client, s: S, sub: Sub, pending: SnapshotPending, page: TurnPage, emptyBefore?: number): void {
    const snapshot: SessionSnapshot = snapshotFromPage(page, {
      session: pending.sessionObject,
      cursor: pending.cursor,
      open: pending.open,
      inputs: pending.inputs,
      ...(pending.status ? { status: pending.status } : {}),
      ...(sub.filter ? { filter: sub.filter } : {}),
      fold: pending.fold,
      ...(emptyBefore === undefined ? {} : { emptyBefore }),
      maxBytes: Math.floor(this.#maxPayload / 2),
    });
    const channel = pending.terminal ? this.#attachChannel(client, s, true) : undefined;
    const info = channel === undefined ? undefined : this.#terminalInfo(s, channel);
    this.#reply(client.conn, pending.id, { mode: "snapshot", snapshot, ...(pending.reset ? { reset: pending.reset } : {}), ...(info ? { terminal: info } : {}) } as unknown as JsonValue, s.id);
    if (channel !== undefined) this.#sendPicture(client, s);
  }

  #history(client: Client, id: RequestId, s: S, params: CommandParams<"session/history">): void {
    if (params.epoch !== s.tl.epoch) throw abpError("epoch_changed", "the timeline has a new epoch: subscribe again");
    const token = parsePageToken(params.before);
    if (!token || token.epoch !== s.tl.epoch) throw invalidParams("bad page token");
    if (params.fold && !Object.hasOwn(s.tl.session.capabilities, "history.fold@1")) throw abpError("capability_missing", "folding needs history.fold@1", { capability: "history.fold@1" });
    if (params.filter && !Object.hasOwn(s.tl.session.capabilities, "sync.filter@1")) throw abpError("capability_missing", "filters need sync.filter@1", { capability: "sync.filter@1" });
    const request = this.#request({
      kind: "history",
      session: s.id,
      conn: client.conn,
      id,
      fold: params.fold === true,
      ...(params.filter ? { filter: params.filter } : {}),
      ...(token.itemBefore === undefined ? {} : { itemBefore: token.itemBefore }),
    });
    this.#out.push({ type: "read_turns", session: s.id, request, epoch: s.tl.epoch, before_pos: token.beforePos, limit: params.turns ?? this.#cfg("history_page_turns", 20) });
  }

  /**
   * A history page (5.3): whole turns, at most half of `max_frame_payload`.
   * A turn too large for that is cut by bytes into several pages, the token
   * pointing inside it.
   */
  #historyRead(s: S, pending: Extract<Pending, { kind: "history" }>, page: TurnPage): void {
    const result: HistoryResult = historyFromPage(page, {
      epoch: s.tl.epoch,
      maxBytes: Math.floor(this.#maxPayload / 2),
      ...(pending.itemBefore === undefined ? {} : { itemBefore: pending.itemBefore }),
      ...(pending.filter ? { filter: pending.filter } : {}),
      fold: pending.fold,
    });
    this.#reply(pending.conn, pending.id, result as unknown as JsonValue, s.id);
  }

  // ------------------------------------------------------------------ item/content

  #itemContent(conn: string, id: RequestId, s: S, params: CommandParams<"item/content">): void {
    const meta = s.tl.items.get(params.item);
    if (!meta) throw abpError("unknown_item", `no item ${params.item}`);
    const turn = s.tl.turns.get(meta.turn);
    if (!turn) throw abpError("unknown_item", `no item ${params.item}`);
    const max = Math.min(1 << 20, Math.floor(this.#maxPayload / 2));
    const request = this.#request({ kind: "content_item", session: s.id, conn, id, item: params.item, field: params.field, offset: params.offset ?? 0, length: Math.min(params.length ?? max, max) });
    this.#out.push({ type: "read_turns", session: s.id, request, epoch: s.tl.epoch, before_pos: turn.pos + 1, limit: 1 });
  }

  #contentItem(s: S, pending: Extract<Pending, { kind: "content_item" }>, item: Item): void {
    const value = itemField(item, pending.field);
    if (value === undefined) return this.#replyError(pending.conn, pending.id, invalidParams(`the item has no field ${pending.field}`), s.id);
    if (typeof value === "object" && value !== null && (value as { truncated?: string }).truncated === "agent") {
      return this.#replyError(pending.conn, pending.id, abpError("truncated_by_agent", "the agent kept only this much"), s.id);
    }
    const records = item.source.records ?? [];
    if (typeof value === "object" && value !== null && (value as { truncated?: string }).truncated === "bridge" && records.length > 0) {
      const from = Math.min(...records);
      const to = Math.max(...records);
      const request = this.#request({ kind: "content_raw", session: s.id, conn: pending.conn, id: pending.id, item, field: pending.field, offset: pending.offset, length: pending.length });
      this.#out.push({ type: "read_raw", session: s.id, request, from, to });
      return;
    }
    this.#replyContent(s, pending.conn, pending.id, itemFieldText(value), pending.offset, pending.length);
  }

  /** The original of a cut field: the records it came from, decoded again by a fresh decoder. */
  #contentRaw(s: S, pending: Extract<Pending, { kind: "content_raw" }>, records: readonly RawRecord[]): void {
    const found = decodeItemFromRaw(this.#makeDecoder(s.agent, s.facet, s.profile, s.decoderName), pending.item, records, (error) => this.#adapterFailed(s, error));
    const value = found ? itemField(found, pending.field) : undefined;
    if (value === undefined) return this.#replyError(pending.conn, pending.id, abpError("store_failed", "the original could not be recovered from the raw records"), s.id);
    this.#replyContent(s, pending.conn, pending.id, itemFieldText(value), pending.offset, pending.length);
  }

  #replyContent(s: S, conn: string, id: RequestId, text: string, offset: number, length: number): void {
    this.#reply(conn, id, sliceItemContent(text, offset, length) as unknown as JsonValue, s.id);
  }

  // ------------------------------------------------------------------ the session list

  #list(conn: string, id: RequestId, params: CommandParams<"sessions/list">): void {
    this.#requireBridge("bridge.sessions@1");
    if (params.host !== undefined && this.#config.host && params.host !== this.#config.host.id) throw invalidParams("this bridge is another host");
    // The table is never behind a list: summaries that changed are written first, whatever the 250 ms window; the others are not touched.
    for (const s of this.#dirtySummaries) this.#flushSummary(s, true);
    const limit = params.limit ?? 50;
    const archived = params.archived ?? "active";
    const request = this.#request({ kind: "list", conn, id, limit });
    this.#out.push({
      type: "list_summaries",
      request,
      query: {
        ...(params.host === undefined ? {} : { host: params.host }),
        ...(params.workspace === undefined ? {} : { workspace: params.workspace }),
        ...(archived === "all" ? {} : { archived: archived === "archived" }),
        ...(params.before === undefined ? {} : { before: params.before }),
        limit,
      },
    });
  }

  #summariesListed(request: string, page: SummaryPage): void {
    const pending = this.#takePending(request);
    if (pending?.kind === "upgrade_summary") {
      const s = this.#sessions.get(pending.session);
      if (!s?.head) return;
      const summary = page.summaries.find((entry) => entry.id === s.id);
      if (!summary && page.next !== undefined) return this.#upgradeSummary(s, s.head, pending.saved, page.next);
      return this.#upgradeDecoder(s, s.head.epoch, pending.saved, summary?.created_at);
    }
    if (pending?.kind !== "list") return;
    // Live sessions: the bridge's own summary is newer than the table's.
    const sessions = page.summaries.map((summary) => {
      const s = this.#sessions.get(summary.id);
      return s ? this.#summary(s) : summary;
    });
    this.#reply(pending.conn, pending.id, { sessions, ...(page.next === undefined ? {} : { next: page.next }), cursor: this.#listCursor() } as unknown as JsonValue);
  }

  #summariesFailed(request: string, reason: string, unavailable: boolean): void {
    const pending = this.#takePending(request);
    if (pending?.kind === "upgrade_summary") {
      const s = this.#sessions.get(pending.session);
      if (!s?.head) return;
      if (unavailable) return this.#waitForHistory(s, reason);
      this.#diagnostic({
        code: "summary_unreadable",
        severity: "warning",
        session: s.id,
        message: `The stored summary could not be read (${reason}). Using the session's open time as its creation time.`,
      });
      return this.#upgradeDecoder(s, s.head.epoch, pending.saved);
    }
    if (pending?.kind === "list") this.#replyError(pending.conn, pending.id, abpError("store_failed", reason, { retryable: true }));
  }

  // ------------------------------------------------------------------ metadata

  #setMeta(s: S, params: { title?: string | null | undefined; archived?: boolean | undefined; ext?: ExtPatch | undefined }): void {
    this.#checkExt(params.ext);
    const patch: SessionPatch = {};
    if (params.title !== undefined) {
      if (params.title === null) {
        if (s.tl.session.title_source === "user") {
          patch.title = null;
          patch.title_source = null;
        }
      } else {
        patch.title = params.title;
        patch.title_source = "user";
      }
    }
    if (params.archived !== undefined) patch.archived_at = params.archived ? (s.tl.session.archived_at ?? this.#at()) : null;
    if (params.ext) {
      const merged = mergeExt(s.tl.session.ext, params.ext);
      if (!jsonEqual(merged, s.tl.session.ext)) patch.ext = params.ext;
    }
    if (this.#patch(s, patch)) this.#appendRaw(s, "input", { text: JSON.stringify({ kind: "meta", patch }) }, { label: "meta" });
    this.#flushSummary(s, true);
  }

  // ------------------------------------------------------------------ actions, interrupts and the queue

  #action(conn: string, id: RequestId, s: S, params: CommandParams<"session/action">): void {
    const action = s.tl.session.actions?.find((a) => a.id === params.action);
    if (!action?.available) throw abpError("action_unavailable", action?.unavailable_reason ?? `no action ${params.action}`);
    if (params.ext && params.input_id === undefined) throw invalidParams("`ext` needs `input_id`: an action that types nothing produces no record");
    const factory = s.facet.input.action;
    if (!factory) throw abpError("action_unavailable", `${s.agent.name} cannot do actions in this form`);
    if (params.input_id !== undefined) {
      return this.#acceptInput(
        conn,
        id,
        s,
        {
          kind: "action",
          input_id: params.input_id,
          parts: [{ type: "text", text: action.label }],
          action: { id: action.id, ...(params.params ? { params: params.params } : {}) },
          ...(params.ext ? { ext: params.ext } : {}),
        },
        (receipt) => ({ input: receipt as unknown as JsonValue }),
      );
    }
    this.#idempotent(s.idem, conn, id, params.idempotency_key, params, s.id, (done) => {
      const strategy = this.#plan(s, "action", () => factory(this.#inputContext(s), { action, ...(params.params ? { params: params.params } : {}) }));
      this.#enqueueRun(
        s,
        this.#newRun("action", strategy, { kind: "action" }, (step) => done(this.#outcome(step, () => ({})))),
      );
    });
  }

  /** A run's final step as a method outcome. */
  #outcome(step: Step, value: () => JsonValue): { ok: true; value: JsonValue } | { ok: false; error: RpcError } {
    if (step.type === "done") return { ok: true, value: value() };
    if (step.type === "abort") {
      const { reason, message } = step.abort;
      const name =
        reason === "unexpected" || reason === "dialog_gone" || reason === "timed_out" || reason === "rejected" || reason === "local_input" || reason === "cancelled"
          ? reason === "cancelled"
            ? "unexpected"
            : reason
          : reason;
      return { ok: false, error: abpError(name, message ?? `input aborted: ${reason}`) };
    }
    return { ok: false, error: abpError("unexpected", "the step machine stopped") };
  }

  #interrupt(s: S, turn: string | undefined, ext: Ext | undefined, done: (outcome: { ok: true; value: JsonValue } | { ok: false; error: RpcError }) => void): void {
    const running = s.tl.runningTurn();
    const state = s.tl.session.state;
    if ((state.activity !== "working" && state.activity !== "waiting") || !running) {
      if (state.background?.count) throw abpError("only_background", "only background work is running");
      throw abpError("not_working", "the agent is not working");
    }
    if (turn !== undefined && turn !== running.id) throw abpError("not_working", `turn ${turn} is not running`);
    const factory = s.facet.input.interrupt;
    if (!factory) throw abpError("capability_missing", "the agent cannot be interrupted here", { capability: "session.interrupt@1" });
    const edit = s.facet.input.editQueue;
    const rows = this.#queueCard(s)?.interrupt === "return" && edit && this.#composerFree(s) ? this.#nativeRows(s) : [];
    let interrupted = false;
    const strategy = this.#plan(s, "interrupt", () => {
      const interrupt = factory(this.#inputContext(s), { turn: running.id });
      if (!rows.length || !edit) return interrupt;
      const recover = this.#guardEdit(s, rows, edit(this.#inputContext(s), { action: "return", ...this.#editContent(s, rows) }));
      return sequence(interrupt, {
        step: (obs) => {
          interrupted = true;
          return recover.step(obs);
        },
      });
    });
    if (rows.length) s.editingQueue = true;
    this.#enqueueRun(
      s,
      this.#newRun("interrupt", strategy, { kind: "interrupt", turn: running.id, ...(ext && { ext }) }, (step, run) => {
        if (interrupted || step.type === "done") {
          for (const interaction of s.tl.openInteractions()) {
            if (interaction.turn === running.id) {
              this.#updateInteraction(s, {
                ...interaction,
                state: "cancelled",
                resolution: { outcome: "cancelled", cancel_reason: s.tl.session.close ? "session_closed" : "interrupted", by: { route: "client" }, at: this.#at() },
              });
            }
          }
        }
        if (rows.length) delete s.editingQueue;
        const returned = step.type === "done" ? this.#withdraw(s, rows, true) : [];
        if (rows.length) this.#observeQueue(s, interrupted && run.wrote ? rows : []);
        done(this.#outcome(interrupted ? { type: "done" } : step, () => (returned.length ? ({ returned } as unknown as JsonValue) : {})));
      }),
    );
  }

  #inputCancel(conn: string, id: RequestId, s: S, inputId: string, all = false): void {
    const input = s.tl.inputs.get(inputId);
    if (!input) throw abpError("unknown_input", `no input ${inputId}`);
    if (input.native) return this.#editNative(conn, id, s, inputId, "cancel", all);
    if (input.state !== "queued" && input.state !== "unknown") throw abpError("input_not_editable", `input ${inputId} is ${input.state}`);
    s.queue = s.queue.filter((q) => q !== inputId);
    this.#setInput(s, inputId, { state: "cancelled" });
    if (s.tl.session.queue_paused?.input_id === inputId) this.#patch(s, { queue_paused: null });
    this.#renumber(s);
    this.#reply(conn, id, {}, s.id);
    this.#advanceQueue(s);
  }

  #inputSendNow(conn: string, id: RequestId, s: S, inputId: string): void {
    const input = s.tl.inputs.get(inputId);
    if (!input) throw abpError("unknown_input", `no input ${inputId}`);
    if (input.state !== "queued") throw abpError("input_not_editable", `input ${inputId} is ${input.state}`);
    if (this.#sendPaused(s) || s.startupDeadline !== undefined) throw abpError("not_idle", "the queue is waiting for an earlier input");
    if (input.native) return this.#editNative(conn, id, s, inputId, "promote", true);
    const working = s.tl.session.state.activity === "working";
    const awaitingWrite = s.tl.openInputs().some((i) => i.state === "sending" && !i.native && !s.inputPlans.get(i.id)?.emptyAfterWrite);
    if (
      this.#queueCard(s)?.recall &&
      (awaitingWrite || !this.#composerFree(s, true) || s.queue.find((id) => !s.tl.inputs.get(id)?.native) !== inputId || (working && s.inputPlans.get(inputId)?.kind !== "prompt"))
    )
      throw abpError("not_idle", "the terminal is not available");
    if (working) {
      this.#require(s, "session.steering@1");
      const plan = s.inputPlans.get(inputId);
      const running = s.tl.runningTurn();
      if (plan) s.inputPlans.set(inputId, { ...plan, kind: "steer", ...(running ? { turn: running.id } : {}) });
    } else if (!this.#canSend(s)) {
      throw abpError("not_idle", "the agent is not free", { current: s.tl.session.state as unknown as JsonValue });
    }
    s.queue = s.queue.filter((q) => q !== inputId);
    this.#renumber(s);
    this.#reply(conn, id, {}, s.id);
    this.#startSending(s, inputId);
  }

  // ------------------------------------------------------------------ rewind and fork

  #rewind(conn: string, id: RequestId, s: S, params: CommandParams<"session/rewind">): void {
    if (params.preview) {
      if (params.to === undefined) throw invalidParams("a preview needs `to`");
      const target = s.tl.turns.get(params.to);
      if (!target) throw abpError("unknown_turn", `no turn ${params.to}`);
      const removed = this.#rewindTurns(
        s,
        s.tl.orderedTurns().filter((t) => t.pos >= target.pos),
      );
      const plan = this.#terminal(s)?.rewindPlan?.(removed);
      const token = previewToken("session/rewind", s.tl.cursor, target.id);
      s.previews.set(token, {
        kind: "rewind",
        epoch: s.tl.epoch,
        seq: s.tl.seq,
        to: target.id,
        files: plan?.files ?? [],
        removed,
        ...(plan?.returns_text === undefined ? {} : { returns: plan.returns_text }),
      });
      return this.#reply(conn, id, { token, turns: removed.map((t) => t.id), files: [...(plan?.files ?? [])], ...(plan?.returns_text === undefined ? {} : { returns_text: plan.returns_text }) }, s.id);
    }
    if (params.token === undefined) throw invalidParams("confirming needs the preview `token`");
    const token = params.token;
    this.#idempotent(s.idem, conn, id, params.idempotency_key, params, s.id, (done) => {
      const preview = s.previews.get(token);
      if (preview?.kind !== "rewind" || preview.epoch !== s.tl.epoch || preview.seq !== s.tl.seq) throw abpError("preview_stale", "the timeline changed since the preview");
      this.#requireIdle(s);
      const files = params.files ?? "keep";
      if (params.files !== undefined && !(preview.files ?? []).includes(params.files)) throw invalidParams(`the agent offers ${JSON.stringify(preview.files)}`);
      const factory = s.facet.input.rewind;
      if (!factory) throw abpError("capability_missing", "the agent cannot rewind here", { capability: "session.rewind@1" });
      const resend = params.resend;
      if (resend) this.#checkSize(resend.parts, resend.ext);
      s.previews.delete(token);
      // The timeline did not change since the preview: its turns are still the ones that go.
      const removed = preview.removed ?? [];
      const text = resend ? this.#inputText(s, resend.parts) : undefined;
      const strategy = this.#plan(s, "rewind", () =>
        factory(this.#inputContext(s), { to: preview.to!, files, removed, ...(resend ? { resend: { input_id: resend.input_id, parts: resend.parts, text: text! } } : {}) }),
      );
      if (resend) {
        // The resent input is tracked like any other (its text is typed by the rewind step machine).
        const at = this.#at();
        const input: PendingInput = { id: resend.input_id, rev: 1, kind: "prompt", parts: resend.parts, state: "sending", created_at: at, updated_at: at, ...(resend.ext ? { ext: resend.ext } : {}) };
        s.inputPlans.set(input.id, { kind: "prompt", parts: resend.parts, text: text! });
        this.#emit(s, { type: "input_updated", input });
      }
      this.#enqueueRun(
        s,
        this.#newRun(
          "rewind",
          strategy,
          { kind: "rewind", ...(resend ? { input_id: resend.input_id, text: text!, ...(resend.ext ? { ext: resend.ext } : {}) } : {}) },
          (step, run) => {
            // Recorded for decoders whose agent shows a rewind in its records only with the next message.
            if (step.type === "done") this.#appendRaw(s, "input", { text: JSON.stringify({ kind: "rewind", action: "done", to: preview.to! }) }, { label: "rewind" });
            if (resend) {
              if (step.type === "done") this.#awaitDelivery(s, resend.input_id);
              else this.#setInput(s, resend.input_id, run.wrote ? { state: "unknown" } : { state: "failed", error: { name: "rejected", message: "the rewind did not happen" } });
            }
            const receipt = resend ? s.tl.inputs.get(resend.input_id) : undefined;
            done(this.#outcome(step, () => (receipt ? { input: this.#receipt(receipt, false) as unknown as JsonValue } : {}) as JsonValue));
          },
          resend?.input_id,
        ),
      );
    });
  }

  /**
   * Rewinding (and forking from an earlier turn) needs the agent idle: no
   * turn running, no interaction waiting. Otherwise `not_idle`, with the
   * session's state, and nothing is done; a client interrupts first.
   */
  #requireIdle(s: S): void {
    const state = s.tl.session.state;
    if (this.#busy(state) || state.turn !== undefined || s.tl.openInteractions().length > 0)
      throw abpError("not_idle", "the agent is working: interrupt it first", { current: state as unknown as JsonValue });
  }

  /** The agent is not free to take an input now: starting up, working on a turn, or waiting on an interaction. */
  #busy(state: SessionState): boolean {
    return state.presence === "starting" || state.activity === "working" || state.activity === "waiting";
  }

  /** Turns a rewind removes, oldest first (the caller passes `orderedTurns()`), each with the first prompt it recorded. */
  #rewindTurns(s: S, turns: readonly Turn[]): RewindTurn[] {
    return turns.map((t) => {
      const prompt = s.tl.prompts.get(t.id);
      return prompt === undefined ? t : { ...t, prompt };
    });
  }

  #fork(conn: string, id: RequestId, s: S, params: CommandParams<"session/fork">): void {
    if (params.preview) {
      const latest = s.tl.latestTurn();
      const at = params.at === undefined ? latest : s.tl.turns.get(params.at);
      if (params.at !== undefined && !at) throw abpError("unknown_turn", `no turn ${params.at}`);
      const forkParams = s.tl.session.capabilities["session.fork@1"] as ForkParams | undefined;
      if (params.at !== undefined && at !== latest && !forkParams?.at_turn) throw abpError("invalid_target", "this agent forks only from the latest turn");
      const token = previewToken("session/fork", s.tl.cursor, at?.id);
      // The turns after the fork point: the new process goes back over them (a fork from an earlier turn).
      const ordered = s.tl.orderedTurns();
      const turns = at ? ordered.filter((t) => t.pos <= at.pos).length : 0;
      const removed = at && at !== latest ? this.#rewindTurns(s, ordered.slice(turns)) : [];
      s.previews.set(token, { kind: "fork", epoch: s.tl.epoch, seq: s.tl.seq, ...(at ? { at: at.id } : {}), ...(removed.length > 0 ? { removed } : {}) });
      return this.#reply(conn, id, { token, turns, files: "unknown" }, s.id);
    }
    if (params.token === undefined) throw invalidParams("confirming needs the preview `token`");
    const token = params.token;
    this.#idempotent(this.#bridgeIdem, conn, id, params.idempotency_key, params, s.id, (done) => {
      const preview = s.previews.get(token);
      if (preview?.kind !== "fork" || preview.epoch !== s.tl.epoch || preview.seq !== s.tl.seq) throw abpError("preview_stale", "the timeline changed since the preview");
      const native = s.tl.session.native?.id;
      if (native === undefined) throw abpError("not_resumable", "the agent's own session id is not known");
      s.previews.delete(token);
      const lastItem = preview.at === undefined ? undefined : [...s.tl.items.entries()].filter(([, m]) => m.turn === preview.at).sort((a, b) => b[1].pos - a[1].pos)[0]?.[0];
      const origin: Session["origin"] = { kind: "fork", from_session: s.id, ...(lastItem ? { from_item: lastItem } : {}) };
      const settings = continuationConfig(s.tl.session);
      const version = this.#installedVersion(s.agent.id) ?? s.facts.agent_version;
      // From an earlier turn: the agent forks at the latest point, then rewinds the new process to the fork point.
      const later = preview.removed ?? [];
      if (later.length > 0 && !s.facet.input.rewind) throw abpError("invalid_target", "this agent forks only from the latest turn");
      if (later.length > 0) this.#requireIdle(s);
      const rewind = later.length > 0 ? { removed: later, kept: s.tl.turns.size - later.length } : undefined;
      const fail = (reason: string) => {
        s.previews.set(token, preview);
        done({ ok: false, error: abpError("store_failed", reason, { retryable: true }) }, "retry");
      };
      const launch = (history?: ForkHistory) => {
        this.#launchNew(
          s.agent,
          {
            native_session: native,
            mode: "fork",
            origin,
            ...settings,
            ...(s.tl.session.workspace ? { workspace: s.tl.session.workspace } : {}),
            ...(params.first_input ? { first_input: params.first_input } : {}),
            ...(params.ext ? { ext: params.ext } : {}),
            ...(version === undefined ? {} : { version }),
            ...(rewind ? { rewind } : {}),
            ...(history ? { history: { records: history, fail } } : {}),
          },
          done,
        );
      };
      const decoder = s.run.decoder;
      const at = preview.at === undefined ? undefined : s.tl.turns.get(preview.at);
      if (!decoder.forkHistory || !at) return launch();
      readForkHistory(at, s.tl.turns.size - later.length, decoder.forkHistory.bind(decoder), {
        page: (before, page) => {
          const request = this.#request({ kind: "fork_history", session: s.id, page, fail });
          this.#out.push({ type: "read_turns", session: s.id, request, epoch: preview.epoch, before_pos: before, limit: this.#historyPage() });
        },
        raw: (seq, receive) => {
          const request = this.#request({ kind: "fork_attachment", session: s.id, receive, fail });
          this.#out.push({ type: "read_raw", session: s.id, request, from: seq, to: seq });
        },
        fail,
        ready: (history) => {
          if (s.tl.epoch !== preview.epoch || s.tl.seq !== preview.seq) return done({ ok: false, error: abpError("preview_stale", "the timeline changed since the preview") });
          try {
            launch(history);
          } catch (error) {
            done({ ok: false, error: error instanceof RpcError ? error : abpError("launch_failed", "the fork could not be started") });
          }
        },
      });
    });
  }

  // ------------------------------------------------------------------ settings

  #setConfig(conn: string, id: RequestId, s: S, params: { id: string; value: string }, done: (outcome: { ok: true; value: JsonValue } | { ok: false; error: RpcError }) => void): void {
    const option = s.tl.session.config?.find((c) => c.id === params.id);
    if (!option) throw invalidParams(`no setting ${params.id}`);
    if (!option.settable) throw abpError("action_unavailable", `${params.id} cannot be changed now`);
    if (option.choices && !option.choices.some((c) => c.value === params.value)) throw invalidParams(`${params.value} is not a choice of ${params.id}`);
    if (option.value === params.value) return done({ ok: true, value: { config: (s.tl.session.config ?? []) as unknown as JsonValue, restarted: false } });
    if (s.restart !== undefined || s.launching !== undefined) throw abpError("not_idle", "the agent is starting or a setting is already being applied", { retryable: true });
    if (option.applies === "restart") {
      this.#requireBridge("bridge.lifecycle@1");
      if (s.tl.session.native === undefined) throw abpError("not_resumable", "the agent's own session id is not known");
      // The relaunch carries the other settings that apply by restarting, at their current values: launched without them, the agent would go back to its defaults.
      const launchIds = new Set(this.#lifecycle?.agents.find((entry) => entry.id === s.agent.id)?.config?.map((c) => c.id) ?? []);
      const others = Object.fromEntries(
        (s.tl.session.config ?? []).filter((c) => (c.applies === "restart" || launchIds.has(c.id)) && c.id !== params.id && c.value !== undefined).map((c) => [c.id, c.value!]),
      );
      s.restart = { config: { ...others, [params.id]: params.value }, conn, id, phase: "waiting" };
      // The idempotency entry is completed when the restart is done.
      s.restartDone = done;
      return this.#restartWhenIdle(s);
    }
    const factory = s.facet.input.set_config;
    if (!factory) throw abpError("capability_missing", `${params.id} cannot be changed in the running agent`, { capability: "session.config@1" });
    const strategy = this.#plan(s, "change", () => factory(this.#inputContext(s), { id: params.id, value: params.value }));
    this.#enqueueRun(
      s,
      this.#newRun("set_config", strategy, { kind: "set_config" }, (step) => done(this.#outcome(step, () => ({ config: (s.tl.session.config ?? []) as unknown as JsonValue, restarted: false })))),
    );
  }

  /** A restart to apply a setting: once the turn is over and the queue is empty, exit normally, then resume with the new settings. */
  #restartWhenIdle(s: S): void {
    const r = s.restart;
    if (r?.phase !== "waiting") return;
    if (s.tl.session.state.activity === "working" || s.tl.session.state.activity === "waiting" || s.queue.length > 0 || s.runs.length > 0) return;
    r.phase = "exiting";
    this.#exitAgent(s);
  }

  #restartLaunch(s: S): void {
    const r = s.restart;
    if (!r) return;
    r.phase = "launching";
    const done = s.restartDone;
    s.restartDone = undefined;
    s.restart = undefined;
    try {
      this.#relaunch(s, { mode: "resume", config: r.config }, (outcome) => {
        if (!done) return;
        if (!outcome.ok) return done(outcome);
        const config = (s.tl.session.config ?? []).map((c) => (c.id in r.config ? { ...c, value: r.config[c.id]!, value_source: "launch" as const } : c));
        this.#patch(s, { config });
        done({ ok: true, value: { config: config as unknown as JsonValue, restarted: true } });
      });
    } catch (error) {
      if (!(error instanceof RpcError)) throw error;
      this.#setState(s, { presence: "exited" });
      done?.({ ok: false, error });
    }
  }

  /** Runs the adapter's exit step machine; the product stops the process if it takes too long. */
  #exitAgent(s: S): void {
    s.stopAtMs = this.#nowMs + this.#cfg("exit_timeout_ms", 10_000);
    const factory = s.facet.input.exit;
    if (!factory || !this.#mux.terminal(s.id)?.writable) {
      s.stopAtMs = undefined;
      this.#out.push({ type: "stop_agent", session: s.id });
      return;
    }
    try {
      this.#enqueueRun(
        s,
        this.#newRun("exit", factory(this.#inputContext(s)), { kind: "exit" }, (step) => {
          if (step.type === "abort") {
            s.stopAtMs = undefined;
            this.#out.push({ type: "stop_agent", session: s.id });
          }
        }),
      );
    } catch (error) {
      this.#adapterFailed(s, error);
      this.#out.push({ type: "stop_agent", session: s.id });
    }
  }

  // ------------------------------------------------------------------ answering interactions

  /**
   * Checks an answer against the interaction (7.2); throws `invalid_params`
   * or `persist_not_confirmed`. A question set takes one answer per
   * question; with `skip_questions` the answers may leave some questions
   * out (skipped), but never all of them: skipping every question is `decline`.
   */
  #validateAnswer(s: S, interaction: Interaction, params: CommandParams<"interaction/respond">): void {
    const kind = interaction.kind;
    if (kind === "question") {
      if (params.action === "decline" || params.action === "cancel") {
        if (params.answers !== undefined) throw invalidParams("omit answers when declining or cancelling a question");
        return;
      }
      const questions = interaction.questions ?? [];
      const answers = params.answers ?? [];
      const skip = (s.tl.session.capabilities["interaction.question@1"] as AnswerParams | undefined)?.skip_questions === true;
      if (new Set(answers.map((a) => a.question)).size !== answers.length) throw invalidParams("answer each question at most once");
      const unknown = answers.find((a) => !questions.some((q) => q.id === a.question));
      if (unknown) throw invalidParams(`no question ${unknown.question}`);
      if (skip ? answers.length === 0 : answers.length !== questions.length) throw invalidParams(skip ? "answer at least one question; decline skips them all" : "answer every question exactly once");
      for (const q of questions) {
        const a = answers.find((x) => x.question === q.id);
        if (!a) continue;
        const chosen = a.options ?? [];
        if (chosen.some((o) => !(q.options ?? []).some((opt) => opt.id === o))) throw invalidParams(`unknown option for ${q.id}`);
        if (q.mode === "single" && chosen.length > 1) throw invalidParams(`${q.id} takes one option`);
        if (a.text !== undefined && q.mode !== "text" && !q.allow_other) throw invalidParams(`${q.id} takes no text`);
        if ((q.required ?? true) && chosen.length === 0 && (a.text ?? "") === "") throw invalidParams(`${q.id} needs an answer`);
      }
      return;
    }
    if (kind === "form") {
      const values = params.values ?? {};
      if ((params.action ?? "accept") !== "accept") return;
      for (const field of interaction.fields ?? []) {
        const v = values[field.id];
        if (v === undefined || v === null) {
          if (field.required) throw invalidParams(`${field.id} is required`);
          continue;
        }
        const ok =
          field.type === "boolean"
            ? typeof v === "boolean"
            : field.type === "number"
              ? typeof v === "number"
              : field.type === "integer"
                ? Number.isInteger(v)
                : field.type === "choice"
                  ? typeof v === "string" && (field.choices ?? []).some((c) => c.value === v)
                  : field.type === "multi_choice"
                    ? Array.isArray(v) && v.every((x) => typeof x === "string" && (field.choices ?? []).some((c) => c.value === x))
                    : typeof v === "string";
        if (!ok) throw invalidParams(`${field.id} does not fit its type`);
        const size = typeof v === "number" ? v : typeof v === "string" ? v.length : Array.isArray(v) ? v.length : undefined;
        if (size !== undefined && ((field.min !== undefined && size < field.min) || (field.max !== undefined && size > field.max))) throw invalidParams(`${field.id} is out of range`);
      }
      return;
    }
    const option = interaction.options.find((o) => o.id === params.option);
    if (!option) throw invalidParams("choose one of the options");
    if (option.persists && !params.allow_persist) throw abpError("persist_not_confirmed", "this option writes configuration: confirm with allow_persist");
    if (option.requires_text && (params.reason ?? "") === "") throw invalidParams("this option needs a text in `reason`");
  }

  /** `interaction/respond` and `interaction/approve_edited`: first answer wins (7.2). */
  #respond(s: S, params: CommandParams<"interaction/respond">, edited: JsonValue | undefined, done: (outcome: { ok: true; value: JsonValue } | { ok: false; error: RpcError }) => void): void {
    const interaction = s.tl.interactions.get(params.interaction);
    if (!interaction) throw abpError("unknown_interaction", `no interaction ${params.interaction}`);
    if (edited !== undefined) {
      this.#require(s, "interaction.edit_input@1");
      if (interaction.kind !== "permission") throw invalidParams("only permissions can be approved with edited parameters");
    } else {
      const capability = RESPOND_CAPABILITY[interaction.kind];
      if (!capability) throw abpError("capability_missing", `interactions of kind ${interaction.kind} cannot be answered from a client`);
      this.#require(s, capability);
    }
    if (interaction.state === "resolving") throw abpError("interaction_resolving", "another answer is being handed to the agent", { retryable: true });
    if (!interactionOpen(interaction.state)) throw abpError("already_resolved", "already settled", { current: (interaction.resolution ?? { outcome: "cancelled" }) as unknown as JsonValue });
    if (params.occurrence !== interaction.occurrence) throw abpError("stale_request", "the interaction was shown again since");
    if (!interaction.answerable.includes("client")) throw abpError("capability_missing", "this interaction can only be answered in the terminal");
    if (edited === undefined) this.#validateAnswer(s, interaction, params);
    this.#checkExt(params.ext);
    const factory = s.facet.input.respond;
    if (!factory) throw abpError("capability_missing", "the agent cannot be answered here");
    const answerParams = (s.tl.session.capabilities[RESPOND_CAPABILITY[interaction.kind] ?? ""] ?? {}) as AnswerParams;
    const reason = answerParams.accepts_reason ? params.reason : interaction.options.find((o) => o.id === params.option)?.requires_text ? params.reason : undefined;
    const strategy = this.#plan(s, "answer", () =>
      factory(this.#inputContext(s), {
        interaction,
        ...(params.option === undefined ? {} : { option: params.option }),
        ...(params.answers ? { answers: params.answers as Answer[] } : {}),
        ...(reason === undefined ? {} : { reason }),
        ...(params.values ? { values: params.values } : {}),
        ...(params.action ? { action: params.action } : {}),
        ...(params.allow_persist ? { allow_persist: true } : {}),
        ...(edited === undefined ? {} : { edited_input: edited }),
      }),
    );
    const option = interaction.options.find((o) => o.id === params.option);
    const outcome: Resolution["outcome"] =
      edited !== undefined
        ? "allowed"
        : interaction.kind === "question" || interaction.kind === "form"
          ? params.action === "decline"
            ? "denied"
            : params.action === "cancel"
              ? "cancelled"
              : "answered"
          : option?.kind.startsWith("allow")
            ? "allowed"
            : option?.kind.startsWith("deny")
              ? "denied"
              : option?.kind === "cancel"
                ? "cancelled"
                : "answered";
    const resolution: Resolution = {
      outcome,
      ...(params.option === undefined ? {} : { option: params.option }),
      ...(params.answers ? { answers: params.answers } : {}),
      ...(params.values ? { values: params.values } : {}),
      ...(reason === undefined ? {} : { reason }),
      by: { route: "client" },
      ...(edited === undefined ? {} : { edited: true }),
      at: this.#at(),
      ...(params.ext ? { ext: params.ext } : {}),
    };
    this.#updateInteraction(s, { ...interaction, state: "resolving" });
    const kind = edited === undefined ? "respond" : "approve_edited";
    this.#enqueueRun(
      s,
      this.#newRun(
        kind as InputKind,
        strategy,
        { kind, interaction: interaction.id, ...(params.ext ? { ext: params.ext } : {}) },
        (step) => {
          if (step.type === "done") {
            const settled = { ...resolution, at: this.#at() };
            const before = s.tl.interactions.get(interaction.id);
            // Text the answer sent as a message of its own (`sentAsMessage`): the user message that delivers it is the client's.
            const message = step.sent?.text;
            // Recorded for re-decoding: the answer with its `ext`, and the message it sent.
            this.#appendRaw(
              s,
              "input",
              { text: JSON.stringify({ kind, interaction: interaction.id, action: "answered", resolution: settled as unknown as JsonValue, ...(message === undefined ? {} : { text: message }) }) },
              { label: kind },
            );
            const current = s.tl.interactions.get(interaction.id);
            if (before?.state === "resolving" && current?.occurrence === interaction.occurrence && (current.state === "resolving" || current.resolution?.by.route === "client")) {
              this.#updateInteraction(s, { ...current, state: "resolved", resolution: settled });
            }
            const after = s.tl.interactions.get(interaction.id);
            this.#afterInteraction(s);
            return done({ ok: true, value: { resolution: (after?.resolution ?? settled) as unknown as JsonValue } });
          }
          // Recorded for re-decoding: the answer did not reach the agent (a decoder that waited for it settles the interaction its own way again).
          this.#appendRaw(
            s,
            "input",
            { text: JSON.stringify({ kind, interaction: interaction.id, action: "failed", reason: step.type === "abort" ? step.abort.reason : "stopped" }) },
            { label: kind },
          );
          // Missing or unparseable pixels are not evidence of an answer. The decoder or session
          // lifecycle can still settle it through a native decision, a turn end or process exit.
          const current = s.tl.interactions.get(interaction.id);
          if (current?.state === "resolving" && current.occurrence === interaction.occurrence) {
            this.#updateInteraction(s, { ...current, state: "pending", occurrence: s.tl.nextOccurrence(current.id) });
          }
          done(this.#outcome(step, () => ({})));
        },
        undefined,
        interaction.id,
      ),
    );
  }

  #release(conn: string, id: RequestId, s: S, interactionId: string, occurrence: string): void {
    const interaction = s.tl.interactions.get(interactionId);
    if (!interaction) throw abpError("unknown_interaction", `no interaction ${interactionId}`);
    if (!interactionOpen(interaction.state)) throw abpError("already_resolved", "already settled", { current: (interaction.resolution ?? null) as unknown as JsonValue });
    if (occurrence !== interaction.occurrence) throw abpError("stale_request", "the interaction was shown again since");
    for (const held of s.held.values()) if (held.hook.interaction === interactionId && held.state === "open") this.#replyHook(s, held, { kind: "none" });
    const current = s.tl.interactions.get(interactionId)!;
    s.released.set(interactionId, current.occurrence);
    this.#updateInteraction(s, current);
    this.#reply(conn, id, {}, s.id);
  }

  // ------------------------------------------------------------------ the terminal plane

  /** A new channel for `conn` (the picture follows the answer that names it). */
  #attachChannel(client: Client, s: S, deferPicture = false): number {
    const attached = this.#mux.attach(client.conn, s.id);
    if (!attached) throw abpError("no_terminal", "the session has no terminal");
    if (!deferPicture) this.#muxOut(attached.picture);
    else this.#pictures.set(`${client.conn}\0${s.id}`, attached.picture);
    return attached.channel;
  }

  readonly #pictures = new Map<string, MuxOutput[]>();

  #sendPicture(client: Client, s: S): void {
    const key = `${client.conn}\0${s.id}`;
    const picture = this.#pictures.get(key);
    this.#pictures.delete(key);
    if (picture) this.#muxOut(picture);
  }

  #attach(client: Client, id: RequestId, s: S): void {
    if (!this.#mux.has(s.id)) throw abpError("no_terminal", "the session has no terminal");
    this.#muxOut(this.#mux.detach(client.conn, s.id));
    const channel = this.#attachChannel(client, s, true);
    this.#reply(client.conn, id, this.#terminalInfo(s, channel) as unknown as JsonValue, s.id);
    this.#sendPicture(client, s);
  }

  // ------------------------------------------------------------------ lifecycle

  #launchRequest(
    agent: AgentDefinition,
    s: S,
    mode: "new" | "resume" | "fork",
    native?: string,
    config?: Record<string, string>,
  ): { request: import("@agent-bridge/adapter").LaunchRequest; spec: import("@agent-bridge/adapter").LaunchSpec } {
    const facet = agent.forms.terminal;
    if (!facet?.launch) throw abpError("launch_failed", `${agent.name} cannot be launched`, { retryable: false });
    const { hook_url, hook_token } = this.#config;
    const request = {
      abp_session: s.id,
      mode,
      ...(native === undefined ? {} : { native_session: native }),
      ...(config ? { config } : {}),
      ...(hook_url && hook_token ? { hooks: { url: hook_url, token: hook_token } } : {}),
    };
    let spec: ReturnType<typeof facet.launch>;
    try {
      spec = facet.launch(request);
    } catch (error) {
      this.#adapterFailed(s, error);
      throw abpError("adapter_failed", "the adapter failed to build the command line");
    }
    if (!spec.ok) throw abpError("launch_failed", spec.error);
    return { request, spec: { ...spec.value, env: { ...spec.value.env, [ABP_SESSION_ENV]: s.id } } };
  }

  /** `session/create` and a confirmed fork: a new session id, then `launch`. */
  #create(conn: string, id: RequestId, params: CommandParams<"session/create">): void {
    this.#requireBridge("bridge.lifecycle@1");
    if (params.host !== undefined && this.#config.host && params.host !== this.#config.host.id) throw invalidParams("this bridge is another host");
    this.#idempotent(this.#bridgeIdem, conn, id, params.idempotency_key, params, undefined, (done) => {
      const entry = this.#lifecycle?.agents.find((a) => a.id === params.agent);
      const agent = this.#adapters.get(params.agent);
      if (!entry || !agent) throw invalidParams(`agent ${params.agent} cannot be created here`);
      if (params.external_auth && !entry.external_auth) throw invalidParams(`agent ${params.agent} does not accept external_auth here`);
      if (entry.unavailable) {
        const reasons = params.external_auth ? entry.unavailable.reasons.filter((r) => r !== "auth_required") : entry.unavailable.reasons;
        const bypassed = params.external_auth === true && entry.unavailable.reasons.length > 0 && reasons.length === 0;
        if (!bypassed) {
          throw abpError("launch_failed", reasons.length === entry.unavailable.reasons.length ? (entry.unavailable.message ?? reasons.join(", ")) : reasons.join(", "));
        }
      }
      if (params.ext && utf8Encode(JSON.stringify(params.ext)).length > this.#cfg("max_ext_bytes", 16 * 1024)) throw invalidParams("`ext` is larger than max_ext_bytes");
      this.#launchNew(
        agent,
        {
          mode: "new",
          origin: { kind: "new" },
          ...(params.title === undefined ? {} : { initialTitle: { title: params.title, title_source: params.title_source === "user" ? "user" : "auto" } }),
          ...(params.workspace === undefined ? {} : { workspace: { id: params.workspace, name: params.workspace } }),
          ...(params.config ? { config: params.config } : {}),
          ...(params.first_input ? { first_input: params.first_input } : {}),
          ...(params.ext ? { ext: params.ext } : {}),
          ...(params.external_auth ? { external_auth: true } : {}),
          ...(entry.version === undefined ? {} : { version: entry.version }),
        },
        done,
      );
    });
  }

  #launchNew(agent: AgentDefinition, options: NewSessionOptions, done: LaunchDone): void {
    if (!this.#ids) throw abpError("internal", "the product gave no session id generator");
    const sessionId = this.#ids.session();
    const s = this.#open(
      {
        id: sessionId,
        agent: agent.id,
        source: "terminal",
        ...(options.workspace ? { workspace: options.workspace } : {}),
        ...(options.version === undefined ? {} : { agent_version: options.version }),
      },
      this.#nowMs,
      { origin: options.origin, presence: "starting", created: options },
    );
    if (!s) throw abpError("launch_failed", "the session could not be opened");
    const output = {
      type: "launch",
      session: s.id,
      ...this.#launchRequest(agent, s, options.mode, options.native_session, options.config),
      ...(options.ext ? { ext: options.ext } : {}),
      ...(options.external_auth ? { external_auth: true } : {}),
      ...(options.workspace ? { workspace: options.workspace.id } : {}),
    } as LaunchOutput;
    const start = () => this.#startNew(s, options, output, done);
    const history = options.history;
    if (!history) return start();
    const attachments: RawData[] = [];
    let entries: RawData[];
    try {
      entries = [...history.records((data) => s.rawSeq + attachments.push(data))];
    } catch (error) {
      this.#adapterFailed(s, error);
      this.#setState(s, { presence: "exited" });
      return done({ ok: false, error: abpError("adapter_failed", "the adapter could not encode the fork history") });
    }
    for (const data of attachments) this.#appendRaw(s, "transcript", data, { label: "fork_attachment" });
    for (const entry of entries) this.#appendRaw(s, "input", entry, { label: "fork_history" });
    // Hosted reads follow the child's preceding writes all the way to the aggregator.
    const cursor = s.tl.cursor;
    const fail = (reason: string) => {
      this.#setState(s, { presence: "exited" });
      history.fail(reason);
    };
    const launch = () => {
      try {
        start();
      } catch (error) {
        this.#setState(s, { presence: "exited" });
        done({ ok: false, error: error instanceof RpcError ? error : abpError("launch_failed", "the fork could not be started") });
      }
    };
    const read = this.#request({ kind: "fork_seed", session: s.id, cursor, launch, fail });
    this.#out.push({ type: "read_events", session: s.id, request: read, epoch: cursor.epoch, from: cursor.seq, to: cursor.seq });
  }

  /** Queues the first input and asks the product to start the prepared terminal. */
  #startNew(s: S, options: NewSessionOptions, output: LaunchOutput, done: LaunchDone): void {
    const offered = this.#lifecycle?.agents.find((entry) => entry.id === s.agent.id)?.config;
    const launchConfig = offered?.flatMap((option) => {
      const value = options.config?.[option.id];
      // Do not offer an unknown runtime write just because a launch accepts it. The decoder
      // publishes the real runtime options once it sees the agent; these are the launch receipt.
      return value === undefined ? [] : [{ ...option, value, settable: false, value_source: "launch" as const }];
    });
    if (launchConfig?.length) this.#patch(s, { config: launchConfig });
    this.#recordLaunchConfig(s, options.config);
    let first: InputReceipt | undefined;
    // An agent that forks inside its UI: the new process resumed the original, and the bridge types the fork there.
    if (options.mode === "fork" && s.agent.forms.terminal?.input?.fork !== undefined && options.native_session !== undefined)
      this.#forkInUi(s, options.native_session, options.rewind ? undefined : options.first_input);
    if (options.rewind) {
      // The first input goes as the rewind's resend; it waits outside the queue.
      if (options.first_input) first = this.#queueFirstInput(s, options.first_input, false);
      this.#forkRewind(s, options.rewind.removed, options.history ? undefined : options.rewind.kept, options.first_input);
    } else if (options.first_input) first = this.#queueFirstInput(s, options.first_input);
    this.#resetLaunchState(s);
    s.launching = {
      output: new TerminalOutput(),
      reply: () => ({
        session: s.tl.session as unknown as JsonValue,
        ...(first ? { first_input: this.#receipt(s.tl.inputs.get(first.input_id) ?? (first as unknown as PendingInput), false) as unknown as JsonValue } : {}),
      }),
      onFail: (reason) => done({ ok: false, error: abpError("launch_failed", reason, { retryable: true }) }, "retry"),
    };
    // The new session is visible as starting, but a request is not successful until the product starts it.
    s.launchDone = done;
    this.#out.push(output);
  }

  /** A first input waits in the queue until the new agent is ready (or, for a fork that rewinds, for the rewind). */
  #queueFirstInput(s: S, first: FirstInput, inQueue = true): InputReceipt {
    const existing = s.tl.inputs.get(first.input_id);
    if (existing) {
      if (!jsonEqual(existing.parts, first.parts)) throw abpError("idempotency_mismatch", "the first input was sent with other content");
      return this.#receipt(existing, true);
    }
    this.#checkSize(first.parts, first.ext);
    const at = this.#at();
    const input: PendingInput = {
      id: first.input_id,
      rev: 1,
      kind: "prompt",
      parts: first.parts,
      state: "queued",
      position: inQueue ? s.queue.length + 1 : 1,
      created_at: at,
      updated_at: at,
      ...(first.ext ? { ext: first.ext } : {}),
    };
    s.inputPlans.set(input.id, { kind: "prompt", parts: first.parts, text: this.#inputText(s, first.parts) });
    this.#emit(s, { type: "input_updated", input });
    if (inQueue) s.queue.push(input.id);
    return this.#receipt(s.tl.inputs.get(input.id)!, false);
  }

  /**
   * A fork from an earlier turn: a run ahead of the queue that starts once
   * the new agent is free. Its rewind step machine goes back to the fork
   * point with the original session's turns after it, the first input as
   * the resend. When the child uses native history, the done record names
   * the first turn beyond the kept prefix if it is already visible. A child
   * with projected history already has the exact prefix and omits `to`.
   */
  #forkRewind(s: S, removed: RewindTurn[], kept: number | undefined, first: FirstInput | undefined): void {
    const factory = s.facet.input.rewind;
    if (!factory) {
      if (first) this.#setInput(s, first.input_id, { state: "failed", error: { name: "adapter_failed", message: `${s.agent.name} cannot rewind in this form` } });
      return;
    }
    const text = first ? this.#inputText(s, first.parts) : undefined;
    const rejected = "the fork did not go back to its turn";
    this.#forkRun(s, {
      kind: "rewind",
      label: "fork rewind",
      record: { kind: "rewind", ...(first ? { input_id: first.input_id, text: text!, ...(first.ext ? { ext: first.ext } : {}) } : {}) },
      ...(first ? { input: first.input_id } : {}),
      // Made once the agent is free, with what the session shows then.
      make: () => {
        if (first) this.#setInput(s, first.input_id, { state: "sending" });
        return this.#plan(s, "rewind", () =>
          factory(this.#inputContext(s), { to: removed[0]!.id, files: "keep", removed, ...(first ? { resend: { input_id: first.input_id, parts: first.parts, text: text! } } : {}) }),
        );
      },
      done: () => {
        const to = kept === undefined ? undefined : s.tl.orderedTurns()[kept]?.id;
        return { kind: "rewind", action: "done", ...(to === undefined ? {} : { to }) };
      },
      after: (step, run) => {
        const state = first ? s.tl.inputs.get(first.input_id)?.state : undefined;
        if (first && state === "sending") {
          if (step.type === "done") this.#awaitDelivery(s, first.input_id);
          else
            this.#setInput(s, first.input_id, run.wrote ? { state: "unknown", error: { name: "rejected", message: rejected } } : { state: "failed", error: { name: "rejected", message: rejected } });
        } else if (first && state === "queued") this.#setInput(s, first.input_id, { state: "failed", error: { name: "rejected", message: rejected } });
      },
    });
  }

  /**
   * A fork inside the agent's UI: a run ahead of the queue that starts once
   * the new agent (resumed on the original) is free, and runs the `fork`
   * step machine. When it is done, the bridge stores `{ kind: "fork",
   * action: "done", from }`, `from` the original's native id, so the decoder
   * can read the original's records for the history. A rewind for a fork
   * from an earlier turn and the first input wait for it.
   */
  #forkInUi(s: S, from: string, first: FirstInput | undefined): void {
    const factory = s.facet.input.fork;
    if (!factory) return;
    this.#forkRun(s, {
      kind: "fork",
      label: "fork",
      record: { kind: "fork" },
      make: () => this.#plan(s, "fork", () => factory(this.#inputContext(s))),
      done: () => ({ kind: "fork", action: "done", from }),
      after: (step) => {
        if (step.type === "done") return;
        // Without the fork, the process goes on in the original: the fork's rewind and its first input may not reach it.
        for (const later of s.runs.filter((r) => r.kind === "rewind" && r.gate === "agent_free"))
          this.#finishRun(s, later, { type: "abort", abort: { reason: "rejected", message: "the agent did not fork" } });
        if (first && s.tl.inputs.get(first.input_id)?.state === "queued") {
          s.queue = s.queue.filter((q) => q !== first.input_id);
          this.#setInput(s, first.input_id, { state: "failed", error: { name: "rejected", message: "the agent did not fork" } });
        }
      },
    });
  }

  /**
   * The skeleton of a fork's runs (the rewind of D54, the fork inside the
   * agent's UI of D68): a run ahead of the queue that starts once the new
   * agent is free and makes its step machine then (`make`, with what the
   * session shows at that moment). When it is done the bridge stores the
   * `done` record; when it gives up, a `step_aborted` diagnostic says why.
   * `after` runs either way.
   */
  #forkRun(
    s: S,
    run: {
      kind: "rewind" | "fork";
      label: string;
      record: Run["record"];
      input?: string;
      make: () => InputStrategy;
      done: () => JsonObject;
      after: (step: Step, run: Run) => void;
    },
  ): void {
    let inner: InputStrategy | undefined;
    const strategy: InputStrategy = {
      step: (obs) => {
        inner ??= run.make();
        return inner.step(obs);
      },
    };
    const queued = this.#newRun(
      run.kind,
      strategy,
      run.record,
      (step, r) => {
        if (step.type === "done") this.#appendRaw(s, "input", { text: JSON.stringify(run.done()) }, { label: run.kind });
        else {
          const reason = step.type === "abort" ? step.abort.reason : "stopped";
          const detail = step.type === "abort" && step.abort.message ? ` (${step.abort.message})` : "";
          this.#diagnostic({ code: "step_aborted", severity: "warning", session: s.id, message: `${run.label}: ${reason}${detail}`, data: { reason } });
        }
        run.after(step, r);
      },
      run.input,
    );
    queued.gate = "agent_free";
    this.#enqueueRun(s, queued);
  }

  /** Records adapter-requested launch settings that the agent's own raw sources cannot distinguish. */
  #recordLaunchConfig(s: S, config: Record<string, string> | undefined, previous?: readonly ConfigOption[]): void {
    const recorded = this.#terminal(s)?.recordLaunchConfig?.(config ?? {}, previous);
    if (recorded && Object.keys(recorded).length > 0) {
      this.#appendRaw(s, "input", { text: JSON.stringify({ kind: "launch_config", config: recorded }) }, { label: "launch_config" });
    }
  }

  /** Record a successful relaunch and use the requested mode until the agent reports its own. */
  #confirmRelaunch(s: S, config: Record<string, string> | undefined, previous: Session["config"]): void {
    this.#recordLaunchConfig(s, config, previous);
    const mode = config?.mode;
    const prior = permissionMode(previous);
    const current = s.tl.session.config ?? [];
    // A native mode report during startup takes precedence over the launch request.
    if (mode === undefined || mode === prior?.value || permissionMode(current) !== prior) return;
    const option = prior ?? permissionMode(this.#lifecycle?.agents.find((a) => a.id === s.agent.id)?.config);
    if (!option) return;
    const receipt: ConfigOption = { ...option, value: mode, value_source: "launch", settable: prior?.settable ?? false };
    this.#patch(s, { config: prior ? current.map((c) => (c === prior ? receipt : c)) : [...current, receipt] });
  }

  /** The agent version installed here, as the product found it out (`lifecycle.agents[].version`). */
  #installedVersion(agent: string): string | undefined {
    return this.#lifecycle?.agents.find((a) => a.id === agent)?.version;
  }

  /** Starts the agent again for an existing session (resume, adopt, a restart for a setting). */
  #relaunch(
    s: S,
    options: { mode: "resume"; config?: Record<string, string>; ext?: Ext; first_input?: FirstInput },
    done: (outcome: { ok: true; value: JsonValue } | { ok: false; error: RpcError }) => void,
  ): void {
    const native = s.tl.session.native?.id;
    if (native === undefined) throw abpError("not_resumable", "the agent's own session id is not known");
    const { request, spec } = this.#launchRequest(s.agent, s, "resume", native, options.config);
    const previous = s.tl.session.config;
    // The new process is the version installed here (an adopted session of unknown version gets one); capabilities follow at launch.
    const version = this.#installedVersion(s.agent.id);
    if (version !== undefined && version !== s.facts.agent_version) {
      s.facts = { ...s.facts, agent_version: version };
      this.#patch(s, { agent: { ...s.tl.session.agent, version } });
      this.#refreshCommands(s);
    }
    let first: InputReceipt | undefined;
    if (options.first_input) first = this.#queueFirstInput(s, options.first_input);
    this.#resetLaunchState(s);
    s.launching = {
      output: new TerminalOutput(),
      onSuccess: () => this.#confirmRelaunch(s, options.config, previous),
      reply: () => ({ session: s.tl.session as unknown as JsonValue, ...(first ? { first_input: first as unknown as JsonValue } : {}) }),
      onFail: (reason) => done({ ok: false, error: abpError("launch_failed", reason, { retryable: true }) }),
    };
    s.launchDone = done;
    this.#out.push({ type: "launch", session: s.id, request, spec, ...(options.ext ? { ext: options.ext } : {}) });
  }

  /** Activity belongs to the new process. The decoder keeps the session's history and input ledger. */
  #resetLaunchState(s: S): void {
    delete s.screen;
    delete s.screenState;
    delete s.promptFrame;
    delete s.osc;
    delete s.oscStatus;
    delete s.launchBusy;
    if (s.status.input_draft !== undefined) this.#updateStatus(s, { session: s.id, input_draft: null });
    this.#setState(s, { presence: "starting", activity: "unknown", evidence: undefined, turn: undefined });
  }

  #ownTerminal(s: S, terminal: TerminalSpec): void {
    s.spec = { ...s.spec, terminal, external: false };
    this.#openTerminal(s, terminal);
    s.facts = { ...s.facts, terminal_readable: true, terminal_writable: terminal.writable, screen: terminal.screen ?? false, osc: s.oscStatus !== undefined, external: false };
  }

  #launchResult(s: S, ok: boolean, run: string | undefined, terminal: TerminalSpec | undefined, reason: string | undefined): void {
    const launching = s.launching;
    const done = s.launchDone;
    s.launchDone = undefined;
    if (!ok || !terminal) {
      delete s.osc;
      delete s.oscStatus;
      delete s.launchBusy;
    }
    if (!ok) {
      s.launching = undefined;
      this.#setState(s, { presence: "exited" });
      for (const id of s.queue.splice(0)) this.#setInput(s, id, { state: "failed", error: { name: "launch_failed", message: reason ?? "the agent did not start" } });
      launching?.onFail(reason ?? "the agent did not start");
      return;
    }
    launching?.onSuccess?.();
    if (s.tl.session.close) this.#metaPatch(s, { close: null });
    if (s.tl.session.exit) this.#metaPatch(s, { exit: null });
    if (terminal) this.#ownTerminal(s, terminal);
    else {
      this.#mux.close(s.id);
      delete s.spec.terminal;
      s.facts = { ...s.facts, terminal_readable: false, terminal_writable: false, screen: false, osc: false };
    }
    this.#waitForPrompt(s);
    const at = this.#at();
    this.#patch(s, { run: { id: run ?? `${s.id}.${s.tl.seq}`, started_at: at, writable: terminal?.writable ?? false }, resumable: null });
    this.#syncCapabilities(s);
    // Keep activity decoded since launch, including hooks and transcript records that arrived without OSC.
    this.#setState(s, { presence: "live", activity: terminal ? s.tl.session.state.activity : "unknown" });
    s.launching = undefined;
    if (s.phase !== "ready") this.#ready(s);
    if (done && launching) done({ ok: true, value: launching.reply() });
    if (terminal?.writable && launching?.probe) this.#out.push({ type: "terminal_write", session: s.id, bytes: launching.probe });
    const screen = launching?.screen;
    if (terminal && screen) this.#screen(s, screen.snapshot, screen.atMs, screen.termSeq);
    this.#advanceQueue(s);
  }

  #resume(s: S, params: CommandParams<"session/resume">, done: (outcome: { ok: true; value: JsonValue } | { ok: false; error: RpcError }) => void): void {
    this.#requireBridge("bridge.lifecycle@1");
    const presence = s.tl.session.state.presence;
    if (presence === "live" || presence === "starting") throw abpError("already_live", "the agent process is still running");
    if (!s.tl.session.resumable) throw abpError("not_resumable", "the session cannot be resumed");
    this.#relaunch(
      s,
      { mode: "resume", ...continuationConfig(s.tl.session, params.config), ...(params.ext ? { ext: params.ext } : {}), ...(params.first_input ? { first_input: params.first_input } : {}) },
      done,
    );
  }

  #adopt(s: S, params: CommandParams<"session/adopt">, done: (outcome: { ok: true; value: JsonValue } | { ok: false; error: RpcError }) => void): void {
    this.#requireBridge("bridge.lifecycle@1");
    if (s.tl.session.origin?.kind !== "external") throw abpError("invalid_target", "only external sessions are adopted");
    // Only once the product said the process ended: an observed session (hooks, records) is `detached`, and its process may well still run.
    if (s.tl.session.state.presence !== "exited") throw abpError("already_live", "someone else's agent process may still be running");
    this.#relaunch(s, { mode: "resume", ...continuationConfig(s.tl.session), ...(params.ext ? { ext: params.ext } : {}) }, done);
  }

  #close(s: S, mode: "detach" | "terminate", ext: Ext | undefined, done: (outcome: { ok: true; value: JsonValue } | { ok: false; error: RpcError }) => void): void {
    this.#requireBridge("bridge.lifecycle@1");
    if (mode === "detach") {
      for (const run of [...s.runs]) this.#finishRun(s, run, { type: "abort", abort: { reason: "unexpected", message: "detached" } });
      for (const held of s.held.values()) if (held.state === "open") this.#replyHook(s, held, { kind: "none" });
      this.#mux.close(s.id);
      s.files.clear();
      s.facts = { ...s.facts, terminal_readable: false, terminal_writable: false, transcript: false };
      this.#patch(s, { run: null });
      this.#setState(s, { presence: "detached" });
      this.#syncCapabilities(s);
      return done({ ok: true, value: {} });
    }
    if (s.tl.session.state.presence !== "live") throw abpError("not_live", "the agent process is not running");
    if (!s.tl.session.close) this.#metaPatch(s, { close: { at: this.#at(), ...(ext && { ext }) } });
    this.#exitAgent(s);
    done({ ok: true, value: {} });
  }

  /** Changes metadata no decoder can recover, together with `rest`: the raw record keeps it for the next epoch. */
  #metaPatch(s: S, patch: Pick<SessionPatch, "close" | "exit">, rest?: SessionPatch): void {
    this.#patch(s, { ...rest, ...patch });
    this.#appendRaw(s, "input", { text: JSON.stringify({ kind: "meta", patch }) }, { label: "meta" });
  }

  // ------------------------------------------------------------------ importing history

  #import(conn: string, id: RequestId, params: CommandParams<"sessions/import">): void {
    this.#requireBridge("bridge.import@1");
    if (params.host !== undefined && this.#config.host && params.host !== this.#config.host.id) throw invalidParams("this bridge is another host");
    if (!this.#ids) throw abpError("internal", "the product gave no session id generator");
    const agents = (this.#importCfg?.agents ?? [])
      .filter((a) => params.agent === undefined || a === params.agent)
      .flatMap((a) => {
        const agent = this.#adapters.get(a);
        return agent?.forms.terminal?.history ? [agent] : [];
      });
    const since = params.since === undefined ? undefined : Date.parse(params.since);
    const job: ImportJob = {
      conn,
      id,
      ...(since === undefined || Number.isNaN(since) ? {} : { since }),
      limit: params.limit ?? 200,
      imported: 0,
      skipped: 0,
      outstanding: 0,
      queue: [],
      files: new Map(),
      listed: new Set(),
    };
    for (const agent of agents) {
      let roots: string[] = [];
      try {
        roots = agent.forms.terminal!.history!.roots(this.#pathContext(undefined));
      } catch (error) {
        this.#error("adapter_failed", `history roots of ${agent.id}: ${String(error)}`);
      }
      for (const dir of roots) {
        job.outstanding++;
        job.listed.add(dir);
        const request = this.#request({ kind: "import_dir", job, agent, dir, depth: 0 });
        this.#out.push({ type: "list_dir", request, path: dir });
      }
    }
    if (job.outstanding === 0) return this.#reply(conn, id, { imported: 0, skipped: 0 });
  }

  #importListed(pending: Extract<Pending, { kind: "import_dir" }>, dir: string, entries: readonly string[]): void {
    const { job, agent } = pending;
    const history = agent.forms.terminal!.history!;
    // Files the bridge follows or knows: a session's own file, and the files of stored sessions (an imported one that was never opened has a cursor at 0).
    const known = new Set(this.#byPath.keys());
    for (const s of this.#sessions.values()) {
      if (s.spec.transcript_path !== undefined) known.add(s.spec.transcript_path);
      for (const path of Object.keys(s.cursors)) known.add(path);
    }
    for (const name of [...entries].sort()) {
      const path = joinPath(dir, name);
      let entry: HistoryEntry = "other";
      try {
        entry = history.classify(path);
      } catch (error) {
        this.#error("adapter_failed", `classify: ${String(error)}`);
      }
      if (entry === "directory") {
        // A directory of sessions (one per project, for example): listed as well, within the depth limit, once.
        if (pending.depth >= MAX_HISTORY_DEPTH || job.listed.has(path)) continue;
        job.listed.add(path);
        job.outstanding++;
        const request = this.#request({ kind: "import_dir", job, agent, dir: path, depth: pending.depth + 1 });
        this.#out.push({ type: "list_dir", request, path });
        continue;
      }
      if (entry !== "session") continue;
      if (known.has(path)) {
        job.skipped++;
        continue;
      }
      job.queue.push({ path, agent });
    }
    job.outstanding--;
    this.#importPump(job);
    this.#importDone(job);
  }

  /** Reads queued session files while imports may still reach the limit. */
  #importPump(job: ImportJob): void {
    while (job.queue.length > 0 && job.imported + job.files.size < job.limit) {
      const { path, agent } = job.queue.shift()!;
      if (job.files.has(path) || this.#imports.has(path)) {
        job.skipped++;
        continue;
      }
      job.files.set(path, { agent });
      this.#imports.set(path, job);
      job.outstanding++;
      this.#out.push({ type: "read_file", path, offset: 0, length: this.#readChunk() });
    }
  }

  /** A file read for an import: head, then tail. Returns the job when it was one. */
  #importRead(path: string, offset: number, bytes: Uint8Array): ImportJob | undefined {
    const job = this.#imports.get(path);
    const file = job?.files.get(path);
    if (!job || !file) return undefined;
    const chunk = this.#readChunk();
    if (file.head === undefined) {
      file.head = bytes;
      if (bytes.length >= chunk) {
        // Longer than one chunk: its size says where the tail is, read at once.
        this.#out.push({ type: "stat_file", path });
        return job;
      }
      file.tail = bytes;
    } else if (file.size !== undefined) {
      // The last chunk, read where the size said; nothing there (the file shrank) leaves the head as the tail.
      file.tail = bytes.length > 0 ? bytes : file.head;
    } else if (bytes.length >= chunk) {
      file.tail = bytes;
      this.#out.push({ type: "read_file", path, offset: offset + bytes.length, length: chunk });
      return job;
    } else {
      file.tail = concatBytes(file.tail ?? new Uint8Array(), bytes).slice(-chunk);
    }
    this.#imports.delete(path);
    job.files.delete(path);
    job.outstanding--;
    this.#importFile(job, file.agent, path, file.head, file.tail ?? file.head);
    this.#importPump(job);
    this.#importDone(job);
    return job;
  }

  /** The size of a file read for an import: its last chunk is read next. Returns whether the stat was one. */
  #importStat(path: string, size: number | undefined): boolean {
    const file = this.#imports.get(path)?.files.get(path);
    if (!file?.head || file.tail !== undefined || file.size !== undefined) return false;
    const chunk = this.#readChunk();
    if (size === undefined) {
      // No size: read on from the head until a short read finds the end.
      this.#out.push({ type: "read_file", path, offset: file.head.length, length: chunk });
      return true;
    }
    file.size = size;
    this.#out.push({ type: "read_file", path, offset: Math.max(file.head.length, size - chunk), length: chunk });
    return true;
  }

  #importReadFailed(path: string): boolean {
    const job = this.#imports.get(path);
    if (!job) return false;
    this.#imports.delete(path);
    job.files.delete(path);
    job.skipped++;
    job.outstanding--;
    this.#importPump(job);
    this.#importDone(job);
    return true;
  }

  #importFile(job: ImportJob, agent: AgentDefinition, path: string, head: Uint8Array, tail: Uint8Array): void {
    let info: NativeSessionInfo | undefined;
    try {
      info = agent.forms.terminal!.history!.summarize(head, tail, path);
    } catch (error) {
      this.#error("adapter_failed", `summarize: ${String(error)}`);
    }
    // `since`: only sessions with activity after it. The last activity, else the creation; a session with neither cannot show it.
    const active = info?.last_activity_at ?? info?.created_at;
    const last = active === undefined ? undefined : Date.parse(active);
    const before = job.since !== undefined && (last === undefined || Number.isNaN(last) || last < job.since);
    if (!info || this.#byNative.has(`${agent.id}\0${info.native_id}`) || before) {
      job.skipped++;
      return;
    }
    const s = this.#open(
      {
        id: this.#ids!.session(),
        agent: agent.id,
        source: "terminal",
        native_id: info.native_id,
        transcript_path: path,
        ...(info.title === undefined ? {} : { title: info.title }),
        ...(info.created_at === undefined ? {} : { created_at: info.created_at }),
      },
      this.#nowMs,
      { origin: { kind: "imported" }, presence: "detached", resumable: info.resumable },
    );
    if (!s) {
      job.skipped++;
      return;
    }
    // A marker raw record, so the session can be loaded again after a restart without the product knowing the path.
    s.rawSeq = 0;
    this.#beginEpoch(s, 1, undefined);
    s.phase = "cold";
    this.#out.push({
      type: "store_raw",
      session: s.id,
      record: { seq: ++s.rawSeq, channel: "transcript", label: "imported", observed_at: this.#at(), data: { text: JSON.stringify({ path, native_id: info.native_id }) } },
    });
    if (info.last_activity_at !== undefined) s.tl.session = { ...s.tl.session, last_activity_at: info.last_activity_at };
    this.#emitFullSession(s);
    // The file's cursor is stored too: after a restart the session's head names the file, before anything is read.
    s.cursors[path] = { offset: 0 };
    this.#out.push({ type: "store_cursor", session: s.id, path, cursor: s.cursors[path]! });
    s.announced = true;
    this.#notify({ kind: "session_opened", session: s.tl.session });
    this.#flushSummary(s, true);
    job.imported++;
  }

  #importDone(job: ImportJob): void {
    if (job.outstanding > 0) return;
    // The limit is reached: the session files not read are skipped too.
    job.skipped += job.queue.splice(0).length;
    this.#reply(job.conn, job.id, { imported: job.imported, skipped: job.skipped });
  }

  // ------------------------------------------------------------------ extensions and plans

  /** An extension method from an initialized client. */
  #extension(client: Client, id: RequestId, method: string, params: unknown): void {
    if (!(this.#config.extensions ?? []).includes(method)) {
      return this.#send(client.conn, failure(id, { code: AbpErrorCode.MethodNotFound, message: `no handler for ${method}`, data: { name: "method_not_found" } }));
    }
    const session = isJsonObject(params) && typeof params.session === "string" ? params.session : undefined;
    if (session !== undefined && !this.#sessions.has(session)) return this.#replyError(client.conn, id, abpError("unknown_session", `no session ${session}`));
    const request = this.#request({ kind: "extension", conn: client.conn, id });
    this.#out.push({ type: "extension_call", request, conn: client.conn, method, ...(params === undefined ? {} : { params: params as JsonValue }) });
  }

  #extensionResult(request: string, result: JsonValue | undefined, error: JsonValue | undefined): void {
    const pending = this.#takePending(request);
    if (pending?.kind !== "extension") return;
    if (error !== undefined && isJsonObject(error)) {
      const object = error as unknown as ErrorObject;
      return this.#send(
        pending.conn,
        failure(pending.id, {
          code: typeof object.code === "number" ? object.code : AbpErrorCode.Internal,
          message: String(object.message ?? "error"),
          ...(object.data === undefined ? {} : { data: object.data }),
        }),
      );
    }
    this.#reply(pending.conn, pending.id, result ?? null);
  }

  /**
   * Asks the product to apply a configuration plan (folder trust, hooks)
   * after the user agrees. The answer comes back as `plan_applied`.
   */
  applyPlan(plan: import("@agent-bridge/adapter").InstallPlan): BridgeOutput[] {
    this.#out = [];
    const request = this.#request({ kind: "plan" });
    this.#out.push({ type: "apply_plan", request, plan });
    const out = this.#out;
    this.#out = [];
    return out;
  }

  #planApplied(request: string, ok: boolean, reason: string | undefined): void {
    const pending = this.#takePending(request);
    if (pending?.kind !== "plan") return;
    if (!ok) this.#error("plan_failed", reason ?? "the plan was not applied");
  }

  // ------------------------------------------------------------------ sending

  #send(conn: string, message: Message, session?: string): void {
    const client = this.#clients.get(conn);
    if (!client) return;
    client.lastTxMs = this.#nowMs;
    const bytes = encodeRpc(message);
    this.#out.push(session === undefined ? { type: "client_send", conn, bytes } : { type: "client_send", conn, bytes, session, durable: true });
  }

  #reply(conn: string, id: RequestId, result: JsonValue, session?: string): void {
    this.#send(conn, success(id, result), session);
  }

  #replyError(conn: string, id: RequestId, error: RpcError, session?: string): void {
    this.#send(conn, failure(id, error.object), session);
  }

  #notify(notice: BridgeNotice): void {
    this.#out.push({ type: "notify", notice });
  }

  #diagnostic(diagnostic: Diagnostic): void {
    this.#notify({ kind: "diagnostic", diagnostic });
  }

  #error(code: string, message: string, session?: string, conn?: string): void {
    this.#notify({ kind: "error", code, message, ...(session === undefined ? {} : { session }), ...(conn === undefined ? {} : { conn }) });
  }

  /** Plans a step machine with an adapter factory; one that throws is a diagnostic and `adapter_failed`. */
  #plan<R>(s: S, what: string, make: () => R): R {
    try {
      return make();
    } catch (error) {
      this.#adapterFailed(s, error);
      throw abpError("adapter_failed", `the adapter failed to plan the ${what}`);
    }
  }

  #adapterFailed(s: S, error: unknown): void {
    this.#error("adapter_failed", error instanceof Error ? error.message : String(error), s.id);
  }
}

/** Compares secrets without an early exit on the first difference. */
function constantTimeEqual(a: string, b: string): boolean {
  const x = utf8Encode(a);
  const y = utf8Encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0 && x.length > 0;
}

/** Where `record` starts in `buffer`, searching from `from`. */
function indexOfRecord(buffer: Uint8Array, record: Uint8Array, from: number): number {
  outer: for (let i = Math.max(0, from); i + record.length <= buffer.length; i++) {
    for (let j = 0; j < record.length; j++) if (buffer[i + j] !== record[j]) continue outer;
    return i;
  }
  return Math.max(0, from);
}
