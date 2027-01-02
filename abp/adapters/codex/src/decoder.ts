/**
 * The terminal decoder of Codex: rollout lines, hook payloads, OSC 7501
 * reports and parsed screens → turns, items, interactions and session
 * state.
 *
 * The rollout is the backbone: Codex writes a turn's start, its user
 * messages, its tool calls and results and its end as they happen, with the
 * turn id and an `ordinal` that counts on across the files of a thread.
 * Hooks add what the rollout lacks: the nested tool calls as they start
 * (their ids match the `item_completed` items), permission requests (an
 * approval is never recorded), sub-agent files, a session's new native id.
 * The screen adds the dialogs no hook announces and the options a dialog
 * shows. A rewind is a new segment file whose `history_base` keeps a prefix
 * of the thread: the turns from its `end_ordinal_exclusive` on are gone. A
 * fork's file refers to its parent's for the history (`history_base` naming
 * the parent thread): the decoder asks the bridge for the parent's files
 * (`bases`) and decodes the lines before that point first.
 */
import {
  BackgroundWork,
  bounded,
  type DecodeOutput,
  type Decoder,
  DecoderCore,
  InputLedger,
  inputMatchText,
  optionId,
  recordObject,
  type ScreenDialogRef,
  scopedPath,
  TurnTracker,
} from "@agent-bridge/adapter";
import {
  type Actor,
  type AgentAction,
  type AgentExtra,
  type Attachment,
  type ConfigOption,
  EPOCH,
  type Interaction,
  type InteractionOption,
  type Item,
  type ItemBody,
  interactionOpen,
  isJsonObject,
  type JsonObject,
  type JsonValue,
  jsonEqual,
  millisFromTimestamp,
  type Question,
  type RawRecord,
  type Resolution,
  rawRecordText,
  type SubagentInfo,
  type TodoEntry,
  type ToolContent,
  type ToolKind,
  type ToolStatus,
  type Turn,
  type TurnUsage,
  timestampFromMillis,
  type UsageLimit,
  utf8Encode,
} from "@agent-bridge/protocol";
import { addDiff, fileChanges, type ToolDiff } from "./diffs.js";
import { localLinks } from "./links.js";
import {
  arr,
  asyncQuestions,
  type CellCall,
  COLLABORATION_MODES,
  cellCalls,
  cellOutput,
  contentText,
  EFFORT_LEVELS,
  goalAction,
  hasAdvancedReasoning,
  hasGoals,
  hasModelEfforts,
  internalContext,
  mcpName,
  modelEfforts,
  num,
  obj,
  PERMISSION_PRESETS,
  PLAN_FEEDBACK,
  parseApplyPatch,
  patchFiles,
  permissionPreset,
  planEntries,
  rolloutName,
  shorten,
  str,
  threadOf,
} from "./records.js";
import { STOPPING_TERMINALS } from "./screen.js";

/** Version of the terminal decoder, stamped into item sources. */
export const DECODER_VERSION = "1.1.14";

/** How long a plan menu that left the screen waits for what Codex does next (implement, or stay in plan mode). */
export const PLAN_ANSWER_MS = 5_000;
/** What Codex sends itself once a plan is approved. */
const IMPLEMENT = "Implement the plan.";

/** Codex cuts a command's recorded output at this many characters. */
const OUTPUT_CAP = 65_536;

/** Efforts the `/model` picker offers for this session (and `-c model_reasoning_effort` takes). */
// The recorded 0.167 picker does not offer Max; the 0.174 picker puts it under Advanced Reasoning.
const LEGACY_EFFORTS = EFFORT_LEVELS.filter((level) => level !== "minimal" && level !== "max" && level !== "ultra" && level !== "persistent");
export const MODE_CHOICES = PERMISSION_PRESETS.map((p) => ({ value: p.value, label: p.label, ...(p.value === "full-access" ? { full_access: true } : {}) }));
const COLLABORATION_CHOICES = COLLABORATION_MODES.map((value) => ({ value, label: value === "plan" ? "Plan mode" : "Default" }));

/** What a client can do besides typing (`session.actions@1`); each types a slash command. */
function agentActions(goalSet: boolean, offersGoals: boolean): AgentAction[] {
  const actions: AgentAction[] = [
    ...(offersGoals
      ? [
          {
            id: "set_goal",
            kind: "set_goal",
            label: "Set a goal",
            description: "Work towards an objective until it is met (/goal)",
            params: [{ id: "text", label: "Objective", type: "text", required: true }],
            available: true,
          },
        ]
      : []),
    ...(offersGoals || goalSet ? [{ id: "clear_goal", kind: "clear_goal", label: "Clear the goal", available: goalSet, ...(goalSet ? {} : { unavailable_reason: "no goal is set" }) }] : []),
    { id: "compact", kind: "compact", label: "Compact the conversation", available: true },
    { id: "clear", kind: "clear", label: "Clear the conversation", description: "Start a new thread with an empty context; the agent's own session id changes", available: true },
    { id: "review", kind: "review", label: "Review the uncommitted changes", available: true },
  ];
  return actions;
}

/** Options of an approval before the screen shows its own. */
const PERMISSION_OPTIONS: InteractionOption[] = [
  { id: optionId("Yes, proceed"), label: "Yes, proceed", kind: "allow_once" },
  { id: optionId("No, and tell Codex what to do differently"), label: "No, and tell Codex what to do differently", kind: "deny", description: "Also interrupts the turn" },
];

interface TurnRec {
  turn: Turn;
  /** The ordinal of its first line: a rewind keeps the turns before its `end_ordinal_exclusive`. */
  firstOrdinal?: number;
  /** User messages seen in it (a second one joined it while it ran). */
  users: number;
  usage?: JsonObject | undefined;
  subagents: boolean;
}

/** A command a nested `exec_command` ran, from its hook and its `CommandExecution` item. */
interface Command {
  /** The hook's tool name (`Bash`, `apply_patch`, an MCP tool, `update_goal`, …). */
  tool?: string;
  command?: string;
  cwd?: string;
  exit_code?: number;
  output?: string;
  done: boolean;
}

interface ToolState {
  /** The model's call id (the `exec` cell, or a function call). */
  id: string;
  name: string;
  kind: ToolKind;
  title: string;
  input: JsonValue;
  turn: string;
  actor: Actor;
  parent?: string;
  status: ToolStatus;
  /** The nested calls the cell's code makes. */
  calls: CellCall[];
  /** Nested tool calls by their own id (`exec-…`), in order. */
  inner: Map<string, Command>;
  scriptFailed?: boolean;
  todos?: TodoEntry[];
  diffs: ToolDiff[];
  patchFailure?: string;
  locations: string[];
  output?: string;
  outputCut: boolean;
  error?: string;
  interaction?: string;
  subagent?: SubagentInfo;
  mcp?: { server: string; tool: string };
  background?: boolean;
  /** Not shown on the timeline (a `wait` on a cell). */
  hidden?: boolean;
  started_at: string;
  ended_at?: string;
  duration_ms?: number;
  records: number[];
  channel: string;
}

/** How long a fork's own records wait for the history it refers to. */
export const BASE_WAIT_MS = 5_000;

/** Where a file's history comes from: the lines of `thread` before `end` (the last of them ending at byte `offset` of its file). */
interface BaseRef {
  readonly thread: string;
  readonly end: number;
  readonly offset?: number;
}

/** Another thread's file read for a fork's history: its lines with their ordinals and byte ranges. */
interface BaseFile {
  base?: BaseRef | undefined;
  readonly lines: { readonly ordinal?: number; readonly offset: number; readonly length: number; readonly meta: boolean; readonly record: RawRecord }[];
}

function baseRef(base: JsonObject | undefined): BaseRef | undefined {
  const thread = str(base?.thread_id);
  const end = num(base?.end_ordinal_exclusive);
  if (thread === undefined || end === undefined) return undefined;
  const offset = num(base?.end_byte_offset);
  return { thread, end, ...(offset === undefined ? {} : { offset }) };
}

/** One trailing newline of a command's output left out (the timeline shows lines, not their terminator). */
const trimEnd = (text: string): string => text.replace(/\r?\n$/, "");

/** A path from Codex's `file://` URLs. */
const filePath = (url: string | undefined): string | undefined => (url === undefined ? undefined : url.startsWith("file://") ? decodeURIComponent(url.slice("file://".length)) : url);

/** The window name of a rate limit, from its length in minutes. */
function windowName(minutes: number | undefined): string {
  if (minutes === undefined) return "limit";
  if (minutes % 10_080 === 0) return `${minutes / 10_080 === 1 ? 7 : (minutes / 10_080) * 7}d`;
  if (minutes % 1440 === 0) return `${minutes / 1440}d`;
  if (minutes % 60 === 0) return `${minutes / 60}h`;
  return `${minutes}m`;
}

/** The title of a web search: what it looks for, or that it looks. */
const searchTitle = (query: string | undefined): string => (query ? `Search the web: ${query}` : "Search the web");

/** Codex numbers the images of a message from 1, in order. One that no part names stays with the first. */
function imagesByMessage(messages: readonly string[], images: readonly Attachment[]): Attachment[][] {
  const named = messages.map((text) => new Set([...text.matchAll(/\[Image #(\d+)\]/g)].map((m) => Number(m[1]))));
  const owner = images.map((_, i) =>
    Math.max(
      0,
      named.findIndex((numbers) => numbers.has(i + 1)),
    ),
  );
  return messages.map((_, n) => images.filter((_, i) => owner[i] === n));
}

/** Makes the terminal decoder for one session. */
export function codexDecoder(name: string, agentVersion?: string): Decoder {
  return new CodexDecoder(name, agentVersion);
}

class CodexDecoder implements Decoder {
  readonly version = DECODER_VERSION;
  /** The output of each call, the items and interactions emitted, the session's activity. */
  readonly #core: DecoderCore;

  // turns
  readonly #tracker = new TurnTracker("t");
  /** Turns by id, in the order they started (a rewind removes a suffix of this order). */
  readonly #turns = new Map<string, TurnRec>();
  readonly #ledger = new InputLedger(inputMatchText);
  /** The last turn was interrupted and nothing was sent since: the next message can hold the whole queue. */
  #queueReturned = false;
  /** A slash command whose turn has not started yet (its user message goes into it). */
  #command: { text: string; seq: number; at: string } | undefined;

  // items
  #tools = new Map<string, ToolState>();
  /** A rollout read and the screen parse for the same terminal frame can arrive in either order. */
  readonly #stopping = new Map<string, number | undefined>();
  #pendingStop: { draft: number | undefined; exits: Map<string, { frame: number; signal: boolean } | undefined> } | undefined;
  #exiting = false;
  readonly #earlyTools = new Map<string, { turn: string | undefined; agent: string | undefined; seq: number } & ({ name: "Bash" | "apply_patch"; command: string } | { name: "request_user_input" })>();
  /** Nested tool call id → the cell that made it. */
  #inner = new Map<string, string>();
  /** A cell that still runs, by its cell id → its call. */
  #cells = new Map<string, string>();
  /** The latest nested tool call a `PreToolUse` hook announced, for the `PermissionRequest` after it. */
  #lastPre: { inner: string; call?: string; command?: string; agent?: string | undefined } | undefined;
  /** The latest plan written in plan mode. */
  #plan: { item: string; text: string } | undefined;
  /** What started compaction: the `PreCompact` hook's trigger. */
  #compactTrigger: "manual" | "auto" | undefined;

  // sub-agents
  /** Sub-agent thread → the call that spawned it, its name, and from which ordinal its file is its own. */
  #agents = new Map<string, { call?: string; name?: string; from?: number }>();

  // session
  #native: string | undefined;
  #scope: { cwd?: string; home?: string } = {};
  #config: { model?: string; effort?: string; mode?: string; collaboration?: string } = {};
  #title: string | undefined;
  #configSource: Partial<Record<"model" | "effort" | "mode" | "collaboration", "reported" | "screen">> = {};
  #actionsSent = false;
  #goal: AgentExtra | undefined;
  /** Commands that went on running after their cell ended. */
  #nowMs = 0;
  /** A plan menu that left the screen at the terminal: settled by what Codex does next, or as staying in plan mode. */
  #planGone: { interaction: string; selected?: string; until: number } | undefined;
  /** A client's interrupt was typed: what it ends is cancelled, not denied. */
  #clientInterrupt = false;

  // a fork's history
  /** The history this fork's file refers to, while it is read: the threads asked for, those read, and until when to wait. */
  #base: { ref: BaseRef; asked: Set<string>; read: Set<string>; until: number } | undefined;
  /** Other threads' files read for it, by path. */
  readonly #baseFiles = new Map<string, BaseFile>();
  /** This session's records that came meanwhile: decoded after the history. */
  #held: RawRecord[] = [];
  /** Decoding the history's lines: lines of other threads count. */
  #replaying = false;

  #advancedEffort: boolean;
  #modelEfforts: boolean;
  #goals: boolean;

  constructor(name: string, agentVersion?: string) {
    // A rollout accounts for observed launches only, including when resuming.
    this.#core = new DecoderCore(name, DECODER_VERSION, new BackgroundWork({ incomplete: true }));
    this.#advancedEffort = hasAdvancedReasoning(agentVersion);
    this.#modelEfforts = hasModelEfforts(agentVersion);
    this.#goals = hasGoals(agentVersion);
  }

  /** A version learned after construction (screen banner or session_meta) updates the goal actions. */
  #learnGoals(version: string | undefined): void {
    if (version === undefined) return;
    const goals = hasGoals(version);
    if (goals === this.#goals) return;
    this.#goals = goals;
    if (this.#actionsSent) this.#core.emit({ type: "session_updated", patch: { actions: agentActions(this.#goal !== undefined, this.#goals) } });
  }

  // ------------------------------------------------------------------ entry points

  decode(record: RawRecord): DecodeOutput {
    this.#core.begin();
    this.#nowMs = Math.max(this.#nowMs, millisFromTimestamp(record.observed_at));
    if (!this.#actionsSent) {
      this.#actionsSent = true;
      this.#core.emit({ type: "session_updated", patch: { actions: agentActions(this.#goal !== undefined, this.#goals) } });
    }
    if (record.channel === "transcript" && record.label === "base_read") this.#baseRead(record);
    else if (record.channel === "transcript" && record.label?.startsWith("base:")) this.#baseLine(record);
    else if (this.#base) this.#held.push(record);
    else this.#decodeRecord(record);
    return this.#result();
  }

  #decodeRecord(record: RawRecord): void {
    this.#ledger.note(record);
    switch (record.channel) {
      case "input":
        if (record.label === "interrupt") this.#clientInterrupt = true;
        if (record.label === "exit") this.#exiting = true;
        this.#clientRewind(record);
        this.#clientAnswer(record);
        break;
      case "hook":
        this.#hook(record, recordObject(record));
        break;
      case "transcript":
        if (record.label !== "file_reset" && record.label !== "record_dropped" && record.label !== "imported") this.#transcript(record);
        break;
      case "osc":
        this.#osc(record);
        break;
      case "screen":
        this.#screen(record, recordObject(record));
        break;
      default:
        break;
    }
  }

  tick(now_ms: number): DecodeOutput {
    this.#core.begin();
    this.#nowMs = Math.max(this.#nowMs, now_ms);
    if (this.#base && this.#base.until <= now_ms) this.#baseResolved();
    if (this.#planGone && this.#planGone.until <= now_ms) this.#planSettled(undefined, timestampFromMillis(this.#planGone.until));
    return this.#result();
  }

  /** Ends a call: the events after a rewind wait for the next one (a tick right away). */
  #result(): DecodeOutput {
    return this.#core.finish(this.#nowMs, [this.#planGone?.until, this.#base?.until]);
  }

  // ------------------------------------------------------------------ helpers

  #working(evidence: string): void {
    const turn = this.#tracker.current?.id;
    const waiting = this.#core.openInteractions().at(-1);
    if (waiting) return this.#core.waiting(waiting.kind, evidence, turn);
    this.#core.working(evidence, turn);
  }

  #idle(evidence: string): void {
    this.#core.idle(evidence);
  }

  /** The current activity again (an interaction opened or closed, background work changed). */
  #refreshState(evidence: string): void {
    if (this.#tracker.current || this.#core.openInteractions().length > 0) this.#working(evidence);
    else if (this.#core.state.activity !== "unknown") this.#idle(evidence);
  }

  #learnScope(cwd: string | undefined, path: string | undefined): void {
    if (cwd !== undefined && this.#scope.cwd === undefined) this.#scope = { ...this.#scope, cwd };
    if (path !== undefined && this.#scope.home === undefined) {
      const match = /[\\/]\.codex[\\/]sessions[\\/]/.exec(path);
      if (match && match.index > 0) this.#scope = { ...this.#scope, home: path.slice(0, match.index) };
    }
  }

  #path(path: string): string {
    return scopedPath(path, this.#scope).path;
  }

  // ------------------------------------------------------------------ turns

  /** The turn fields of a matched input: its id and `ext`, for the turn it opened. */
  #inputFields(matched: ReturnType<InputLedger["userMessage"]>): { input?: string; ext?: Turn["ext"] } {
    return { ...(matched ? { input: matched.input_id } : {}), ...(matched?.ext ? { ext: matched.ext } : {}) };
  }

  #startTurn(id: string, at: string, fields: { initiator?: Actor; input?: string; ext?: Turn["ext"]; ordinal?: number } = {}): string {
    // A dialog's turn of its own is over once the agent goes on (its answer started the next turn).
    if (this.#tracker.current?.id.startsWith("screen-")) this.#endTurn(at, "completed", "screen");
    const previous = this.#tracker.current;
    if (previous) this.#settleTools(previous.id, false, at);
    for (const event of this.#tracker.start(at, {
      id,
      ...(fields.initiator ? { initiator: fields.initiator } : {}),
      ...(fields.input ? { input: fields.input } : {}),
      ...(fields.ext ? { ext: fields.ext } : {}),
    })) {
      if (event.type === "turn_updated" || event.type === "turn_started") this.#remember(event.turn as Turn);
      this.#core.emit(event);
    }
    const rec = this.#turns.get(id)!;
    if (fields.ordinal !== undefined) rec.firstOrdinal = fields.ordinal;
    this.#working("transcript");
    return id;
  }

  #remember(turn: Turn): void {
    const known = this.#turns.get(turn.id);
    if (known) known.turn = turn;
    else this.#turns.set(turn.id, { turn, users: 0, subagents: false });
  }

  #endTurn(at: string, status: Turn["status"], evidence: string, fields: Partial<Turn> = {}): void {
    const current = this.#tracker.current;
    if (!current) return;
    this.#settleTools(current.id, status === "interrupted", at);
    for (const interaction of this.#core.openInteractions()) {
      if (interaction.turn !== current.id || this.#core.answering(interaction.id)) continue;
      if (status === "completed" && interaction.subagent && this.#core.work.child(interaction.subagent.id)?.status === "running") continue;
      // A dialog read from the screen settles when it leaves the screen (a plan menu by what follows).
      if ([...this.#core.screenDialogs.values()].some((d) => d.interaction === interaction.id) || this.#planGone?.interaction === interaction.id) continue;
      this.#updateInteraction({
        ...interaction,
        state: "cancelled",
        resolution: { outcome: "cancelled", cancel_reason: status === "interrupted" || this.#clientInterrupt ? "interrupted" : "turn_ended", by: { route: "agent" }, default: true, at },
      });
    }
    this.#clientInterrupt = false;
    for (const event of this.#tracker.end(at, status, { ...fields, ...this.#usageOf(current.id) })) {
      if (event.type === "turn_updated") this.#remember(event.turn as Turn);
      this.#core.emit(event);
    }
    this.#core.out.setStatus({ activity_detail: null });
    this.#refreshState(evidence);
  }

  /** The running turn, or a turn of the system started now for what arrives without one. */
  #turnFor(record: RawRecord, at: string, id?: string): string {
    if (id !== undefined && this.#turns.has(id)) return id;
    const current = this.#tracker.current;
    if (current) return current.id;
    return this.#startTurn(id ?? `sys-${record.seq}`, at, { initiator: { kind: "system" } });
  }

  #usageOf(id: string): { usage?: TurnUsage } {
    const u = this.#turns.get(id)?.usage;
    if (!u) return {};
    const input = num(u.input_tokens) ?? 0;
    const cached = num(u.cached_input_tokens) ?? 0;
    const reasoning = num(u.reasoning_output_tokens) ?? 0;
    return {
      usage: {
        input_tokens: Math.max(0, input - cached),
        output_tokens: num(u.output_tokens) ?? 0,
        cache_read_tokens: cached,
        cache_write_tokens: num(u.cache_write_input_tokens) ?? 0,
        ...(reasoning > 0 ? { reasoning_tokens: reasoning } : {}),
        completeness: this.#turns.get(id)?.subagents ? "partial" : "complete",
      },
    };
  }

  /** The turns from `removed[0]` on are no longer on the timeline. */
  #rewindTo(removed: string[]): void {
    if (removed.length === 0) return;
    const gone = new Set(removed);
    this.#core.out.rewind = { to: removed[0]! };
    this.#core.dropTurns(gone);
    for (const [id, tool] of this.#tools) if (gone.has(tool.turn)) this.#tools.delete(id);
    for (const id of removed) this.#turns.delete(id);
    const current = this.#tracker.current;
    if (current && gone.has(current.id)) this.#tracker.end(EPOCH, "unknown");
    // What follows belongs to the new epoch: held back until the rewind took effect.
    this.#core.deferRest();
  }

  // ------------------------------------------------------------------ inputs from the bridge

  /** A client's rewind the bridge carried out: the turns from `to` on go now. */
  #clientRewind(record: RawRecord): void {
    if (record.label !== "rewind") return;
    const data = recordObject(record);
    if (data.action !== "done" || typeof data.to !== "string") return;
    const order = [...this.#turns.keys()];
    const at = order.indexOf(data.to);
    if (at >= 0) this.#rewindTo(order.slice(at));
  }

  /** A client's answer ({@link DecoderCore.clientAnswer}): settled as the client did, or, when it failed, as the screen and the agent did meanwhile. */
  #clientAnswer(record: RawRecord): void {
    const answer = this.#core.clientAnswer(record);
    if (answer?.action === "failed") {
      for (const known of answer.gone) this.#screenDialogGone(known, record.observed_at ?? EPOCH);
      return;
    }
    if (answer?.action !== "answered") return;
    if (answer.changed) this.#refreshState(answer.interaction.source.channel);
    this.#afterResolved(answer.interaction, answer.resolution);
  }

  // ------------------------------------------------------------------ hooks

  #hook(record: RawRecord, payload: JsonObject): void {
    const event = record.label ?? str(payload.hook_event_name) ?? "";
    const at = record.observed_at ?? EPOCH;
    const session = str(payload.session_id);
    const path = str(payload.transcript_path);
    const fileThread = path === undefined ? undefined : threadOf(path);
    const agent = str(payload.agent_id) ?? (session !== undefined && fileThread !== undefined && fileThread !== session ? fileThread : undefined);
    // Another native session (a process the session started): kept apart.
    if (session !== undefined && this.#native !== undefined && session !== this.#native && !(event === "SessionStart" && (payload.source === "clear" || payload.source === "resume"))) return;
    if (agent === undefined) this.#learnScope(str(payload.cwd), path);
    if (this.#native === undefined && session !== undefined) this.#native = session;
    switch (event) {
      case "SessionStart":
        return this.#sessionStart(record, payload, at);
      case "UserPromptSubmit":
        if (agent !== undefined) return this.#reviewStarted(record, payload, agent, at);
        if (!this.#tracker.current) this.#core.setState({ activity: "working", evidence: "hook" });
        return;
      case "PreToolUse":
        return this.#preToolUse(record, payload, at, agent);
      case "PermissionRequest":
        return this.#permissionRequest(record, payload, at, agent);
      case "PostToolUse":
        return this.#postToolUse(record, payload, at);
      case "Interrupt":
        return this.#interrupted(at);
      case "PreCompact": {
        this.#compactTrigger = payload.trigger === "auto" ? "auto" : "manual";
        if (this.#compactTrigger !== "manual") return;
        // `/compact` runs a turn of its own; Codex records no user message for it.
        const current = this.#tracker.current;
        if (current && this.#turns.get(current.id)?.users === 0) this.#commandMessage(current.id, "/compact", record, at);
        else if (!current) this.#command = { text: "/compact", seq: record.seq, at };
        return;
      }
      case "SubagentStart":
        return this.#subagentStart(payload);
      case "SubagentStop":
        return this.#subagentStop(payload, at);
      case "SessionEnd":
        if (this.#exiting) this.#confirmStop(record);
        this.#exiting = false;
        if (!this.#tracker.current) this.#idle("hook");
        return;
      case "Stop":
        if (!this.#tracker.current) this.#idle("hook");
        return;
      default:
        return;
    }
  }

  #sessionStart(record: RawRecord, payload: JsonObject, at: string): void {
    const session = str(payload.session_id);
    const source = str(payload.source);
    if (source === "clear" && session !== undefined && session !== this.#native && this.#planGone) {
      // "Clear context and implement": a new thread that starts with the plan.
      this.#planSettled("clear", at);
      this.#native = session;
      const turn = this.#turnFor(record, at);
      this.#core.put(this.#core.newItem(`boundary-${record.seq}`, turn, { kind: "system" }, { type: "boundary", kind: "clear", native_id: session } as ItemBody, "Context cleared", record, at));
      this.#core.emit({ type: "session_updated", patch: { context: null } });
      return;
    }
    if (source === "clear" && session !== undefined && session !== this.#native) {
      // `/clear`: a new thread in the same process; its turn holds the command and the boundary.
      this.#native = session;
      if (this.#tracker.current) this.#endTurn(at, "unknown", "hook");
      const matched = this.#userMatch("/clear");
      const turn = this.#startTurn(`clear-${record.seq}`, at, { initiator: { kind: "user" }, ...this.#inputFields(matched) });
      this.#core.put(
        this.#core.newItem(
          `clear-${record.seq}`,
          turn,
          { kind: "user" },
          this.#userBody("/clear", matched && !matched.terminal ? "client" : "terminal", "prompt", matched?.input_id, []),
          "/clear",
          record,
          at,
          matched?.ext ? { ext: matched.ext } : {},
        ),
      );
      this.#core.put(this.#core.newItem(`boundary-${record.seq}`, turn, { kind: "system" }, { type: "boundary", kind: "clear", native_id: session } as ItemBody, "Context cleared", record, at));
      this.#core.emit({ type: "session_updated", patch: { context: null } });
      this.#endTurn(at, "completed", "hook");
      return;
    }
    if (source === "resume" && session !== undefined && session !== this.#native) {
      this.#native = session;
      const turn = this.#turnFor(record, at);
      this.#core.put(
        this.#core.newItem(`boundary-${record.seq}`, turn, { kind: "system" }, { type: "boundary", kind: "resume", native_id: session } as ItemBody, "Another session resumed", record, at),
      );
    }
    if (!this.#tracker.current) this.#idle("hook");
  }

  /** The tool call a nested call belongs to: the latest running cell of that agent in the turn. */
  #cellFor(turn: string | undefined, agent: string | undefined): ToolState | undefined {
    const cells = [...this.#tools.values()].filter(
      (t) => t.name === "exec" && (agent === undefined ? t.actor.kind === "agent" : t.actor.id === agent) && (turn === undefined || t.turn === turn || t.actor.kind === "subagent"),
    );
    const running = cells.filter((t) => t.status === "running" || t.status === "pending");
    return running.at(-1) ?? cells.at(-1);
  }

  #preToolUse(record: RawRecord, payload: JsonObject, at: string, agent: string | undefined): void {
    const id = str(payload.tool_use_id);
    const name = str(payload.tool_name);
    if (id === undefined || name === undefined) return;
    const input = obj(payload.tool_input);
    const command = name === "apply_patch" ? (str(payload.tool_input) ?? str(input?.input) ?? str(input?.patch) ?? str(input?.command)) : str(input?.command);
    const known = this.#inner.get(id);
    let tool = known !== undefined ? this.#tools.get(known) : /^exec-/.test(id) ? this.#cellFor(str(payload.turn_id), agent) : this.#tools.get(id);
    // The hook can precede the cell's rollout record. Never bind it to an already closed cell.
    const nestedQuestion = name === "request_user_input" && agent === undefined && id.startsWith("exec-");
    if (id.startsWith("exec-") && !known && tool?.status !== "running" && tool?.status !== "pending") {
      const pending = { turn: str(payload.turn_id), agent, seq: record.seq };
      if ((name === "Bash" || name === "apply_patch") && command) this.#earlyTools.set(id, { ...pending, name, command });
      if (nestedQuestion) this.#earlyTools.set(id, { ...pending, name });
      if (this.#earlyTools.has(id)) tool = undefined;
    }
    if (nestedQuestion) {
      const turn = tool?.turn ?? this.#turnFor(record, at, str(payload.turn_id));
      this.#question(id, turn, tool, this.#questions(input ?? null), record, at);
    }
    this.#lastPre = { inner: id, agent, ...(tool ? { call: tool.id } : {}), ...(command !== undefined ? { command } : {}) };
    if (!tool) return;
    tool.records.push(record.seq);
    let changed = false;
    if (/^exec-/.test(id) && !tool.inner.has(id)) {
      this.#inner.set(id, tool.id);
      tool.inner.set(id, { tool: name, ...(command !== undefined && name === "Bash" ? { command } : {}), done: false });
      if (!nestedQuestion && name !== "Bash" && name !== "apply_patch" && tool.calls.length === 0) tool.title = name;
      changed = true;
    }
    if (name === "apply_patch" && command && this.#hookPatch(tool, command)) changed = true;
    if (changed) this.#showTool(tool);
    if (agent === undefined) {
      this.#working("hook");
      this.#core.out.setStatus({ activity_detail: { text: shorten(tool.title, 160), tool: tool.name, since: at } });
    }
  }

  #postToolUse(record: RawRecord, payload: JsonObject, at: string): void {
    const id = str(payload.tool_use_id);
    if (id === undefined) return;
    const call = this.#inner.get(id) ?? (this.#tools.has(id) ? id : undefined);
    const tool = call === undefined ? undefined : this.#tools.get(call);
    // The number key can submit a question before the screen ever highlights the chosen row.
    if (payload.tool_name === "request_user_input" && id.startsWith("exec-") && typeof payload.tool_response === "string") this.#answered(`question-${id}`, payload.tool_response, at);
    // The goal tool says the goal's new state.
    if (str(payload.tool_name) === "update_goal") this.#goalFrom(obj(obj(payload.tool_response)?.goal), at, record);
    if (!tool) return;
    tool.records.push(record.seq);
    // It ran: whatever it was asked, it was allowed (a question is settled by its answers).
    if (tool.interaction !== undefined && this.#core.interaction(tool.interaction)?.kind === "permission") this.#settle(tool.interaction, "allowed", at);
    const inner = tool.inner.get(id);
    if (inner) {
      inner.done = true;
      if (inner.output === undefined && typeof payload.tool_response === "string") inner.output = payload.tool_response;
    }
    this.#showTool(tool);
  }

  #permissionRequest(record: RawRecord, payload: JsonObject, at: string, agent: string | undefined): void {
    const name = str(payload.tool_name);
    if (name === undefined) return;
    const input = (payload.tool_input as JsonValue | undefined) ?? null;
    const command = str(obj(input)?.command);
    const pre = this.#lastPre?.agent === agent ? this.#lastPre : undefined;
    const tool = pre?.call !== undefined && (command === undefined || pre.command === undefined || pre.command === command) ? this.#tools.get(pre.call) : this.#cellFor(str(payload.turn_id), agent);
    const id = `perm-${pre?.inner ?? `r${record.seq}`}`;
    if (this.#core.hasInteraction(id)) return;
    const parent = agent && this.#agents.get(agent)?.call;
    const turn = tool?.turn ?? (parent ? this.#tools.get(parent)?.turn : undefined) ?? this.#turnFor(record, at, str(payload.turn_id));
    const mcp = mcpName(name);
    const summary = command ?? (mcp ? `${mcp.server}.${mcp.tool}` : name);
    const reason = str(obj(input)?.description);
    const interaction: Interaction = {
      id,
      occurrence: "",
      rev: 1,
      turn,
      kind: "permission",
      title: mcp ? `Allow the ${mcp.server} MCP server to run ${mcp.tool}?` : `Run ${shorten(summary.split("\n", 1)[0]!, 120)}?`,
      prompt: mcp ? `Allow the ${mcp.server} MCP server to run tool "${mcp.tool}"?` : "Would you like to run the following command?",
      ...(tool ? { tool_call: tool.id } : {}),
      subject: {
        tool: name,
        kind: name === "apply_patch" ? "edit" : mcp ? "other" : "execute",
        summary: shorten(summary.split("\n", 1)[0]!, 200),
        input,
        ...(reason ? { reason } : {}),
      },
      options: PERMISSION_OPTIONS,
      state: "pending",
      answerable: [],
      ...(agent !== undefined ? { subagent: { id: agent, ...(this.#agents.get(agent)?.name ? { name: this.#agents.get(agent)!.name! } : {}) } } : {}),
      created_at: at,
      source: this.#core.source(record),
    };
    if (tool) {
      tool.interaction = id;
      tool.status = "pending";
      tool.records.push(record.seq);
      this.#showTool(tool);
    }
    this.#openInteraction(interaction, record.seq);
  }

  /**
   * The turn was interrupted: an approval still open was answered with Esc
   * at the terminal (no, and stop). A client's interrupt cancels it with the
   * turn instead.
   */
  #interrupted(at: string): void {
    if (this.#clientInterrupt) return;
    for (const interaction of this.#core.openInteractions()) {
      if (interaction.kind !== "permission") continue;
      this.#settle(interaction.id, "denied", at);
    }
  }

  // ------------------------------------------------------------------ the rollout

  #transcript(record: RawRecord): void {
    const text = rawRecordText(record);
    if (text === undefined) return;
    let line: JsonObject;
    try {
      const parsed = JSON.parse(text) as JsonValue;
      if (!isJsonObject(parsed)) return;
      line = parsed;
    } catch {
      this.#core.out.diagnostics.push({ code: "decode_failed", severity: "warning", message: "a record line is not JSON", data: { raw_seq: record.seq } });
      return;
    }
    const at = str(line.timestamp) ?? record.observed_at ?? EPOCH;
    const ordinal = num(line.ordinal);
    const payload = obj(line.payload) ?? {};
    const role = record.label?.split(":")[0];
    // A sub-agent's file (its own lines start at the ordinal its first header names).
    if (role === "subagent") return this.#subagentLine(record, line, payload, at, ordinal);
    // A file found in the date directory is this thread's next segment (a rewind) or another thread's: only this thread's counts.
    const file = record.file?.path;
    const thread = file === undefined ? undefined : threadOf(file);
    if (!this.#replaying && this.#native !== undefined && thread !== undefined && thread !== this.#native && line.type !== "session_meta") return;
    switch (line.type) {
      case "session_meta":
        return this.#sessionMeta(record, payload, file);
      case "turn_context":
        return this.#settings(payload, true);
      case "compacted":
        return this.#compacted(record, at, str(obj(payload)?.turn_id));
      case "token_usage_record": {
        const rec = this.#turns.get(str(payload.turn_id) ?? "");
        if (rec && obj(payload.turn_token_usage)) rec.usage = obj(payload.turn_token_usage);
        return;
      }
      case "response_item":
        return this.#responseItem(record, payload, at);
      case "retained_context":
        return;
      case "event_msg":
        return this.#eventMsg(record, payload, at, ordinal);
      default:
        return;
    }
  }

  #sessionMeta(record: RawRecord, payload: JsonObject, file: string | undefined): void {
    const id = str(payload.id);
    this.#learnScope(str(payload.cwd), file);
    if (id === undefined) return;
    if (this.#native === undefined) this.#native = id;
    if (id !== this.#native || this.#replaying) return;
    const version = str(payload.cli_version);
    if (hasModelEfforts(version)) this.#configure({}, "reported", version);
    else this.#learnGoals(version);
    const base = baseRef(obj(payload.history_base));
    if (base === undefined || file === undefined) return;
    if (rolloutName(file)?.segment !== undefined) {
      // A segment that keeps a prefix of the thread's history (ordinals count on across a fork): the turns from its end on are gone.
      const removed = [...this.#turns.keys()].filter((t) => (this.#turns.get(t)?.firstOrdinal ?? -1) >= base.end);
      if (removed.length > 0) {
        this.#endTurnIfRemoved(removed, record.observed_at ?? EPOCH);
        this.#rewindTo(removed);
      }
      return;
    }
    // A fork: its history is the parent's lines before `end`. They come first; this session's own records wait for them.
    if (base.thread !== id && this.#turns.size === 0 && this.#base === undefined) {
      this.#base = { ref: base, asked: new Set([base.thread]), read: new Set(), until: this.#nowMs + BASE_WAIT_MS };
      this.#core.out.bases.push(base.thread);
    }
  }

  // ------------------------------------------------------------------ a fork's history

  /** A line of another thread's file, read for the history. */
  #baseLine(record: RawRecord): void {
    const text = rawRecordText(record);
    const path = record.file?.path;
    if (text === undefined || path === undefined) return;
    let line: JsonObject | undefined;
    try {
      const parsed = JSON.parse(text) as JsonValue;
      line = isJsonObject(parsed) ? parsed : undefined;
    } catch {
      line = undefined;
    }
    if (!line) return;
    let file = this.#baseFiles.get(path);
    if (!file) {
      file = { lines: [] };
      this.#baseFiles.set(path, file);
    }
    const meta = line.type === "session_meta";
    file.lines.push({ ...(num(line.ordinal) === undefined ? {} : { ordinal: num(line.ordinal)! }), offset: record.file!.offset, length: utf8Encode(text).length, meta, record });
    if (!meta) return;
    file.base = baseRef(obj(obj(line.payload)?.history_base));
    // A parent that is a fork itself: its parent's files are needed too.
    const further = file.base?.thread;
    if (this.#base && further !== undefined && !this.#base.asked.has(further)) {
      this.#base.asked.add(further);
      this.#core.out.bases.push(further);
    }
  }

  /** The bridge read every file of a thread asked for. */
  #baseRead(record: RawRecord): void {
    const native = str(recordObject(record).native_id);
    if (!this.#base || native === undefined) return;
    this.#base.read.add(native);
    if ([...this.#base.asked].every((t) => this.#base!.read.has(t))) this.#baseResolved();
  }

  /** The input a user message delivered; none for the history's lines (they were the parent's). */
  #userMatch(text: string): ReturnType<InputLedger["userMessage"]> {
    return this.#replaying ? undefined : this.#ledger.userMessage(text);
  }

  /** The history is read (or waited for long enough): its lines, then this session's own records. */
  #baseResolved(): void {
    const base = this.#base;
    if (!base) return;
    this.#base = undefined;
    const lines = this.#history(base.ref, 0);
    if (lines.length === 0) {
      this.#core.out.diagnostics.push({
        code: "base_unavailable",
        severity: "info",
        message: `the history this fork refers to (thread ${base.ref.thread}, up to line ${base.ref.end}) was not found`,
        data: { thread: base.ref.thread },
      });
    }
    this.#replaying = true;
    for (const line of lines) this.#transcript(line);
    this.#replaying = false;
    // A turn the parent had not ended at the fork point does not go on here.
    const last = lines.at(-1);
    if (this.#tracker.current && last) this.#endTurn(last.observed_at ?? EPOCH, "unknown", "transcript");
    const held = this.#held;
    this.#held = [];
    for (const record of held) this.#decodeRecord(record);
  }

  /** The lines of `ref.thread` before `ref.end`, from the file the reference points into and the history that file refers to in turn. */
  #history(ref: BaseRef, depth: number): RawRecord[] {
    if (depth > 32) return [];
    const files = [...this.#baseFiles].filter(([path]) => threadOf(path) === ref.thread).map(([, f]) => f);
    const lastLine = (f: BaseFile) => f.lines.find((l) => l.ordinal === ref.end - 1);
    const file =
      files.find((f) => {
        const l = lastLine(f);
        return l !== undefined && (ref.offset === undefined || l.offset + l.length + 1 === ref.offset);
      }) ?? files.find((f) => lastLine(f) !== undefined);
    if (!file) return [];
    const own = file.lines.filter((l) => !l.meta && l.ordinal !== undefined && l.ordinal < ref.end).sort((a, b) => a.ordinal! - b.ordinal!);
    return [...(file.base ? this.#history(file.base, depth + 1) : []), ...own.map((l) => l.record)];
  }

  /** A running turn a rewind removes ends first. */
  #endTurnIfRemoved(removed: readonly string[], at: string): void {
    const current = this.#tracker.current;
    if (current && removed.includes(current.id)) this.#endTurn(at, "unknown", "transcript");
  }

  /** The settings a turn runs with (`turn_context`, `thread_settings_applied`, `configuration_update`). */
  #settings(payload: JsonObject, context: boolean): void {
    const settings = obj(payload.thread_settings) ?? payload;
    const collaboration = obj(settings.collaboration_mode);
    const model = str(settings.model);
    const effort = str(settings.reasoning_effort) ?? str(obj(collaboration?.settings)?.reasoning_effort) ?? str(settings.effort);
    const mode = context ? permissionPreset(str(settings.approval_policy), str(obj(settings.sandbox_policy)?.type), str(settings.approvals_reviewer)) : undefined;
    const collab = str(collaboration?.mode);
    this.#configure({ ...(model ? { model } : {}), ...(effort ? { effort } : {}), ...(mode ? { mode } : {}), ...(collab ? { collaboration: collab } : {}) });
  }

  /** The settings: all apply now (the `/model` picker for this session only, `/permissions`, Shift+Tab). */
  #configure(change: { model?: string; effort?: string; mode?: string; collaboration?: string }, source: "reported" | "screen" = "reported", version?: string): void {
    const next = { ...this.#config, ...change };
    const advanced = !this.#advancedEffort && hasAdvancedReasoning(version);
    if (advanced) this.#advancedEffort = true;
    const extended = !this.#modelEfforts && hasModelEfforts(version);
    if (extended) this.#modelEfforts = true;
    this.#learnGoals(version);
    const choicesChanged = (advanced || extended) && next.effort !== undefined;
    if (!choicesChanged && jsonEqual(next, this.#config)) return;
    for (const key of ["model", "effort", "mode", "collaboration"] as const) if (change[key] !== undefined && change[key] !== this.#config[key]) this.#configSource[key] = source;
    this.#config = next;
    if (change.mode !== undefined) this.#core.out.fact("permission_mode", change.mode);
    const from = (key: "model" | "effort" | "mode" | "collaboration") => this.#configSource[key] ?? "reported";
    const options: ConfigOption[] = [];
    const add = (key: "mode" | "collaboration" | "model" | "effort", category: "mode" | "model" | "effort", label: string, choices?: ConfigOption["choices"]) => {
      const value = next[key];
      if (value !== undefined) options.push({ id: key, category, label, value, value_source: from(key), ...(choices ? { choices } : {}), settable: true, applies: "now" });
    };
    add("mode", "mode", "Permissions", MODE_CHOICES);
    add("collaboration", "mode", "Collaboration mode", COLLABORATION_CHOICES);
    add("model", "model", "Model");
    const levels: string[] = [...LEGACY_EFFORTS];
    if (this.#advancedEffort || next.effort === "max") levels.push("max");
    if (this.#modelEfforts) {
      levels.push(...modelEfforts(next.model));
      if (next.effort && !levels.includes(next.effort)) levels.push(next.effort);
    }
    add(
      "effort",
      "effort",
      "Reasoning effort",
      levels.map((value) => ({ value })),
    );
    this.#core.emit({ type: "session_updated", patch: { config: options } });
  }

  #eventMsg(record: RawRecord, payload: JsonObject, at: string, ordinal: number | undefined): void {
    switch (str(payload.type)) {
      case "task_started": {
        const id = str(payload.turn_id);
        if (id === undefined || this.#turns.has(id)) return;
        const trigger = str(obj(payload.turn_attribution)?.turn_trigger);
        const command = this.#command;
        this.#command = undefined;
        // A slash command's turn (`/compact`, `/review`, the first turn of `/goal`) is the user's; later goal turns are the agent's own.
        const initiator: Actor = trigger === "user" || command !== undefined || trigger === undefined ? { kind: "user" } : { kind: "system" };
        const matched = command ? this.#userMatch(command.text) : undefined;
        const turn = this.#startTurn(id, at, { initiator, ...this.#inputFields(matched), ...(ordinal === undefined ? {} : { ordinal }) });
        const kind = str(payload.collaboration_mode_kind);
        if (kind) this.#configure({ collaboration: kind });
        if (command) {
          const rec = this.#turns.get(turn)!;
          rec.users++;
          this.#core.put(
            this.#core.newItem(
              `command-${command.seq}`,
              turn,
              { kind: "user" },
              this.#userBody(command.text, matched && !matched.terminal ? "client" : "terminal", "prompt", matched?.input_id, []),
              command.text,
              { ...record, seq: command.seq },
              command.at,
              matched?.ext ? { ext: matched.ext } : {},
            ),
          );
        }
        return;
      }
      case "task_complete": {
        const id = str(payload.turn_id);
        // Another turn of ours that is over already: nothing to end (a turn this file never started, a review's, ends the running one).
        if (id !== undefined && this.#tracker.current?.id !== id && this.#turns.has(id)) return;
        this.#endTurn(at, "completed", "transcript", { stop_reason: "end_turn", ...(num(payload.duration_ms) === undefined ? {} : { duration_ms: Math.round(num(payload.duration_ms)!) }) });
        return;
      }
      case "turn_aborted": {
        const id = str(payload.turn_id);
        if (id !== undefined && this.#tracker.current?.id !== id && this.#turns.has(id)) return;
        this.#endTurn(at, "interrupted", "transcript", { stop_reason: "cancelled" });
        this.#queueReturned = true;
        return;
      }
      case "item_completed":
        return this.#itemCompleted(record, obj(payload.item) ?? {}, str(payload.turn_id), at);
      case "thread_settings_applied":
        return this.#settings(payload, false);
      case "token_count":
        return this.#tokenCount(payload, at);
      case "thread_goal_updated":
        return this.#goalFrom(obj(payload.goal), at, record);
      case "error": {
        const turn = this.#turnFor(record, at);
        const message = str(payload.message) ?? "error";
        this.#core.put(this.#core.newItem(`error-${record.seq}`, turn, { kind: "system" }, { type: "error", name: "api_error", message, ends_turn: false } as ItemBody, message, record, at));
        return;
      }
      default:
        return;
    }
  }

  #tokenCount(payload: JsonObject, at: string): void {
    const info = obj(payload.info);
    const last = obj(info?.last_token_usage);
    const window = num(info?.model_context_window);
    if (last && num(last.total_tokens) !== undefined) {
      this.#core.emit({ type: "session_updated", patch: { context: { used_tokens: num(last.total_tokens)!, ...(window ? { window_tokens: window } : {}), source: "agent", updated_at: at } } });
    }
    const limits = obj(payload.rate_limits);
    if (!limits) return;
    const out: UsageLimit[] = [];
    for (const key of ["primary", "secondary"]) {
      const l = obj(limits[key]);
      if (!l) continue;
      const used = num(l.used_percent);
      const resets = num(l.resets_at);
      out.push({
        name: windowName(num(l.window_minutes)),
        ...(used === undefined ? {} : { used_percent: used }),
        ...(resets === undefined ? {} : { resets_at: timestampFromMillis(resets * 1000) }),
        state: used !== undefined && used >= 100 ? "exceeded" : used !== undefined && used >= 80 ? "warning" : "ok",
      });
    }
    if (out.length > 0) this.#core.emit({ type: "session_updated", patch: { limits: out } });
  }

  #goalFrom(goal: JsonObject | undefined, at: string, record: RawRecord): void {
    if (!goal) return;
    const text = str(goal.objective);
    if (text === undefined) return;
    const status = str(goal.status);
    const next: AgentExtra = { key: "goal", label: "Goal", text, ...(status ? { status: status === "complete" ? "completed" : status } : {}), updated_at: at };
    const met = status === "complete" && this.#goal?.status !== "completed";
    this.#setGoal(next);
    if (met) {
      const turn = this.#turnFor(record, at);
      this.#core.put(this.#core.newItem(`goal-met-${record.seq}`, turn, { kind: "agent" }, { type: "card", kind: "goal", title: "Goal met", text } as ItemBody, `Goal met: ${text}`, record, at));
    }
  }

  #setGoal(goal: AgentExtra | undefined): void {
    if (jsonEqual(goal, this.#goal)) return;
    const had = this.#goal !== undefined;
    this.#goal = goal;
    this.#core.emit({ type: "session_updated", patch: { extras: goal ? [goal] : [] } });
    if (had !== (goal !== undefined)) this.#core.emit({ type: "session_updated", patch: { actions: agentActions(goal !== undefined, this.#goals) } });
  }

  // ------------------------------------------------------------------ response items

  #responseItem(record: RawRecord, payload: JsonObject, at: string): void {
    const turnId = str(obj(payload.internal_chat_message_metadata_passthrough)?.turn_id);
    switch (str(payload.type)) {
      case "message":
        if (payload.role === "user") this.#injected(record, contentText(payload.content), at);
        return;
      case "custom_tool_call":
        return this.#cellCall(record, payload, at, turnId, { kind: "agent" });
      case "custom_tool_call_output":
        return this.#cellResult(record, str(payload.call_id), payload.output as JsonValue | undefined, at);
      case "function_call":
        return this.#functionCall(record, payload, at, turnId, { kind: "agent" });
      case "function_call_output":
        return this.#functionResult(record, str(payload.call_id), payload.output as JsonValue | undefined, at);
      case "configuration_update":
        return this.#settings({ reasoning_effort: str(obj(payload.reasoning)?.effort) ?? null } as JsonObject, false);
      case "web_search_call": {
        const id = str(payload.id) ?? `search-${record.seq}`;
        const query = str(obj(payload.action)?.query);
        const turn = this.#turnFor(record, at, turnId);
        const tool = this.#newTool(id, "web_search", (payload.action as JsonValue | undefined) ?? null, turn, { kind: "agent" }, record, at, "web_search", searchTitle(query));
        tool.status = str(payload.status) === "completed" ? "completed" : "running";
        this.#showTool(tool);
        return;
      }
      default:
        return;
    }
  }

  /** A user message that is Codex's own context: what a slash command did. */
  #injected(record: RawRecord, text: string, at: string): void {
    const context = internalContext(text);
    if (context?.source !== "user_goal") return;
    const action = goalAction(context.body);
    if (!action) return;
    if ("set" in action) {
      // The goal's first turn follows: the command goes into it.
      this.#command = { text: `/goal ${action.set}`, seq: record.seq, at };
      this.#setGoal({ key: "goal", label: "Goal", text: action.set, status: "active", updated_at: at });
      return;
    }
    if ("clear" in action) {
      // `/goal clear` runs no turn: a turn of its own for the command.
      if (this.#tracker.current) {
        this.#setGoal(undefined);
        return;
      }
      const matched = this.#userMatch("/goal clear");
      const turn = this.#startTurn(`command-${record.seq}`, at, { initiator: { kind: "user" }, ...this.#inputFields(matched) });
      this.#core.put(this.#commandItem("/goal clear", turn, record, at, matched));
      this.#setGoal(undefined);
      this.#endTurn(at, "completed", "transcript");
    }
  }

  /** The user message of a slash command Codex records no message for, matched with the input that typed it. */
  #commandMessage(turn: string, text: string, record: RawRecord, at: string): void {
    const rec = this.#turns.get(turn);
    if (rec) rec.users++;
    const matched = this.#userMatch(text);
    if (matched && rec && rec.turn.input === undefined && this.#tracker.current?.id === turn) {
      for (const event of this.#tracker.update({ input: matched.input_id, ...(matched.ext ? { ext: matched.ext } : {}) })) {
        if (event.type === "turn_updated") this.#remember(event.turn as Turn);
        this.#core.emit(event);
      }
    }
    this.#core.put(this.#commandItem(text, turn, record, at, matched));
  }

  /** The user message of a slash command: what Codex ran, and the input that typed it. */
  #commandItem(text: string, turn: string, record: RawRecord, at: string, matched: ReturnType<InputLedger["userMessage"]>): Item {
    return this.#core.newItem(
      `command-${record.seq}`,
      turn,
      { kind: "user" },
      this.#userBody(text, matched && !matched.terminal ? "client" : "terminal", "prompt", matched?.input_id, []),
      text,
      record,
      at,
      matched?.ext ? { ext: matched.ext } : {},
    );
  }

  #userBody(text: string, origin: "client" | "terminal" | "system", delivery: "prompt" | "steer", input: string | undefined, attachments: Attachment[]): ItemBody {
    return { type: "user_message", text, origin, delivery, ...(input === undefined ? {} : { input_id: input }), ...(attachments.length > 0 ? { attachments } : {}) } as ItemBody;
  }

  /** A new tool call of the agent's. */
  #newTool(id: string, name: string, input: JsonValue, turn: string, actor: Actor, record: RawRecord, at: string, kind: ToolKind, title: string, parent?: string): ToolState {
    const tool: ToolState = {
      id,
      name,
      kind,
      title,
      input,
      turn,
      actor,
      ...(parent ? { parent } : {}),
      status: "running",
      calls: [],
      inner: new Map(),
      diffs: [],
      locations: [],
      outputCut: false,
      started_at: at,
      records: [record.seq],
      channel: record.channel,
    };
    this.#tools.set(id, tool);
    return tool;
  }

  /** An `exec` cell: JavaScript calling nested tools; what it does is read from its code (the hooks and items tell the rest). */
  #cellCall(record: RawRecord, payload: JsonObject, at: string, turnId: string | undefined, actor: Actor, parent?: string, turnOverride?: string): void {
    const id = str(payload.call_id);
    const name = str(payload.name) ?? "exec";
    if (id === undefined || this.#tools.has(id)) return;
    const source = str(payload.input) ?? "";
    const turn = turnOverride ?? this.#turnFor(record, at, turnId);
    const calls = name === "exec" ? cellCalls(source) : name === "apply_patch" ? [{ tool: "apply_patch", ...(source ? { patch: source } : {}) }] : [];
    const { kind, title, mcp, files } = this.#describe(name, calls);
    const tool = this.#newTool(id, name, source, turn, actor, record, at, kind, title, parent);
    tool.calls = calls;
    if (mcp) tool.mcp = mcp;
    for (const f of files) this.#addLocation(tool, f);
    for (const call of calls) {
      if (call.tool === "apply_patch" && call.patch !== undefined) this.#applyPatchDiffs(tool, call.patch);
    }
    for (const [inner, pre] of this.#earlyTools) {
      if (name !== "exec" || pre.agent !== actor.id || (turnId && pre.turn && pre.turn !== turnId)) continue;
      this.#earlyTools.delete(inner);
      this.#inner.set(inner, id);
      tool.inner.set(inner, { tool: pre.name, ...(pre.name === "Bash" && { command: pre.command }), done: false });
      if (pre.name === "apply_patch") {
        tool.records.unshift(pre.seq);
        this.#hookPatch(tool, pre.command);
      }
      if (pre.name === "request_user_input") {
        const question = this.#core.interaction(`question-${inner}`);
        if (question) {
          tool.records.unshift(pre.seq);
          this.#linkQuestion(tool, question.id, question.questions ?? []);
          this.#updateInteraction({ ...question, tool_call: id });
        }
      }
      const permission = this.#core.interaction(`perm-${inner}`);
      if (permission && !permission.tool_call) {
        tool.interaction = permission.id;
        tool.status = "pending";
        this.#updateInteraction({ ...permission, tool_call: id });
      }
    }
    this.#showTool(tool);
    if (actor.kind === "agent") {
      this.#working("transcript");
      this.#core.out.setStatus({ activity_detail: { text: shorten(tool.title, 160), tool: name, since: at } });
    }
  }

  /** Kind and title of a cell from the nested calls in its code, and the files its patches touch. */
  #describe(name: string, calls: readonly CellCall[]): { kind: ToolKind; title: string; mcp?: { server: string; tool: string }; files: string[] } {
    const first = calls[0];
    if (!first) return { kind: "other", title: name === "exec" ? "Run a script" : name, files: [] };
    const mcp = mcpName(first.tool);
    if (mcp) return { kind: "other", title: `${mcp.server}.${mcp.tool}`, mcp, files: [] };
    if (first.tool === "exec_command" || first.tool === "write_stdin") {
      const commands = calls.filter((c) => c.cmd !== undefined).map((c) => c.cmd!.split("\n", 1)[0]!);
      return { kind: "execute", title: commands.length > 0 ? `Run ${shorten(commands.join("; "), 200)}` : "Run a command", files: [] };
    }
    if (first.tool === "apply_patch") {
      const files = calls.flatMap((c) => (c.patch === undefined ? [] : patchFiles(c.patch).map((f) => f.path)));
      return { kind: "edit", title: files.length > 0 ? `Edit ${files.map((f) => this.#path(f)).join(", ")}` : "Edit files", files };
    }
    if (first.tool === "view_image") return { kind: "read", title: "View an image", files: [] };
    if (first.tool === "update_goal") return { kind: "other", title: "Update the goal", files: [] };
    return { kind: "other", title: first.tool, files: [] };
  }

  /** A cell's result: done (unless it still runs as a cell to wait on), aborted, or failed. */
  #cellResult(record: RawRecord, id: string | undefined, output: JsonValue | undefined, at: string): void {
    const tool = id === undefined ? undefined : this.#tools.get(id);
    if (!tool) return;
    tool.records.push(record.seq);
    const result = cellOutput(output);
    if (result.state === "running") {
      if (result.cell) this.#cells.set(result.cell, tool.id);
      this.#showTool(tool);
      return;
    }
    this.#cellEnded(tool, result, at);
  }

  #cellEnded(tool: ToolState, result: ReturnType<typeof cellOutput>, at: string): void {
    if (tool.interaction !== undefined && result.state !== "aborted" && this.#core.interaction(tool.interaction)?.kind === "permission") this.#settle(tool.interaction, "allowed", at);
    tool.ended_at = at;
    // A caught verification error produces no FileChange or PostToolUse. The outer script can still finish successfully.
    const rejectedPatch =
      result.state === "completed" &&
      tool.kind === "edit" &&
      /^apply_patch verification failed:/.test(result.text.trimStart()) &&
      [...tool.inner.values()].some((call) => call.tool === "apply_patch" && !call.done);
    if (result.state === "aborted") {
      tool.status = "cancelled";
      tool.error = result.text;
    } else if (result.state === "failed" || rejectedPatch) {
      tool.scriptFailed = true;
      tool.status = "failed";
      tool.error = shorten(result.text.trim() || "the script failed", 500);
    } else {
      const failed = [...tool.inner.values()].find((c) => c.done && c.exit_code !== undefined && c.exit_code !== 0);
      tool.status = failed ? "failed" : "completed";
      if (failed) tool.error = `exit code ${failed.exit_code}`;
    }
    if (tool.output === undefined && (tool.inner.size === 0 || (tool.kind === "edit" && tool.status === "failed"))) tool.output = trimEnd(result.text);
    // Rejection supplies no execution id. Hook order cannot distinguish parallel calls, and a partial rollout can omit a hook.
    if (result.rejectedLaunch) {
      const { command } = result.rejectedLaunch;
      // Count computed calls too. Repeated calls elsewhere can also mask a missing duplicate in the total.
      const calls = tool.calls.filter((c) => c.tool === "exec_command");
      const observed = [...tool.inner.values()].filter((c) => c.tool === "Bash");
      const matches = command === undefined ? observed : observed.filter((c) => c.command === command);
      const missingDuplicate = command !== undefined && calls.filter((c) => c.cmd === command).length > matches.length;
      const pending = matches.filter((c) => !c.done);
      if (pending.length === 1 && observed.length >= calls.length && !missingDuplicate) pending[0]!.done = true;
    }
    // All other unfinished commands may still be running, even when the script failed.
    for (const [inner, command] of tool.inner) {
      if (command.done || result.state === "aborted" || (command.tool !== undefined && command.tool !== "Bash")) continue;
      tool.background = true;
      this.#core.work.start(inner, {
        kind: "shell",
        tool_call: tool.id,
        started_at: tool.started_at,
        ...(tool.actor.id && { parent: tool.actor.id }),
        ...(command.command ? { command: command.command, label: shorten(command.command, 80) } : {}),
      });
    }
    this.#showTool(tool);
  }

  #functionCall(record: RawRecord, payload: JsonObject, at: string, turnId: string | undefined, actor: Actor, parent?: string, turnOverride?: string): void {
    const id = str(payload.call_id);
    const name = str(payload.name);
    if (id === undefined || name === undefined || this.#tools.has(id)) return;
    let args: JsonValue = str(payload.arguments) ?? null;
    try {
      args = JSON.parse(str(payload.arguments) ?? "null") as JsonValue;
    } catch {
      // kept as text
    }
    const turn = turnOverride ?? this.#turnFor(record, at, turnId);
    const a = obj(args) ?? {};
    switch (name) {
      case "wait": {
        // Waits on a cell that still runs: not a call of its own.
        const tool = this.#newTool(id, name, args, turn, actor, record, at, "other", "Wait", parent);
        tool.hidden = true;
        const cell = str(a.cell_id);
        if (cell !== undefined) tool.output = cell;
        return;
      }
      case "update_plan": {
        this.#showTool(this.#newTool(id, name, args, turn, actor, record, at, "todo", "Update steps", parent));
        return;
      }
      case "request_user_input": {
        const tool = this.#newTool(id, name, args, turn, actor, record, at, "question", "Ask a question", parent);
        const questions = this.#questions(args);
        if (questions[0]) tool.title = shorten(`Ask: ${questions[0].text}`, 200);
        this.#showTool(tool);
        if (actor.kind === "agent") this.#question(id, turn, tool, questions, record, at);
        return;
      }
      case "spawn_agent": {
        const task = str(a.task_name) ?? "sub-agent";
        const tool = this.#newTool(id, name, args, turn, actor, record, at, "task", `Sub-agent: ${task}`, parent);
        tool.subagent = { id: "", name: task, status: "running" };
        this.#showTool(tool);
        return;
      }
      case "wait_agent": {
        const tool = this.#newTool(id, name, args, turn, actor, record, at, "task", "Wait for sub-agents", parent);
        this.#showTool(tool);
        return;
      }
      case "apply_patch": {
        const patch = typeof args === "string" ? args : (str(a.input) ?? str(a.patch));
        const files = patch === undefined ? [] : patchFiles(patch).map((f) => f.path);
        const title = files.length > 0 ? `Edit ${files.map((f) => this.#path(f)).join(", ")}` : "Edit files";
        const tool = this.#newTool(id, name, args, turn, actor, record, at, "edit", title, parent);
        if (patch !== undefined) this.#applyPatchDiffs(tool, patch);
        this.#showTool(tool);
        return;
      }
      default: {
        const tool = this.#newTool(id, name, args, turn, actor, record, at, name === "view_image" ? "read" : "other", name, parent);
        this.#showTool(tool);
      }
    }
  }

  #functionResult(record: RawRecord, id: string | undefined, output: JsonValue | undefined, at: string): void {
    const tool = id === undefined ? undefined : this.#tools.get(id);
    if (!tool) return;
    tool.records.push(record.seq);
    if (tool.name === "wait") {
      const cell = tool.output === undefined ? undefined : this.#cells.get(tool.output);
      const waited = cell === undefined ? undefined : this.#tools.get(cell);
      const result = cellOutput(output);
      if (waited && result.state !== "running") {
        this.#cells.delete(tool.output!);
        waited.records.push(record.seq);
        this.#cellEnded(waited, result, at);
      }
      return;
    }
    const text = typeof output === "string" ? output : Array.isArray(output) ? output.map((o) => str(obj(o)?.text) ?? "").join("") : JSON.stringify(output ?? null);
    tool.status = "completed";
    tool.ended_at = at;
    tool.output = text;
    if (tool.name === "request_user_input") this.#answered(tool.interaction, text, at);
    if (tool.name === "update_plan") {
      // Rollouts carry the native acknowledgement as text, including rejections in plan mode.
      if (text.trim() !== "Plan updated") tool.status = "failed";
      else {
        const entries = planEntries(obj(tool.input)?.plan);
        if (entries) tool.todos = entries;
      }
    }
    this.#showTool(tool);
    if (tool.todos && tool.status === "completed" && !tool.parent && tool.actor.kind === "agent") {
      this.#core.out.fact("todo_tool", "seen");
      this.#core.emit({ type: "session_updated", patch: { todos: { entries: tool.todos, item: tool.id, turn: tool.turn, updated_at: at } } });
    }
  }

  // ------------------------------------------------------------------ item_completed

  #itemCompleted(record: RawRecord, item: JsonObject, turnId: string | undefined, at: string, actor: Actor = { kind: "agent" }, parent?: string, turnOverride?: string): void {
    const type = str(item.type);
    const id = str(item.id);
    switch (type) {
      case "UserMessage":
        if (actor.kind !== "agent") return;
        return this.#userMessage(record, item, turnId, at);
      case "AgentMessage": {
        if (id === undefined) return;
        const delivered = item.delivery === "async";
        const questions = delivered ? asyncQuestions(item.questions) : [];
        const text = localLinks(contentText(item.content)) || questions.map((q) => q.title).join("\n\n");
        if (text === "") return;
        const turn = turnOverride ?? this.#turnFor(record, at, turnId);
        // Codex may mark the delivery final and reuse the function call id. Its later receipt updates only the tool.
        const phase = str(item.phase);
        const fields = delivered
          ? { delivery: "async", ...(questions.length > 0 && { questions }) }
          : phase === "commentary"
            ? { phase: "commentary" }
            : phase === "final_answer"
              ? { phase: "final" }
              : {};
        this.#core.put(this.#core.newItem(delivered ? `async-${id}` : id, turn, actor, { type: "agent_message", text, ...fields } as ItemBody, text, record, at, parent ? { parent } : {}));
        return;
      }
      case "Reasoning": {
        if (id === undefined) return;
        const summary = arr(item.summary_text)
          .flatMap((t) => (typeof t === "string" ? [t] : []))
          .join("\n\n");
        const turn = turnOverride ?? this.#turnFor(record, at, turnId);
        this.#core.put(
          this.#core.newItem(
            id,
            turn,
            actor,
            { type: "reasoning", summary: true, ...(summary ? { text: summary } : { redacted: true }) } as ItemBody,
            summary || "Thinking",
            record,
            at,
            parent ? { parent } : {},
          ),
        );
        return;
      }
      case "Plan": {
        if (id === undefined) return;
        const text = str(item.text) ?? "";
        const turn = turnOverride ?? this.#turnFor(record, at, turnId);
        this.#plan = { item: id, text };
        this.#core.put(
          this.#core.newItem(id, turn, actor, { type: "plan_document", text, status: "proposed" } as ItemBody, shorten(text.split("\n", 1)[0] ?? "Plan", 160), record, at, parent ? { parent } : {}),
        );
        return;
      }
      case "CommandExecution":
        return this.#commandExecution(record, item, turnId, at, actor);
      case "FileChange":
        return this.#fileChange(record, item, turnId, actor);
      case "McpToolCall":
        return this.#mcpToolCall(record, item);
      case "ContextCompaction": {
        const turn = turnOverride ?? this.#turnFor(record, at, turnId);
        this.#core.put(
          this.#core.newItem(
            id ?? `compaction-${record.seq}`,
            turn,
            { kind: "system" },
            { type: "compaction", trigger: this.#compactTrigger ?? "auto" } as ItemBody,
            "Conversation compacted",
            record,
            at,
          ),
        );
        this.#compactTrigger = undefined;
        this.#core.emit({ type: "session_updated", patch: { context: null } });
        return;
      }
      case "SubAgentActivity":
        return this.#subagentActivity(item, at);
      case "EnteredReviewMode":
        return this.#enteredReview(record, item, turnId, at);
      case "ExitedReviewMode":
        return this.#exitedReview(record, item, turnId, at);
      case "HookPrompt": {
        const text = arr(item.fragments)
          .map((f) => str(obj(f)?.text) ?? "")
          .join("\n")
          .trim();
        if (text === "" || id === undefined) return;
        const turn = this.#turnFor(record, at, turnId);
        this.#core.put(this.#core.newItem(id, turn, { kind: "system" }, this.#userBody(text, "system", "prompt", undefined, []), text, record, at, { hidden: true }));
        return;
      }
      case "WebSearch": {
        const query = str(item.query);
        const turn = this.#turnFor(record, at, turnId);
        const tool =
          this.#tools.get(id ?? "") ?? this.#newTool(id ?? `search-${record.seq}`, "web_search", (item as JsonValue) ?? null, turn, actor, record, at, "web_search", searchTitle(query), parent);
        tool.status = "completed";
        tool.ended_at = at;
        this.#showTool(tool);
        return;
      }
      default:
        return;
    }
  }

  #userMessage(record: RawRecord, item: JsonObject, turnId: string | undefined, at: string): void {
    const id = str(item.id) ?? `user-${record.seq}`;
    if (this.#core.items.has(id)) return;
    const parts = arr(item.content).map((p) => obj(p) ?? {});
    const text = parts.flatMap((p) => (p.type === "text" && typeof p.text === "string" ? [p.text] : [])).join("\n");
    const images = parts.filter((p) => p.type === "local_image" || p.type === "image");
    const attachments: Attachment[] = images.map((p, index) => {
      const path = str(p.path);
      const trimmed = path?.replace(/[\\/]+$/, "");
      const name = trimmed === undefined ? undefined : trimmed.slice(Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\")) + 1);
      return { kind: "image", ...(name ? { name } : {}), ref: `raw:${record.seq}:${index}` };
    });
    if (this.#planGone && text.trim() === IMPLEMENT) this.#planSettled("allow", at);
    // A client's input, or feedback a client's answer sent after staying in plan mode.
    // After an interrupt Codex puts its whole queue back into the composer, and sends it as one message.
    const messages = this.#replaying ? [text] : this.#ledger.merged(text, this.#queueReturned);
    this.#queueReturned = false;
    const delivered = this.#replaying ? {} : this.#ledger.clientMessage(messages[0]!);
    const matched = delivered.input;
    let turn: string;
    const rec = turnId === undefined ? undefined : this.#turns.get(turnId);
    if (rec) turn = turnId!;
    else if (this.#tracker.current) turn = this.#tracker.current.id;
    else turn = this.#startTurn(turnId ?? `user-${record.seq}`, at, { initiator: { kind: "user" }, ...this.#inputFields(matched) });
    const tr = this.#turns.get(turn)!;
    // The prompt a review runs with is Codex's own.
    if (!matched && !delivered.answer && [...this.#tools.values()].some((t) => t.name === "review" && t.turn === turn)) {
      this.#core.put(this.#core.newItem(id, turn, { kind: "system" }, this.#userBody(text, "system", "prompt", undefined, attachments), text, record, at, { hidden: true }));
      return;
    }
    const steer = tr.users > 0;
    tr.users++;
    // The client input that started the turn.
    if (!steer && matched && tr.turn.input === undefined && this.#tracker.current?.id === turn) {
      for (const event of this.#tracker.update({ input: matched.input_id, ...(matched.ext ? { ext: matched.ext } : {}) })) {
        if (event.type === "turn_updated") this.#remember(event.turn as Turn);
        this.#core.emit(event);
      }
    }
    const pictures = messages.length > 1 ? imagesByMessage(messages, attachments) : [attachments];
    for (const [n, message] of messages.entries()) {
      const delivery = n === 0 ? delivered : this.#ledger.clientMessage(message);
      const input = delivery.input;
      this.#core.put(
        this.#core.newItem(
          n === 0 ? id : `${id}-part-${n}`,
          turn,
          { kind: "user" },
          this.#userBody(message, (input && !input.terminal) || delivery.answer ? "client" : "terminal", steer ? "steer" : "prompt", input?.input_id, pictures[n]!),
          message,
          record,
          at,
          input?.ext ? { ext: input.ext } : {},
        ),
      );
    }
  }

  /** A nested command's result: it goes into the cell that ran it. */
  #commandExecution(record: RawRecord, item: JsonObject, turnId: string | undefined, at: string, actor: Actor): void {
    const id = str(item.id);
    if (id === undefined) return;
    let tool = this.#tools.get(this.#inner.get(id) ?? "") ?? this.#cellFor(turnId, actor.kind === "subagent" ? actor.id : undefined);
    const argv = arr(item.command).flatMap((c) => (typeof c === "string" ? [c] : []));
    const command = argv.length >= 3 && /^-l?c$/.test(argv[1]!) ? argv.slice(2).join(" ") : (str(obj(arr(item.parsed_cmd)[0])?.cmd) ?? argv.join(" "));
    if (!tool) {
      // A command of its own (copied into a review's thread): a call of its own.
      const turn = this.#turnFor(record, at, turnId);
      const review = [...this.#tools.values()].find((t) => t.name === "review" && t.turn === turn);
      tool = this.#newTool(
        id,
        "exec_command",
        { cmd: command },
        turn,
        review ? { kind: "subagent", ...(review.subagent?.id ? { id: review.subagent.id } : {}), name: "review" } : actor,
        record,
        at,
        "execute",
        `Run ${shorten(command.split("\n", 1)[0]!, 200)}`,
        review?.id,
      );
    } else tool.records.push(record.seq);
    this.#inner.set(id, tool.id);
    if (tool.interaction && item.status === "declined") this.#settle(tool.interaction, "denied", at);
    const output = str(item.aggregated_output);
    const known = tool.inner.get(id);
    const cwd = filePath(str(item.cwd));
    const done: Command = {
      tool: known?.tool ?? "Bash",
      command: known?.command ?? command,
      ...(cwd === undefined ? {} : { cwd }),
      ...(num(item.exit_code) === undefined ? {} : { exit_code: num(item.exit_code)! }),
      ...(output === undefined ? (known?.output === undefined ? {} : { output: known.output }) : { output }),
      done: true,
    };
    tool.inner.set(id, done);
    if (output !== undefined) {
      tool.output = [...tool.inner.values()].flatMap((c) => (c.output === undefined ? [] : [trimEnd(c.output)])).join("\n");
      tool.outputCut = output.length >= OUTPUT_CAP;
    }
    const duration = obj(item.duration);
    if (duration) tool.duration_ms = Math.round((num(duration.secs) ?? 0) * 1000 + (num(duration.nanos) ?? 0) / 1e6);
    // A signal can follow the acknowledgement. The generic failure codes
    // seen for unified-exec require a silent exit in the very same frame.
    const signal = done.exit_code === 143 || done.exit_code === 130 || done.exit_code === 137;
    const silent = item.source === "unified_exec_startup" && item.status === "failed" && output === "" && (done.exit_code === 1 || done.exit_code === -1);
    const sameFrame = record.term_seq !== undefined && this.#stopping.get(id) === record.term_seq;
    const cancelled = this.#stopping.delete(id) && (signal || (silent && sameFrame));
    if ((signal || silent) && record.term_seq !== undefined && this.#pendingStop?.exits.has(id)) this.#pendingStop.exits.set(id, { frame: record.term_seq, signal });
    const failed = item.status === "failed" || (done.exit_code ?? 0) !== 0;
    if (
      this.#core.work.end(id, cancelled ? "cancelled" : failed ? "failed" : "completed", at, {
        exit_code: done.exit_code,
        duration_ms: tool.duration_ms,
        last_line: output?.trimEnd().split("\n").at(-1) || undefined,
      })
    )
      tool.ended_at = at;
    // A late command failure can fail its cell, but a sibling's result cannot undo a failure or replace the script's own error.
    if (tool.status !== "running" && tool.status !== "pending") {
      if (!tool.scriptFailed && (tool.status === "completed" || tool.status === "failed") && (done.exit_code ?? 0) !== 0) {
        tool.status = "failed";
        tool.error = `exit code ${done.exit_code}`;
      }
    } else if (tool.name === "exec_command") {
      tool.status = str(item.status) === "failed" || (done.exit_code ?? 0) !== 0 ? "failed" : "completed";
      tool.ended_at = at;
    }
    this.#showTool(tool);
  }

  #addLocation(tool: ToolState, path: string): void {
    const shown = this.#path(path);
    if (!tool.locations.some((p) => this.#path(p) === shown)) tool.locations.push(path);
  }

  /** The hook can supply the actual patch for a computed argument, before or after the cell. */
  #hookPatch(tool: ToolState, patch: string): boolean {
    if (tool.diffs.length) return false;
    this.#applyPatchDiffs(tool, patch);
    if (!tool.diffs.length) return false;
    if (tool.kind === "other") tool.kind = "edit";
    if (tool.kind === "edit") tool.title = `Edit ${tool.locations.map((p) => this.#path(p)).join(", ")}`;
    return true;
  }

  #applyPatchDiffs(tool: ToolState, patch: string): void {
    for (const entry of parseApplyPatch(patch)) {
      addDiff(tool.diffs, entry, "patch", this.#scope);
      this.#addLocation(tool, entry.path);
    }
  }

  #fileChange(record: RawRecord, item: JsonObject, turnId: string | undefined, actor: Actor): void {
    const id = str(item.id);
    const agent = actor.kind === "subagent" ? actor.id : undefined;
    const tool =
      this.#tools.get(this.#inner.get(id ?? "") ?? "") ??
      this.#tools.get(id ?? "") ??
      this.#cellFor(turnId, agent) ??
      [...this.#tools.values()]
        .filter(
          (t) => t.name === "apply_patch" && (agent === undefined ? t.actor.kind === "agent" : t.actor.id === agent) && (turnId === undefined || t.turn === turnId || t.actor.kind === "subagent"),
        )
        .at(-1);
    if (!tool) return;
    tool.records.push(record.seq);
    if (id !== undefined) this.#inner.set(id, tool.id);
    if (tool.kind === "other" || tool.kind === "execute") tool.kind = "edit";
    // A script can catch the failure, complete successfully and still report the proposed changes.
    if (item.status === "failed") tool.patchFailure = shorten(str(item.stderr)?.trim() || "the patch failed", 500);
    for (const edit of fileChanges(item.changes)) {
      addDiff(tool.diffs, edit, "file_change", this.#scope);
      this.#addLocation(tool, edit.path);
    }
    if (tool.locations.length > 0 && tool.kind === "edit") tool.title = `Edit ${tool.locations.map((p) => this.#path(p)).join(", ")}`;
    this.#showTool(tool);
  }

  #mcpToolCall(record: RawRecord, item: JsonObject): void {
    const id = str(item.id);
    const tool = this.#tools.get(this.#inner.get(id ?? "") ?? "") ?? this.#cellFor(undefined, undefined);
    if (!tool) return;
    tool.records.push(record.seq);
    const server = str(item.server);
    const name = str(item.tool);
    if (server && name) {
      tool.mcp = { server, tool: name };
      tool.title = `${server}.${name}`;
    }
    const result = obj(item.result);
    const text = arr(result?.content)
      .map((c) => str(obj(c)?.text) ?? "")
      .join("\n");
    if (text) tool.output = text;
    if (str(item.status) === "failed") tool.error = str(item.error) ?? "the MCP tool failed";
    this.#showTool(tool);
  }

  /** Calls of a turn still without a result: over now (background work and sub-agents go on). */
  #settleTools(turn: string, interrupted: boolean, at: string): void {
    for (const tool of this.#tools.values()) {
      if (tool.turn !== turn || tool.actor.kind === "subagent" || tool.background) continue;
      if (tool.status !== "running" && tool.status !== "pending") continue;
      tool.status = interrupted ? "cancelled" : "unknown";
      tool.ended_at ??= at;
      this.#showTool(tool);
    }
  }

  #showTool(tool: ToolState): void {
    if (tool.hidden) return;
    this.#core.put(this.#toolItem(tool));
  }

  #toolItem(tool: ToolState): Item {
    const status = tool.patchFailure && (tool.status === "completed" || tool.status === "unknown") ? "failed" : tool.status;
    const final = status !== "running" && status !== "pending";
    const failure = status === "failed" ? (tool.error ?? tool.patchFailure) : tool.error;
    const content: ToolContent[] = [];
    if (tool.todos) content.push({ type: "todo", entries: tool.todos });
    for (const command of tool.inner.values()) {
      if (command.command === undefined) continue;
      content.push({
        type: "command",
        command: command.command,
        ...(command.exit_code === undefined ? {} : { exit_code: command.exit_code }),
        ...(command.output === undefined ? {} : { output: bounded(trimEnd(command.output), command.output.length >= OUTPUT_CAP ? "agent" : undefined) }),
        ...(command.cwd === undefined ? {} : { cwd: scopedPath(command.cwd, this.#scope) }),
      } as ToolContent);
    }
    for (const diff of tool.diffs) content.push(...diff.blocks);
    const body = {
      type: "tool_call",
      call_id: tool.id,
      name: tool.name,
      kind: tool.kind,
      title: tool.title,
      status,
      input: tool.input,
      ...(tool.locations.length > 0 ? { locations: tool.locations.map((p) => ({ path: scopedPath(p, this.#scope) })) } : {}),
      ...(content.length > 0 ? { content } : {}),
      ...(tool.output === undefined ? {} : { output: bounded(tool.output, tool.outputCut ? "agent" : undefined) }),
      ...(failure === undefined ? {} : { error: failure }),
      ...(tool.interaction === undefined ? {} : { interaction: tool.interaction }),
      ...(tool.subagent ? { subagent: tool.subagent } : {}),
      ...(tool.mcp ? { mcp: tool.mcp } : {}),
      ...(tool.background ? { background: true } : {}),
      started_at: tool.started_at,
      ...(tool.ended_at === undefined || !final ? {} : { ended_at: tool.ended_at }),
      ...(tool.duration_ms === undefined ? {} : { duration_ms: tool.duration_ms }),
    } as ItemBody;
    return {
      id: tool.id,
      turn: tool.turn,
      pos: 0,
      rev: 1,
      ...(tool.parent ? { parent: tool.parent } : {}),
      actor: tool.actor,
      created_at: tool.started_at,
      ...(tool.ended_at === undefined || !final ? {} : { updated_at: tool.ended_at }),
      final,
      fallback: status === "failed" ? `${tool.title} (failed)` : tool.title,
      body,
      source: { decoder: this.#core.name, decoder_version: DECODER_VERSION, channel: tool.channel, records: [...tool.records] },
    };
  }

  #compacted(record: RawRecord, at: string, turnId: string | undefined): void {
    // The compaction item that follows says it; a command turn without a user message gets one.
    const turn = this.#turnFor(record, at, turnId);
    if (this.#turns.get(turn)?.users === 0 && this.#compactTrigger === "manual") this.#commandMessage(turn, "/compact", record, at);
  }

  // ------------------------------------------------------------------ review

  /** A review runs as a thread of its own; its first hook says it started. */
  #reviewStarted(record: RawRecord, payload: JsonObject, thread: string, at: string): void {
    if (this.#agents.has(thread)) return;
    this.#agents.set(thread, { name: "review" });
    if (this.#tracker.current) return;
    this.#command = undefined;
    const matched = this.#userMatch("/review");
    const turn = this.#startTurn(str(payload.turn_id) ?? `review-${record.seq}`, at, { initiator: { kind: "user" }, ...this.#inputFields(matched) });
    const rec = this.#turns.get(turn)!;
    rec.users++;
    this.#core.put(this.#commandItem("/review", turn, record, at, matched));
    const tool = this.#newTool(`review-${thread}`, "review", (payload.prompt as JsonValue | undefined) ?? null, turn, { kind: "agent" }, record, at, "task", "Review", undefined);
    tool.subagent = { id: thread, name: "review", status: "running" };
    this.#showTool(tool);
  }

  #enteredReview(record: RawRecord, item: JsonObject, turnId: string | undefined, at: string): void {
    const hint = str(item.user_facing_hint);
    if (this.#tracker.current || [...this.#tools.values()].some((t) => t.name === "review" && t.status === "running")) return;
    const matched = this.#userMatch("/review");
    const turn = this.#startTurn(turnId ?? `review-${record.seq}`, at, { initiator: { kind: "user" }, ...this.#inputFields(matched) });
    this.#turns.get(turn)!.users++;
    this.#core.put(this.#commandItem("/review", turn, record, at, matched));
    const tool = this.#newTool(
      `review-${str(item.id) ?? record.seq}`,
      "review",
      (item.target as JsonValue | undefined) ?? null,
      turn,
      { kind: "agent" },
      record,
      at,
      "task",
      hint ? `Review ${hint}` : "Review",
    );
    this.#showTool(tool);
  }

  #exitedReview(record: RawRecord, item: JsonObject, turnId: string | undefined, at: string): void {
    const output = obj(item.review_output) ?? {};
    const findings = arr(output.findings);
    const explanation = str(output.overall_explanation) ?? "";
    const correctness = str(output.overall_correctness);
    const lines = [explanation, ...findings.map((f) => `- ${str(obj(f)?.title) ?? str(obj(f)?.body) ?? JSON.stringify(f)}`)].filter((l) => l !== "");
    const turn = this.#turnFor(record, at, turnId);
    for (const tool of this.#tools.values()) {
      if (tool.name !== "review" || (tool.status !== "running" && tool.status !== "pending")) continue;
      tool.status = "completed";
      tool.ended_at = at;
      if (tool.subagent) tool.subagent = { ...tool.subagent, status: "completed" };
      this.#showTool(tool);
    }
    this.#core.put(
      this.#core.newItem(
        `review-${str(item.id) ?? record.seq}-result`,
        turn,
        { kind: "agent" },
        { type: "card", kind: "review", title: correctness ? `Review: ${correctness}` : "Review", text: lines.join("\n"), data: output } as ItemBody,
        lines[0] ?? "Review",
        record,
        at,
      ),
    );
  }

  // ------------------------------------------------------------------ sub-agents

  #subagentStart(payload: JsonObject): void {
    const agent = str(payload.agent_id);
    const path = str(payload.transcript_path);
    if (agent === undefined) return;
    const rec = this.#agents.get(agent) ?? {};
    this.#agents.set(agent, rec);
    const tool = rec.call ? this.#tools.get(rec.call) : undefined;
    if (tool?.subagent && str(payload.agent_type)) {
      tool.subagent = { ...tool.subagent, type: str(payload.agent_type) };
      this.#showTool(tool);
    }
    if (path !== undefined && threadOf(path) === agent) this.#core.out.follow.push({ path, role: "subagent", key: agent });
  }

  #subagentStop(payload: JsonObject, at: string): void {
    const agent = str(payload.agent_id);
    if (agent) this.#subagentDone(agent, "completed", at, { result: str(payload.last_assistant_message), type: str(payload.agent_type) });
  }

  #subagentDone(agent: string, status: "completed" | "cancelled", at: string, detail: Partial<SubagentInfo> = {}): void {
    const rec = this.#agents.get(agent);
    const tool = rec?.call ? this.#tools.get(rec.call) : undefined;
    if (!tool?.subagent || (tool.subagent.started_at && Date.parse(at) < Date.parse(tool.subagent.started_at))) return;
    if (status === "cancelled") {
      this.#core.cancelChild(
        agent,
        at,
        this.#tools.values(),
        (call) => this.#showTool(call),
        (card, resolution) => this.#resolve(card, resolution),
      );
    }
    tool.subagent = { ...tool.subagent, ...detail, status, ended_at: tool.subagent.ended_at ?? at };
    this.#core.work.end(agent, status, at);
    this.#showTool(tool);
  }

  /** `SubAgentActivity` in the main file: which call started which sub-agent thread, and when it ended. */
  #subagentActivity(item: JsonObject, at: string): void {
    const thread = str(item.agent_thread_id);
    if (thread === undefined) return;
    const rec = this.#agents.get(thread) ?? {};
    this.#agents.set(thread, rec);
    const call = str(item.id);
    if (str(item.kind) === "started" && call !== undefined && this.#tools.has(call)) {
      rec.call = call;
      const tool = this.#tools.get(call)!;
      const name = str(obj(tool.input)?.task_name) ?? str(item.agent_path)?.replace(/^\/root\//, "");
      if (name) rec.name = name;
      tool.subagent = { id: thread, ...(name ? { name } : {}), status: "running", started_at: at };
      tool.background = true;
      this.#core.work.start(thread, { kind: "subagent", label: name, tool_call: tool.id, started_at: at, parent: tool.actor.id });
      const turn = this.#turns.get(tool.turn);
      if (turn) turn.subagents = true;
      this.#showTool(tool);
    }
    if (item.kind === "completed" || item.kind === "interrupted") this.#subagentDone(thread, item.kind === "completed" ? "completed" : "cancelled", at);
  }

  /** A line of a sub-agent's own file: its part from `subagent_history_start_ordinal` on hangs under the call that started it. */
  #subagentLine(record: RawRecord, line: JsonObject, payload: JsonObject, at: string, ordinal: number | undefined): void {
    const agent = record.label?.slice(record.label.indexOf(":") + 1) ?? "";
    const rec = this.#agents.get(agent) ?? {};
    this.#agents.set(agent, rec);
    if (line.type === "session_meta") {
      if (rec.from === undefined && str(payload.id) === agent) rec.from = num(payload.subagent_history_start_ordinal) ?? 0;
      return;
    }
    if (rec.from === undefined || ordinal === undefined || ordinal < rec.from) return;
    const call = rec.call === undefined ? undefined : this.#tools.get(rec.call);
    if (!call) return;
    const actor: Actor = { kind: "subagent", id: agent, ...(rec.name ? { name: rec.name } : {}) };
    const type = str(line.type);
    if (type === "response_item") {
      if (payload.type === "custom_tool_call") this.#cellCall(record, payload, at, undefined, actor, call.id, call.turn);
      else if (payload.type === "custom_tool_call_output") this.#cellResult(record, str(payload.call_id), payload.output as JsonValue | undefined, at);
      else if (payload.type === "function_call") this.#functionCall(record, payload, at, undefined, actor, call.id, call.turn);
      else if (payload.type === "function_call_output") this.#functionResult(record, str(payload.call_id), payload.output as JsonValue | undefined, at);
      return;
    }
    if (type === "event_msg") {
      if (payload.type === "item_completed") {
        const item = obj(payload.item) ?? {};
        if (item.type === "SubAgentActivity" || item.type === "CommandExecution" || item.type === "FileChange" || item.type === "AgentMessage" || item.type === "Reasoning")
          this.#itemCompleted(record, item, undefined, at, actor, call.id, call.turn);
      } else if (payload.type === "task_started" && call.subagent?.ended_at && Date.parse(at) > Date.parse(call.subagent.ended_at)) {
        // An interaction may only be a relay. The child's own next turn proves a restart.
        const { type, name } = call.subagent;
        call.subagent = { id: agent, type, name, status: "running", started_at: at };
        this.#core.work.restart(agent, { kind: "subagent", label: name, tool_call: call.id, started_at: at, parent: call.actor.id });
        this.#showTool(call);
      } else if (payload.type === "task_complete") this.#subagentDone(agent, "completed", at, { result: str(payload.last_agent_message), duration_ms: num(payload.duration_ms) });
      else if (payload.type === "turn_aborted") this.#subagentDone(agent, "cancelled", at);
    }
  }

  // ------------------------------------------------------------------ interactions

  #questions(args: JsonValue): Question[] {
    return arr(obj(args)?.questions).flatMap((q, index) => {
      const o = obj(q);
      if (!o) return [];
      const options = arr(o.options).flatMap((x) => (obj(x) ? [obj(x)!] : []));
      return [
        {
          id: str(o.id) ?? `q${index + 1}`,
          ...(str(o.header) ? { header: str(o.header)! } : {}),
          text: str(o.question) ?? "",
          mode: "single",
          options: options.map((x) => ({ id: optionId(str(x.label) ?? ""), label: str(x.label) ?? "", ...(str(x.description) ? { description: str(x.description)! } : {}) })),
          allow_other: true,
        } as Question,
      ];
    });
  }

  #linkQuestion(tool: ToolState, id: string, questions: readonly Question[]): void {
    tool.kind = "question";
    tool.interaction = id;
    if (questions[0]) tool.title = shorten(`Ask: ${questions[0].text}`, 200);
  }

  #question(call: string, turn: string, tool: ToolState | undefined, questions: Question[], record: RawRecord, at: string): void {
    const id = `question-${call}`;
    if (this.#core.hasInteraction(id) || questions.length === 0) return;
    if (tool) this.#linkQuestion(tool, id, questions);
    this.#openInteraction(
      {
        id,
        occurrence: "",
        rev: 1,
        turn,
        kind: "question",
        title: questions[0]!.header ?? "Question",
        prompt: questions[0]!.text,
        ...(tool && { tool_call: tool.id }),
        options: [],
        questions,
        state: "pending",
        answerable: [],
        created_at: at,
        source: this.#core.source(record),
      },
      record.seq,
    );
  }

  /** The answers of `request_user_input`: `{"answers": {"<question id>": {"answers": ["<label>", "user_note: …"]}}}`. */
  #answered(id: string | undefined, text: string, at: string): void {
    const interaction = id === undefined ? undefined : this.#core.interaction(id);
    if (!interaction || !interactionOpen(interaction.state)) return;
    let given: JsonObject | undefined;
    try {
      given = obj(obj(JSON.parse(text) as JsonValue)?.answers);
    } catch {
      given = undefined;
    }
    const answers = (interaction.questions ?? []).flatMap((q) => {
      const labels = arr(obj(given?.[q.id])?.answers).flatMap((a) => (typeof a === "string" ? [a] : []));
      if (labels.length === 0) return [];
      const note = labels.find((l) => l.startsWith("user_note: "))?.slice("user_note: ".length);
      const options = labels.flatMap((l) => q.options?.find((o) => o.label === l)?.id ?? []);
      return [{ question: q.id, ...(options.length > 0 ? { options } : {}), ...(note !== undefined ? { text: note } : {}) }];
    });
    this.#resolve(interaction, { outcome: "answered", ...(answers.length > 0 ? { answers } : {}), by: { route: "terminal" }, at });
  }

  /** The agent says how an interaction ended (it ran: allowed; Esc: denied). */
  #settle(id: string, outcome: "allowed" | "denied", at: string): void {
    const interaction = this.#core.interaction(id);
    if (!interaction || !interactionOpen(interaction.state)) return;
    const kinds = outcome === "allowed" ? ["allow_once", "allow_session", "allow_always"] : ["deny", "cancel"];
    const option = interaction.options.find((o) => kinds.includes(o.kind))?.id;
    this.#resolve(interaction, { outcome, ...(option ? { option } : {}), by: { route: "terminal" }, at });
  }

  /** Settles an interaction as the agent or the terminal did it, unless a client's answer is being typed (its record settles it). */
  #resolve(interaction: Interaction, resolution: Resolution): void {
    this.#core.resolve(interaction, resolution, this.#ledger.answerExt(interaction.id), (changed) => {
      if (changed) this.#refreshState(interaction.source.channel);
      this.#afterResolved(interaction, resolution);
    });
  }

  /** What follows an answer: a plan's status, the turn a screen dialog had of its own, the session's activity. */
  #afterResolved(interaction: Interaction, resolution: Resolution): void {
    if (interaction.kind === "plan_approval" && this.#plan) {
      const item = this.#core.items.get(this.#plan.item);
      if (item) this.#core.put({ ...item, body: { ...(item.body as JsonObject), status: resolution.outcome === "allowed" ? "approved" : "rejected" } as ItemBody });
    }
    const current = this.#tracker.current;
    if (current?.id === interaction.turn && current.id.startsWith("screen-")) this.#endTurn(resolution.at, "completed", "screen");
    else this.#refreshState("screen");
  }

  #openInteraction(interaction: Interaction, seq: number): void {
    if (this.#core.openInteraction(interaction, seq)) this.#refreshState(interaction.source.channel);
  }

  #updateInteraction(next: Interaction): void {
    if (this.#core.updateInteraction(next) && !interactionOpen(next.state)) this.#refreshState(next.source.channel);
  }

  // ------------------------------------------------------------------ OSC 7501 and the screen

  #osc(record: RawRecord): void {
    const text = rawRecordText(record) ?? "";
    const fields = new Map(text.split(":").map((part) => [part.slice(0, part.indexOf("=")), part.slice(part.indexOf("=") + 1)] as const));
    const state = fields.get("state") ?? record.label ?? "";
    if (state === "blocked") {
      const kind = fields.get("kind");
      this.#core.setState({ activity: "waiting", waiting_on: kind === "question" ? "question" : "permission", ...(this.#tracker.current ? { turn: this.#tracker.current.id } : {}), evidence: "osc" });
      return;
    }
    if (state === "working") {
      if (this.#core.state.activity === "waiting" && this.#core.openInteractions().length === 0) this.#working("osc");
      else if (!this.#tracker.current && this.#core.state.activity !== "working") this.#core.working("osc", undefined);
      return;
    }
    if ((state === "idle" || state === "done") && !this.#tracker.current && this.#core.openInteractions().length === 0) this.#idle("osc");
  }

  #confirmStop(record: RawRecord): void {
    for (const task of this.#core.state.background?.tasks ?? []) {
      if (task.kind !== "shell" || this.#stopping.has(task.id)) continue;
      const requested = this.#exiting || this.#pendingStop?.exits.has(task.id);
      this.#stopping.set(task.id, requested ? record.term_seq : undefined);
    }
    if (this.#pendingStop && record.term_seq !== undefined) {
      // A signal can reach the rollout while /stop is still painted, immediately before
      // its acknowledgement. A generic failure still requires the acknowledgement frame.
      const { draft, exits } = this.#pendingStop;
      for (const [id, exit] of exits) {
        if (!exit) continue;
        if (exit.frame === record.term_seq || (exit.signal && exit.frame === draft && exit.frame + 1 === record.term_seq)) this.#core.work.confirmCancellation(id);
      }
    }
  }

  #screen(record: RawRecord, state: JsonObject): void {
    const dialog = obj(state.dialog);
    const input = obj(state.input);
    const at = record.observed_at ?? EPOCH;
    // An incomplete redraw is not evidence that the last approval was answered.
    this.#core.dialogShown = dialog !== undefined || input?.ready !== true;
    // What the status line shows (and the permissions chosen last), once the input box is back.
    const observed = obj(state.observed);
    if (input?.ready === true) {
      if (input.empty === true && observed?.activity === STOPPING_TERMINALS) this.#confirmStop(record);
      this.#pendingStop =
        input.text === "/stop" ? { draft: record.term_seq, exits: new Map(this.#core.state.background?.tasks?.filter((t) => t.kind === "shell").map((t) => [t.id, undefined])) } : undefined;
    }
    if (input?.ready === true && observed) {
      const title = str(observed.title);
      if (title && title !== this.#title) {
        this.#title = title;
        this.#core.emit({ type: "session_updated", patch: { title, title_source: "agent" } });
      }
      const model = str(observed.model);
      const effort = str(observed.effort);
      const mode = str(observed.mode);
      const collaboration = str(obj(observed.settings)?.collaboration);
      const change = { ...(model ? { model } : {}), ...(effort ? { effort } : {}), ...(mode ? { mode } : {}), ...(collaboration ? { collaboration } : {}) };
      this.#configure(change, "screen", str(observed.version));
    }
    const rule = str(dialog?.rule)?.replace(/@.*$/, "");
    if (dialog && rule !== undefined) {
      const kind = str(dialog.kind) ?? "dialog";
      const options = this.#dialogOptions(dialog, kind);
      // An approval a hook announced gets the options the dialog shows.
      if (kind === "permission") {
        const open = this.#core
          .openInteractions()
          .filter((i) => i.kind === "permission")
          .at(-1);
        if (open) {
          if (options.length > 0 && !jsonEqual(open.options, options)) this.#updateInteraction({ ...open, options });
          return;
        }
      }
      // A question the record announced.
      if (kind === "question" && this.#core.openInteractions().some((i) => i.kind === "question")) return;
      const known = this.#core.screenDialogs.get(rule);
      if (known) {
        known.selected = str(dialog.selected) ?? known.selected;
        const interaction = this.#core.interaction(known.interaction);
        if (interaction && options.length > 0 && !jsonEqual(interaction.options, options)) this.#updateInteraction({ ...interaction, options });
        return;
      }
      const turn = this.#tracker.current?.id ?? this.#startTurn(`screen-${record.seq}`, at, { initiator: { kind: "system" } });
      const id = `${rule}-${record.seq}`;
      const prompt = str(dialog.prompt) ?? str(dialog.title) ?? "A dialog waits for an answer";
      this.#core.screenDialogs.set(rule, { interaction: id, ...(str(dialog.selected) ? { selected: str(dialog.selected)! } : {}) });
      const plan = kind === "plan_approval" ? this.#plan?.text : undefined;
      this.#openInteraction(
        {
          id,
          occurrence: "",
          rev: 1,
          turn,
          kind: kind as Interaction["kind"],
          title: str(dialog.title) ?? prompt,
          prompt,
          ...(plan ? { subject: { plan } } : {}),
          options,
          state: "pending",
          answerable: [],
          created_at: at,
          source: this.#core.source(record),
        },
        record.seq,
      );
      return;
    }
    if (input?.ready === true) for (const known of this.#core.screenDialogsGone()) this.#screenDialogGone(known, at);
  }

  /** A dialog read from the screen left it: answered at the terminal, with the option last selected. */
  #screenDialogGone(known: ScreenDialogRef, at: string): void {
    const interaction = this.#core.interaction(known.interaction);
    if (!interaction || !interactionOpen(interaction.state)) return;
    // Enter on an option or Esc look the same on screen: what Codex does next tells.
    if (interaction.kind === "plan_approval") {
      this.#planGone = { interaction: interaction.id, ...(known.selected ? { selected: known.selected } : {}), until: millisFromTimestamp(at) + PLAN_ANSWER_MS };
      return;
    }
    const option = interaction.options.find((o) => o.id === known.selected);
    const outcome = interaction.kind === "permission" ? (option?.kind.startsWith("allow") ? "allowed" : option ? "denied" : "unknown") : "answered";
    this.#resolve(interaction, { outcome, ...(option ? { option: option.id } : {}), by: { route: "terminal" }, at });
  }

  /**
   * A plan menu answered at the terminal: Codex sent "Implement the plan."
   * (the approving option that was selected), started a new thread (clear
   * context and implement), or did nothing within the wait (Esc, or "stay in
   * plan mode").
   */
  #planSettled(how: "allow" | "clear" | undefined, at: string): void {
    const gone = this.#planGone;
    this.#planGone = undefined;
    const interaction = gone === undefined ? undefined : this.#core.interaction(gone.interaction);
    if (!gone || !interaction || !interactionOpen(interaction.state)) return;
    const selected = interaction.options.find((o) => o.id === gone.selected);
    const option =
      how === "clear"
        ? interaction.options.find((o) => o.kind.startsWith("allow") && /clear context/i.test(o.label))
        : how === "allow"
          ? selected?.kind.startsWith("allow")
            ? selected
            : interaction.options.find((o) => o.kind === "allow_once")
          : interaction.options.find((o) => o.kind === "deny" && o.id !== PLAN_FEEDBACK.id);
    this.#resolve(interaction, { outcome: how === undefined ? "denied" : "allowed", ...(option ? { option: option.id } : {}), by: { route: "terminal" }, at });
  }

  #dialogOptions(dialog: JsonObject, kind: string): InteractionOption[] {
    return arr(dialog.options).flatMap((o) => {
      const x = obj(o);
      if (!x) return [];
      const label = str(x.label) ?? "";
      const optionKind = (str(x.kind) ?? "other") as InteractionOption["kind"];
      const option = {
        id: str(x.id) ?? optionId(label),
        label,
        kind: optionKind,
        ...(x.persists === true ? { persists: true } : {}),
        // A plan approved goes on in the default mode.
        ...(kind === "plan_approval" && optionKind === "allow_once" ? { next_mode: "default" } : {}),
        ...(kind === "plan_approval" && optionKind === "deny" ? { description: "Stays in plan mode" } : {}),
        ...(kind === "permission" && optionKind === "deny" ? { description: "Also interrupts the turn" } : {}),
      } satisfies InteractionOption;
      // The menu takes no text: staying in plan mode with feedback is an option of its own, the same row, then the feedback as the next message.
      return kind === "plan_approval" && optionKind === "deny" ? [option, PLAN_FEEDBACK] : [option];
    });
  }
}
