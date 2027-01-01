/**
 * The terminal decoder of agy: record lines, hook payloads, OSC 7501
 * reports and parsed screens → turns, items, interactions and session
 * state.
 *
 * The record file is the backbone: one line per completed step, numbered
 * per conversation. A user message (`USER_INPUT`) starts a turn, or joins
 * the running one (Alt+M); the model's steps (`PLANNER_RESPONSE`: text, a
 * thinking summary, tool calls without ids) and the tools' results
 * (`GENERIC`, in order after the step that called them) are its items; a
 * system message (a background task that finished, another agent's
 * message) wakes the agent in a turn of the system. Hooks add what the
 * record lacks: the tool calls' ids (`PreToolUse` names the step of the
 * result), a turn's end (`Stop`; an interrupted turn has none, only OSC
 * `idle`), a conversation's change inside the process. agy has no
 * permission hook: a permission request is OSC `blocked` and its dialog on
 * screen, settled by what the tool does next. A rewind leaves the file as
 * it is: the next step is numbered again from the rewind point. A fork's
 * file holds only its own steps: the decoder reads the parent's file
 * through the bridge (`bases`) first.
 */
import {
  bounded,
  type DecodeOutput,
  type Decoder,
  DecoderCore,
  InputLedger,
  inputMatchText,
  joinPath,
  optionId,
  parseAgentVersion,
  recordObject,
  type ScreenDialogRef,
  scopedPath,
  stepRewound,
  TurnTracker,
  versionInRange,
} from "@agent-bridge/adapter";
import {
  type Actor,
  type AgentAction,
  base64Decode,
  type ConfigOption,
  EPOCH,
  type Interaction,
  type InteractionOption,
  type Item,
  type ItemBody,
  interactionOpen,
  type JsonObject,
  type JsonValue,
  jsonEqual,
  millisFromTimestamp,
  type Question,
  type RawRecord,
  type Resolution,
  rawRecordText,
  type SubagentInfo,
  type ToolContent,
  type ToolKind,
  type ToolStatus,
  type Turn,
  type TurnUsage,
  timestampFromMillis,
  utf8Decode,
} from "@agent-bridge/protocol";

import { nativeTask, schedule, taskResult } from "./background.js";
import { conversationOfPath } from "./history.js";
import {
  arr,
  backgroundTask,
  cancelledSubagent,
  commandResult,
  EFFORT_LEVELS,
  genericText,
  MODES,
  modelOfLabel,
  num,
  obj,
  PLAN_PREFIX,
  reviewAnswer,
  shorten,
  splitModel,
  stepEntries,
  str,
  subagentCreated,
  systemMessage,
  toolError,
  toolOf,
  userInput,
} from "./records.js";

/** Version of the terminal decoder, stamped into item sources. */
export const DECODER_VERSION = "1.1.10";

/** What `ask_question` records for a question skipped with Escape (`A1: User Skipped`). */
const SKIPPED_ANSWER = "User Skipped";

/** How long a step's tool calls wait for their `PreToolUse` hook (it names the call id). */
export const HOOK_WAIT_MS = 3_000;
/** How long a `PreToolUse` hook waits for the step that made the call (so the step's text and thinking come first). */
export const RECORD_WAIT_MS = 2_000;
/** How long OSC `idle` during a turn waits for the records of the interruption (a denied call) before the turn ends interrupted. */
export const IDLE_SETTLE_MS = 1_500;
/** How long a fork's own records wait for the history in its parent's file. */
export const BASE_WAIT_MS = 5_000;

/** The text bridge inputs and user messages are compared by: agy writes a mention `@[path]` and prefixes a message sent in plan mode with `/plan`. */
export function agyMatchText(text: string): string {
  return inputMatchText(text.replace(/@\[([^\]\n]+)\]/g, "@$1").replace(PLAN_PREFIX, ""));
}

const MODE_CHOICES = MODES.map((value) => ({ value, label: value === "default" ? "Default (ask before acting)" : value === "accept-edits" ? "Accept edits" : value === "auto" ? "Auto" : "Plan" }));
export const BYPASS_MODE_CHOICES = [...MODE_CHOICES, { value: "bypass", label: "Bypass permissions", full_access: true }];
const EFFORT_CHOICES = EFFORT_LEVELS.filter((e) => e !== "max").map((value) => ({ value }));

/** What a client can do besides typing (`session.actions@1`); each types a slash command. agy has no goals and no review command. */
const AGENT_ACTIONS: AgentAction[] = [
  { id: "compact", kind: "compact", label: "Compact the conversation", available: true },
  { id: "clear", kind: "clear", label: "Clear the conversation", description: "Start a new conversation with an empty context; the agent's own session id changes", available: true },
];

/** Options of a permission request before the screen shows its own. */
const PERMISSION_OPTIONS: InteractionOption[] = [
  { id: optionId("Yes"), label: "Yes", kind: "allow_once" },
  { id: optionId("No, cancel"), label: "No, cancel", kind: "deny", description: "Also interrupts the turn" },
];

/**
 * Options of the plan review (the panel `/artifact` opens): `y` approves,
 * `n` rejects; the panel takes no text, so telling agy what to change is an
 * option of ABP's own: `n`, then the feedback as the next message.
 */
const PLAN_OPTIONS: InteractionOption[] = [
  { id: "approve", label: "Approve", kind: "allow_once" },
  { id: "reject", label: "Reject", kind: "deny", description: "agy is told the plan was rejected and stays in plan mode" },
  {
    id: optionId("Tell agy what to change"),
    label: "Tell agy what to change",
    kind: "deny",
    requires_text: true,
    description: "Rejects the plan, then sends the feedback as the next message; agy revises the plan",
  },
];

interface TurnRec {
  /** The conversation and the first step of the turn: a rewind to a step removes the turns from it on. */
  conversation?: string;
  firstStep?: number;
  /** User messages in it (a second one joined it while it ran). */
  users: number;
  usage: { input: number; output: number; cached: number; steps: number };
}

interface ToolState {
  /** The call id: the hook's, else derived from the step of its result. */
  id: string;
  name: string;
  kind: ToolKind;
  title: string;
  input: JsonValue;
  turn: string;
  actor: Actor;
  parent?: string;
  status: ToolStatus;
  /** The conversation and the step of the result. */
  conversation: string;
  resultStep: number;
  content: ToolContent[];
  locations: string[];
  output?: string;
  /** agy cut the output short (it says where the whole output is). */
  outputCut?: boolean;
  error?: string;
  interaction?: string;
  subagent?: SubagentInfo;
  mcp?: { server: string; tool: string };
  background?: string;
  started_at: string;
  ended_at?: string | undefined;
  records: number[];
  channel: string;
  /** Emitted on the timeline (a call waits for its hook first). */
  shown: boolean;
}

/** A sub-agent: its conversation, the call that started it. */
interface Subagent {
  readonly id: string;
  readonly call: string;
  readonly name?: string;
}

export function agyDecoder(name: string, version?: string): Decoder {
  return new AgyDecoder(name, version);
}

class AgyDecoder implements Decoder {
  readonly version = DECODER_VERSION;
  readonly #core: DecoderCore;

  // turns
  readonly #tracker = new TurnTracker("t");
  readonly #turns = new Map<string, TurnRec>();
  readonly #ledger = new InputLedger(agyMatchText);
  /** The highest step seen per conversation (a step at or below it is a rewind). */
  readonly #steps = new Map<string, number>();

  // tools
  readonly #tools = new Map<string, ToolState>();
  /** Tool by `<conversation>:<result step>`. */
  readonly #byStep = new Map<string, string>();
  /** `PreToolUse` hooks that came before the step that made the call, by `<conversation>:<result step>`, until when they wait. */
  readonly #hooks = new Map<string, { payload: JsonObject; record: RawRecord; until: number; turn?: string }>();
  /** Tool calls of a step waiting for their hook (the call id), until when. */
  readonly #waiting = new Map<string, number>();
  /** Background tasks, by agy's task id → the call. */
  readonly #tasks = new Map<string, string>();

  // interactions
  /** The file agy wrote last for the user to see, which a review is about. */
  #artifact: { text: string; turn: string; file?: string } | undefined;
  /** The plan the agent wrote last (an artifact with a review asked for), by its item id. */
  #plan: string | undefined;
  /** OSC `blocked` came: what it is about. */
  #blocked: { kind?: string } | undefined;
  /** OSC `idle` during a turn: the turn ends interrupted at this time unless the agent goes on. */
  #idleAt: number | undefined;
  /** A client's interrupt was typed: what it ends is cancelled, not denied. */
  #clientInterrupt = false;

  // sub-agents
  readonly #subagents = new Map<string, Subagent>();

  // session
  #actionsSent = false;
  #native: string | undefined;
  #scope: { cwd?: string; home?: string } = {};
  #config: { model?: string; effort?: string; mode?: string } = {};
  #configSource: Partial<Record<"model" | "effort" | "mode", "reported" | "screen" | "launch">> = {};
  #bypassLaunch = false;
  #bypassAllowed = false;
  #nowMs = 0;

  // a fork's history
  /** Until when to wait for a fork's history (from `#forkedFrom`), while its file is read. */
  #baseUntil: number | undefined;
  #baseLines: RawRecord[] = [];
  /** This session's records that came meanwhile: decoded after the history. */
  #held: RawRecord[] = [];
  /** Decoding the history: its user messages are not matched to inputs. */
  #replaying = false;
  /** The turn of the last `/compact`: its summary comes after the turn ended. */
  #compactTurn: string | undefined;
  /** The conversation this session's own conversation was forked from (its history). */
  #forkedFrom: string | undefined;

  /** Whether agy is 1.6.7 or newer. Unset while its version is unknown. */
  #atLeast167: boolean | undefined;

  constructor(name: string, version?: string) {
    this.#core = new DecoderCore(name, DECODER_VERSION);
    this.#learnVersion(version);
  }

  /** The version the session started with, or else the first one its banner shows (a session started by hand). */
  #learnVersion(version: string | undefined): void {
    if (this.#atLeast167 !== undefined || version === undefined) return;
    const parsed = parseAgentVersion(version);
    if (parsed) this.#atLeast167 = versionInRange({ min: "1.6.7" }, parsed);
  }

  // ------------------------------------------------------------------ entry points

  decode(record: RawRecord): DecodeOutput {
    this.#core.begin();
    if (!this.#actionsSent) {
      this.#actionsSent = true;
      this.#core.emit({ type: "session_updated", patch: { actions: AGENT_ACTIONS } });
    }
    this.#nowMs = Math.max(this.#nowMs, record.observed_at === undefined ? 0 : millisFromTimestamp(record.observed_at));
    if (record.channel === "transcript" && record.label === "base_read") this.#baseRead();
    else if (record.channel === "transcript" && record.label?.startsWith("base:")) this.#baseLines.push(record);
    else if (this.#baseUntil !== undefined) this.#held.push(record);
    else this.#decodeRecord(record);
    return this.#result();
  }

  tick(now_ms: number): DecodeOutput {
    this.#core.begin();
    this.#nowMs = Math.max(this.#nowMs, now_ms);
    if (this.#baseUntil !== undefined && this.#baseUntil <= now_ms) this.#baseRead();
    this.#timers(now_ms);
    return this.#result();
  }

  #result(): DecodeOutput {
    const hookTimes = [...this.#hooks.values()].map((h) => h.until);
    return this.#core.finish(this.#nowMs, [this.#idleAt, this.#baseUntil, ...this.#waiting.values(), ...hookTimes]);
  }

  /** Deadlines due at `now`: tool calls that waited for their hook (or hooks for their step), an interruption. */
  #timers(now: number): void {
    for (const [id, until] of [...this.#waiting]) if (until <= now) this.#show(this.#tools.get(id), timestampFromMillis(until));
    for (const [key, hook] of [...this.#hooks]) if (hook.until <= now) this.#hookAlone(key, hook);
    if (this.#idleAt !== undefined && this.#idleAt <= now) this.#interrupted(timestampFromMillis(this.#idleAt));
  }

  /**
   * OSC 7501 `idle` during a turn: it was interrupted (Esc, Ctrl-C, No on a
   * dialog). The turn ends after a moment for the records of the
   * interruption (a denied call), or at once when the agent goes on.
   */
  #interrupted(at: string): void {
    this.#idleAt = undefined;
    const current = this.#tracker.current;
    if (!current) return;
    // No on a permission dialog says no and interrupts the turn (Esc on it looks the same).
    if (!this.#clientInterrupt) for (const i of this.#core.openInteractions()) if (i.kind === "permission" && i.turn === current.id) this.#settle(i.id, "denied", at);
    this.#endTurn(at, "interrupted", "osc", { stop_reason: "cancelled" });
  }

  /** An interruption waiting for its records ends now: the agent goes on with something new. */
  #interruptedNow(at: string): void {
    if (this.#idleAt !== undefined) this.#interrupted(at);
  }

  /** Routes one raw record to its handler. */
  #decodeRecord(record: RawRecord): void {
    this.#ledger.note(record);
    switch (record.channel) {
      case "input":
        if (record.label === "interrupt") this.#clientInterrupt = true;
        this.#launchConfig(record);
        this.#clientRewind(record);
        this.#clientFork(record);
        this.#clientAnswer(record);
        break;
      case "hook":
        this.#hook(record, recordObject(record));
        break;
      case "transcript":
        if (record.label === undefined || record.label.startsWith("subagent:")) this.#step(record, recordObject(record));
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

  // ------------------------------------------------------------------ activity

  #working(evidence: string): void {
    const turn = this.#tracker.current?.id;
    const waiting = this.#core.openInteractions().at(-1);
    if (waiting) return this.#core.waiting(waiting.kind, evidence, turn);
    this.#core.working(evidence, turn);
  }

  #refreshState(evidence: string): void {
    if (this.#tracker.current) this.#working(evidence);
    else if (this.#core.openInteractions().length > 0) this.#core.waiting(this.#core.openInteractions().at(-1)!.kind, evidence, undefined);
    else if (this.#core.state.activity !== "unknown") this.#core.idle(evidence);
  }

  #learnScope(cwd: string | undefined, path: string | undefined): void {
    if (cwd !== undefined && this.#scope.cwd === undefined) this.#scope = { ...this.#scope, cwd };
    if (path !== undefined && this.#scope.home === undefined) {
      const match = /[\\/]\.gemini[\\/]/.exec(path);
      if (match && match.index > 0) this.#scope = { ...this.#scope, home: path.slice(0, match.index) };
    }
  }

  #path(path: string): string {
    return scopedPath(path, this.#scope).path;
  }

  // ------------------------------------------------------------------ turns

  #startTurn(at: string, fields: { wake?: Turn["wake"]; initiator?: Actor; input?: string; ext?: Turn["ext"]; conversation?: string; step?: number } = {}): string {
    const previous = this.#tracker.current;
    if (previous) this.#endTurn(at, "unknown", "transcript");
    this.#idleAt = undefined;
    for (const event of this.#tracker.start(at, {
      ...(fields.wake && { wake: fields.wake }),
      ...(fields.initiator ? { initiator: fields.initiator } : {}),
      ...(fields.input ? { input: fields.input } : {}),
      ...(fields.ext ? { ext: fields.ext } : {}),
    })) {
      if (event.type === "turn_started" || event.type === "turn_updated") this.#remember(event.turn as Turn);
      this.#core.emit(event);
    }
    const id = this.#tracker.current!.id;
    const rec = this.#turns.get(id)!;
    if (fields.conversation !== undefined) rec.conversation = fields.conversation;
    if (fields.step !== undefined) rec.firstStep = fields.step;
    this.#working("transcript");
    return id;
  }

  #remember(turn: Turn): void {
    if (!this.#turns.has(turn.id)) this.#turns.set(turn.id, { users: 0, usage: { input: 0, output: 0, cached: 0, steps: 0 } });
  }

  #runningChild(id: string | undefined): boolean {
    return id !== undefined && this.#core.work.child(id)?.status === "running";
  }

  #endTurn(at: string, status: Turn["status"], evidence: string, fields: Partial<Turn> = {}): void {
    const current = this.#tracker.current;
    if (!current) return;
    this.#idleAt = undefined;
    // Children share the launching turn but their tool calls and requests can outlive its normal completion.
    const continues = (id: string | undefined) => status === "completed" && this.#runningChild(id);
    for (const tool of this.#tools.values()) {
      if (tool.turn !== current.id || continues(tool.actor.id)) continue;
      if (!tool.shown) this.#show(tool, at);
      if (tool.status === "running" && tool.background === undefined) {
        tool.status = status === "interrupted" ? "cancelled" : "unknown";
        tool.ended_at = at;
        this.#putTool(tool);
      }
    }
    // What the turn waited on ends with it; the plan review and startup screens wait on their own.
    for (const interaction of this.#core.openInteractions()) {
      if (interaction.turn !== current.id || this.#core.answering(interaction.id) || continues(interaction.subagent?.id)) continue;
      if (interaction.kind === "plan_approval" || interaction.kind === "dialog") continue;
      this.#core.forgetScreenDialogs(interaction.id);
      this.#updateInteraction({
        ...interaction,
        state: "cancelled",
        resolution: {
          outcome: "cancelled",
          cancel_reason: status === "interrupted" || this.#clientInterrupt ? "interrupted" : "turn_ended",
          by: { route: this.#clientInterrupt ? "client" : "agent" },
          default: true,
          at,
        },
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

  #usageOf(id: string): { usage?: TurnUsage } {
    const u = this.#turns.get(id)?.usage;
    if (!u || u.steps === 0) return {};
    return { usage: { input_tokens: u.input, output_tokens: u.output, cache_read_tokens: u.cached, completeness: "complete" } };
  }

  /** The running turn, or a turn of the system started now for what arrives without one. */
  #turnFor(at: string, conversation?: string, step?: number): string {
    return this.#tracker.current?.id ?? this.#startTurn(at, { initiator: { kind: "system" }, ...(conversation ? { conversation } : {}), ...(step !== undefined ? { step } : {}) });
  }

  /** The turns from `removed[0]` on are no longer on the timeline. */
  #rewindTo(removed: string[]): void {
    if (removed.length === 0) return;
    const gone = new Set(removed);
    this.#core.out.rewind = { to: removed[0]! };
    this.#core.dropTurns(gone);
    for (const [id, tool] of this.#tools) {
      if (!gone.has(tool.turn)) continue;
      this.#tools.delete(id);
      this.#byStep.delete(`${tool.conversation}:${tool.resultStep}`);
      this.#waiting.delete(id);
    }
    for (const id of removed) this.#turns.delete(id);
    const current = this.#tracker.current;
    if (current && gone.has(current.id)) this.#tracker.end(EPOCH, "unknown");
    this.#idleAt = undefined;
    this.#core.deferRest();
  }

  /**
   * A step numbered at or below the highest one seen went back: the turns
   * from that step on are gone. A fork's steps number on from its parent's,
   * so in a fork the parent's steps (its history) count too.
   */
  #stepRewind(conversation: string, step: number): void {
    const parent = this.#forkedFrom;
    const max = this.#steps.get(conversation) ?? (parent === undefined ? undefined : this.#steps.get(parent));
    if (!stepRewound(max, step)) return;
    const removed = [...this.#turns.entries()]
      .filter(([, t]) => (t.conversation === conversation || (parent !== undefined && t.conversation === parent)) && t.firstStep !== undefined && t.firstStep >= step)
      .map(([id]) => id);
    this.#rewindTo(removed);
    this.#steps.set(conversation, step - 1);
  }

  // ------------------------------------------------------------------ inputs from the bridge

  /** A client's rewind the bridge carried out: the turns from `to` on go now; the next step of the conversation is numbered from there. */
  #clientRewind(record: RawRecord): void {
    if (record.label !== "rewind") return;
    const data = recordObject(record);
    if (data.action !== "done" || typeof data.to !== "string") return;
    const order = [...this.#turns.keys()];
    const at = order.indexOf(data.to);
    if (at < 0) return;
    const first = this.#turns.get(data.to);
    this.#rewindTo(order.slice(at));
    if (first?.firstStep !== undefined) for (const conversation of [this.#native, first.conversation]) if (conversation !== undefined) this.#steps.set(conversation, first.firstStep - 1);
  }

  /** The bridge forked inside agy (`/fork` in a process resumed on the parent): the history is the parent's records. */
  #clientFork(record: RawRecord): void {
    if (record.label !== "fork") return;
    const data = recordObject(record);
    const from = str(data.from);
    if (data.action !== "done" || from === undefined || this.#replaying) return;
    this.#baseUntil = this.#nowMs + BASE_WAIT_MS;
    this.#forkedFrom = from;
    this.#core.out.bases.push(from);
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

  // ------------------------------------------------------------------ a fork's history

  /** The parent's records were read (or the wait ran out): the history first, then this session's own records. */
  #baseRead(): void {
    if (this.#baseUntil === undefined) return;
    this.#baseUntil = undefined;
    // The parent's file as it is: a step numbered again went back, so only the steps of its current branch count.
    const lines: { step: number; record: RawRecord }[] = [];
    for (const record of this.#baseLines) {
      const step = num(recordObject(record).step_index);
      if (step === undefined) continue;
      while (lines.length > 0 && lines.at(-1)!.step >= step) lines.pop();
      lines.push({ step, record });
    }
    this.#baseLines = [];
    this.#replaying = true;
    for (const { record } of lines) this.#step({ ...record, label: undefined }, recordObject(record), true);
    // The history's last turn does not go on here: it ended with the model's answer (a step without tool calls), or it is not known how.
    const current = this.#tracker.current;
    const last = lines.at(-1) === undefined ? undefined : recordObject(lines.at(-1)!.record);
    const answered = last?.type === "PLANNER_RESPONSE" && arr(last.tool_calls).length === 0;
    if (current) this.#endTurn(last === undefined ? current.started_at : (lines.at(-1)!.record.observed_at ?? current.started_at), answered ? "completed" : "unknown", "transcript");
    this.#replaying = false;
    const held = this.#held;
    this.#held = [];
    for (const record of held) this.#decodeRecord(record);
  }

  // ------------------------------------------------------------------ hooks

  #hook(record: RawRecord, payload: JsonObject): void {
    const event = record.label ?? str(payload.hookEventName) ?? "";
    const at = record.observed_at ?? EPOCH;
    const conversation = str(payload.conversationId);
    const path = str(payload.transcriptPath);
    const sub = conversation === undefined ? undefined : this.#subagents.get(conversation);
    // A sub-agent's hooks (it has no user input of its own).
    if (sub || payload.lastUserInput === "") return this.#subagentHook(record, payload, event, at, conversation);
    this.#learnScope(str(payload.cwd), path);
    if (conversation !== undefined && conversation !== this.#native) {
      // The first conversation, or another one inside the process at the start of a turn (`/clear`, `/fork`, `/resume`).
      const turnStart = event === "SessionStart" || (event === "PreInvocation" && num(payload.invocationNum) === 0);
      if (this.#native === undefined) this.#native = conversation;
      else if (turnStart) this.#switchTo(conversation, event === "SessionStart" ? "clear" : "native_changed", record, at);
      else return;
    }
    switch (event) {
      case "SessionStart":
      case "PreInvocation":
        this.#interruptedNow(at);
        if (!this.#tracker.current) this.#core.setState({ activity: "working", evidence: "hook" });
        return;
      case "PreToolUse":
        return this.#preToolUse(record, payload, at);
      case "PostToolUse":
        return this.#postToolUse(record, payload, at);
      case "Stop":
        return this.#stop(payload, at);
      default:
        return;
    }
  }

  /** Another conversation in the same process: a divider on the timeline, and the native id moves (the bridge rebinds it). */
  #switchTo(conversation: string, kind: "clear" | "native_changed", record: RawRecord, at: string): void {
    const current = this.#tracker.current;
    if (current) this.#endTurn(at, "unknown", "hook");
    // The bridge rebinds the native id (the hook's identity says it switched).
    this.#native = conversation;
    const turn = this.#startTurn(at, { initiator: { kind: "system" }, conversation });
    this.#core.put(
      this.#core.newItem(
        `boundary-${record.seq}`,
        turn,
        { kind: "system" },
        { type: "boundary", kind, native_id: conversation } as ItemBody,
        kind === "clear" ? "Context cleared" : "Another conversation",
        record,
        at,
      ),
    );
    // The divider's own turn ends at once; the user message that follows starts the next.
    this.#endTurn(at, "completed", "hook");
  }

  #preToolUse(record: RawRecord, payload: JsonObject, at: string): void {
    const call = obj(payload.toolCall);
    const step = num(payload.stepIdx);
    const conversation = str(payload.conversationId) ?? this.#native ?? "";
    if (!call || step === undefined) return;
    const key = `${conversation}:${step}`;
    const known = this.#byStep.get(key);
    const tool = known === undefined ? undefined : this.#tools.get(known);
    if (tool) {
      this.#takeHook(tool, call, record);
      if (!tool.shown) this.#show(tool, at);
      return;
    }
    // The step that made the call comes next (the bridge reads the file once the hook arrived): wait for it a moment.
    const sub = this.#subagents.get(conversation);
    const turn = sub ? this.#tools.get(sub.call)?.turn : this.#tracker.current?.id;
    this.#hooks.set(key, { payload, record, until: this.#nowMs + RECORD_WAIT_MS, ...(turn ? { turn } : {}) });
  }

  /** A hook whose step never came: the call from the hook alone. */
  #hookAlone(key: string, hook: { payload: JsonObject; record: RawRecord; until: number; turn?: string }): void {
    this.#hooks.delete(key);
    const call = obj(hook.payload.toolCall);
    const step = num(hook.payload.stepIdx);
    if (!call || step === undefined) return;
    const at = timestampFromMillis(hook.until);
    const conversation = key.slice(0, key.lastIndexOf(":"));
    const sub = this.#subagents.get(conversation);
    const turn = this.#turns.has(hook.turn ?? "") ? hook.turn! : this.#turnFor(at);
    const actor: Actor = sub ? { kind: "subagent", id: sub.id, ...(sub.name ? { name: sub.name } : {}) } : { kind: "agent" };
    const tool = this.#newTool(str(call.id) ?? `call-${key}`, str(call.name) ?? "tool", call.args ?? null, turn, actor, conversation, step, hook.record, at, sub?.call);
    this.#show(tool, at);
  }

  #takeHook(tool: ToolState, call: JsonObject, record: RawRecord): void {
    const id = str(call.id);
    if (id !== undefined && !tool.shown && id !== tool.id) {
      this.#tools.delete(tool.id);
      this.#waiting.delete(tool.id);
      tool.id = id;
      this.#tools.set(id, tool);
      this.#byStep.set(`${tool.conversation}:${tool.resultStep}`, id);
    }
    if (!tool.records.includes(record.seq)) tool.records.push(record.seq);
  }

  #postToolUse(record: RawRecord, payload: JsonObject, at: string): void {
    const step = num(payload.stepIdx);
    const conversation = str(payload.conversationId) ?? this.#native ?? "";
    if (step === undefined) return;
    const id = this.#byStep.get(`${conversation}:${step}`) ?? str(obj(payload.toolCall)?.id);
    const tool = id === undefined ? undefined : this.#tools.get(id);
    if (!tool) return;
    if (!tool.records.includes(record.seq)) tool.records.push(record.seq);
    const error = str(payload.error);
    // A call that ran was allowed.
    if (tool.interaction) this.#settle(tool.interaction, error ? "denied" : "allowed", at);
    if (tool.background && !tool.subagent) {
      this.#finishTask(tool, str(payload.result) ?? "", at, error);
      return;
    }
    if (tool.status === "running" && error) {
      tool.status = "failed";
      tool.error = error;
      this.#putTool(tool);
    }
  }

  #finishTask(tool: ToolState, text: string, at: string, error?: string): void {
    const id = tool.background;
    if (!id || !this.#core.work.task(id)) return;
    const { result, cancelled, detail } = taskResult(text);
    if (!result && !cancelled && !error && (tool.name !== "schedule" || str(obj(tool.input)?.CronExpression))) return;
    if (result) {
      this.#commandContent(tool, str(obj(tool.input)?.CommandLine) ?? "", result);
      if (result.output !== undefined) tool.output = result.output;
    }
    // On a stop or exit, 1.6.7 can confirm a background command cancellation via PostToolUse.
    // The result alone can also describe a process killed by a signal.
    const commandCancelled = this.#atLeast167 && error === "context canceled" && text.startsWith("Command was terminated by signal or canceled.");
    if (error && !commandCancelled) tool.error = error;
    const status = cancelled || commandCancelled ? "cancelled" : error || (result?.exit_code ?? 0) !== 0 ? "failed" : "completed";
    tool.status = status;
    tool.ended_at = at;
    this.#core.work.end(id, status, at, detail);
    this.#putTool(tool);
  }

  #stop(payload: JsonObject, at: string): void {
    const current = this.#tracker.current;
    if (!current) {
      this.#refreshState("hook");
      return;
    }
    const error = str(payload.error);
    const reason = str(payload.terminationReason);
    this.#endTurn(at, error ? "failed" : "completed", "hook", {
      ...(reason ? { stop_reason: reason === "NO_TOOL_CALL" ? "end_turn" : reason.toLowerCase() } : {}),
      ...(error ? { error: { name: "agent_error", message: error } } : {}),
    });
  }

  #subagentHook(record: RawRecord, payload: JsonObject, event: string, at: string, conversation: string | undefined): void {
    if (conversation === undefined) return;
    const sub = this.#subagents.get(conversation);
    if (event === "Stop" && payload.fullyIdle === true && sub) this.#subagentDone(sub, at, str(payload.error) ? "failed" : "completed");
    if (event === "PreToolUse") return this.#preToolUse(record, payload, at);
    if (event === "PostToolUse") return this.#postToolUse(record, payload, at);
  }

  // ------------------------------------------------------------------ record lines

  #step(record: RawRecord, step: JsonObject, history = false): void {
    const type = str(step.type);
    const index = num(step.step_index);
    if (type === undefined || index === undefined) return;
    const path = record.file?.path;
    const label = record.label;
    const subagent = label?.startsWith("subagent:") ? label.slice("subagent:".length) : undefined;
    const conversation = subagent ?? (path === undefined ? undefined : conversationOfPath(path)) ?? this.#native ?? "";
    const at = record.observed_at ?? str(step.created_at) ?? EPOCH;
    if (subagent !== undefined) return this.#subagentStep(record, step, type, index, conversation, at);
    if (this.#native === undefined && !history) this.#native = conversation;
    // Another conversation's file the bridge follows too (a process the session started): kept apart.
    if (!history && conversation !== this.#native) return;
    this.#learnScope(undefined, path);
    this.#stepRewind(conversation, index);
    this.#steps.set(conversation, Math.max(this.#steps.get(conversation) ?? -1, index));
    if (type !== "GENERIC") this.#interruptedNow(at);
    switch (type) {
      case "USER_INPUT":
        return this.#userInput(record, step, conversation, index, at);
      case "PLANNER_RESPONSE":
        return this.#plannerResponse(record, step, conversation, index, at, { kind: "agent" });
      case "GENERIC":
        return this.#generic(record, step, conversation, index, at);
      case "SYSTEM_MESSAGE":
        return this.#systemMessage(record, step, conversation, index, at);
      case "CHECKPOINT": {
        // `/compact` ends its turn before the summary is written: the summary goes into that turn.
        const turn = this.#tracker.current?.id ?? (this.#compactTurn !== undefined && this.#turns.has(this.#compactTurn) ? this.#compactTurn : this.#turnFor(at, conversation, index));
        const manual = turn === this.#compactTurn;
        this.#compactTurn = undefined;
        this.#core.put(
          this.#core.newItem(`step-${conversation}-${index}`, turn, { kind: "system" }, { type: "compaction", trigger: manual ? "manual" : "auto" } as ItemBody, "Conversation compacted", record, at),
        );
        return;
      }
      default:
        this.#core.out.diagnostics.push({ code: "decode_failed", severity: "info", message: `agy step type ${type} is not decoded`, data: { raw_seq: record.seq } });
    }
  }

  #userInput(record: RawRecord, step: JsonObject, conversation: string, index: number, at: string): void {
    const input = userInput(step);
    for (const change of input.settings) if (change.key === "Model Selection") this.#configure(this.#labelFields(modelOfLabel(change.to)));
    const review = reviewAnswer(input.text);
    if (review) this.#planReviewed(review.approved, at);
    // A client's input, or feedback a client's answer sent after rejecting a plan.
    const batch = this.#replaying || review ? [input.text] : this.#ledger.batch(input.text);
    const delivered = this.#replaying || review ? {} : this.#ledger.clientMessage(batch[0]!);
    const matched = delivered.input;
    let current = this.#tracker.current;
    let rec = current ? this.#turns.get(current.id) : undefined;
    // A message while a turn runs joins it (Alt+M); a turn the hook started takes its first message. The history a fork
    // reads has no hooks to end its turns: there every message starts one.
    if (this.#replaying && current && rec && rec.users > 0) {
      this.#endTurn(at, "completed", "transcript");
      current = undefined;
      rec = undefined;
    }
    const steer = !this.#replaying && current !== undefined && rec !== undefined && rec.users > 0;
    let turn: string;
    if (current && rec) {
      turn = current.id;
      if (rec.users === 0 && matched) {
        for (const event of this.#tracker.update({ input: matched.input_id, ...(matched.ext ? { ext: matched.ext } : {}) })) {
          if (event.type === "turn_updated") this.#remember(event.turn as Turn);
          this.#core.emit(event);
        }
      }
      rec.conversation ??= conversation;
      rec.firstStep ??= index;
    } else
      turn = this.#startTurn(at, {
        ...(matched ? { input: matched.input_id, ...(matched.ext ? { ext: matched.ext } : {}) } : {}),
        ...(review ? { initiator: { kind: "system" } } : {}),
        conversation,
        step: index,
      });
    const turnRec = this.#turns.get(turn)!;
    turnRec.users++;
    if (input.text === "/compact") this.#compactTurn = turn;
    const attachments = input.images.map((image, i) => ({
      kind: "image" as const,
      ...(image.mime ? { mime: image.mime } : {}),
      name: image.path.split(/[\\/]/).at(-1) ?? "image",
      ref: `raw:${record.seq}:${i}`,
    }));
    for (const [n, text] of batch.entries()) {
      const delivery = n === 0 ? delivered : this.#ledger.clientMessage(text);
      const part = delivery.input;
      const body = {
        type: "user_message",
        text: text,
        ...(n === 0 && attachments.length > 0 ? { attachments } : {}),
        ...(part ? { input_id: part.input_id } : {}),
        delivery: steer ? "steer" : "prompt",
        origin: review ? "system" : (part && !part.terminal) || delivery.answer ? "client" : "terminal",
      } as ItemBody;
      const item = this.#core.newItem(
        `step-${conversation}-${index}${n ? `-part-${n}` : ""}`,
        turn,
        review ? { kind: "system" } : { kind: "user" },
        body,
        text,
        record,
        at,
        part?.ext ? { ext: part.ext } : {},
      );
      this.#core.put(item);
    }
    this.#working("transcript");
  }

  #plannerResponse(record: RawRecord, step: JsonObject, conversation: string, index: number, at: string, actor: Actor, parent?: string, turn = this.#turnFor(at, conversation, index)): void {
    const model = str(step.model);
    if (model && actor.kind === "agent" && parent === undefined) this.#configure(this.#modelFields(model), "reported");
    const usage = this.#turns.get(turn)?.usage;
    if (usage && parent === undefined) {
      usage.input += num(step.input_tokens) ?? 0;
      usage.output += num(step.output_tokens) ?? 0;
      usage.cached += num(step.cache_read_tokens) ?? 0;
      usage.steps++;
    }
    const thinking = str(step.thinking);
    if (thinking)
      this.#core.put(
        this.#core.newItem(
          `step-${conversation}-${index}-thinking`,
          turn,
          actor,
          { type: "reasoning", text: thinking, summary: true } as ItemBody,
          shorten(thinking, 200),
          record,
          at,
          parent ? { parent } : {},
        ),
      );
    const content = str(step.content);
    if (content) this.#core.put(this.#core.newItem(`step-${conversation}-${index}`, turn, actor, { type: "agent_message", text: content } as ItemBody, content, record, at, parent ? { parent } : {}));
    arr(step.tool_calls).forEach((c, k) => {
      const call = obj(c);
      if (!call) return;
      const resultStep = index + 1 + k;
      const key = `${conversation}:${resultStep}`;
      if (this.#byStep.has(key)) return;
      const hook = this.#hooks.get(key);
      this.#hooks.delete(key);
      const hookCall = obj(hook?.payload.toolCall);
      const tool = this.#newTool(
        str(hookCall?.id) ?? `call-${conversation}-${resultStep}`,
        str(call.name) ?? str(hookCall?.name) ?? "tool",
        call.args ?? hookCall?.args ?? null,
        turn,
        actor,
        conversation,
        resultStep,
        record,
        at,
        parent,
      );
      if (hook) {
        tool.records.push(hook.record.seq);
        this.#show(tool, at);
      } else this.#waiting.set(tool.id, this.#nowMs + HOOK_WAIT_MS);
    });
  }

  #newTool(id: string, name: string, input: JsonValue, turn: string, actor: Actor, conversation: string, resultStep: number, record: RawRecord, at: string, parent?: string): ToolState {
    const args = obj(input) ?? {};
    const spec = toolOf(name);
    const path = str(args.Path) ?? str(args.AbsolutePath);
    const tool: ToolState = {
      id,
      name,
      kind: spec.kind,
      title: shorten(spec.title(args).replace(/\s+/g, " "), 120),
      input,
      turn,
      actor,
      ...(parent ? { parent } : {}),
      status: "running",
      conversation,
      resultStep,
      content: [],
      locations: path ? [this.#path(path)] : [],
      ...(name === "call_mcp_tool" ? { mcp: { server: str(args.ServerName) ?? "", tool: str(args.ToolName) ?? "" } } : {}),
      started_at: at,
      records: [record.seq],
      channel: record.channel,
      shown: false,
    };
    this.#tools.set(id, tool);
    this.#byStep.set(`${conversation}:${resultStep}`, id);
    return tool;
  }

  /** A call goes on the timeline: with the id its hook gave, or the one derived from its step. */
  #show(tool: ToolState | undefined, at: string): void {
    if (!tool || tool.shown) return;
    this.#waiting.delete(tool.id);
    tool.shown = true;
    this.#putTool(tool);
    if (tool.name === "ask_question") this.#question(tool, at);
    if (tool.kind === "edit" && this.#isPlan(tool)) this.#planWritten(tool, at);
    // What a review asks about: the last file agy wrote for the user to see (the plan, or a walkthrough after carrying it out).
    const artifact = obj(obj(tool.input)?.ArtifactMetadata);
    if (tool.kind === "edit" && artifact?.UserFacing === true) {
      const path = str(obj(tool.input)?.Path);
      this.#artifact = { text: str(obj(tool.input)?.Content) ?? "", turn: tool.turn, ...(path ? { file: path.split(/[\\/]/).at(-1)! } : {}) };
    }
    // A permission request the screen or OSC showed before the call was known.
    const open = this.#core.openInteractions().find((i) => i.kind === "permission" && i.tool_call === undefined && i.turn === tool.turn);
    if (open && tool.status === "running" && tool.actor.id === open.subagent?.id) {
      tool.interaction = open.id;
      this.#updateInteraction({ ...open, tool_call: tool.id, title: open.title, subject: { ...open.subject, tool: tool.name, input: tool.input, summary: tool.title } });
      this.#putTool(tool);
    }
    // What the agent does, in its own words where the call gives them (`toolSummary`).
    const summary = str(obj(tool.input)?.toolSummary);
    if (tool.status === "running" && tool.parent === undefined) this.#core.out.setStatus({ activity_detail: { text: shorten(summary ?? tool.title, 160), tool: tool.name, since: tool.started_at } });
  }

  /** A call ended: what the agent does is said no more once nothing runs in the foreground. */
  #activityDone(): void {
    if (![...this.#tools.values()].some((t) => t.shown && t.status === "running" && t.background === undefined && t.parent === undefined)) this.#core.out.setStatus({ activity_detail: null });
  }

  #generic(record: RawRecord, step: JsonObject, conversation: string, index: number, at: string, parent?: string): void {
    const key = `${conversation}:${index}`;
    let id = this.#byStep.get(key);
    if (id === undefined) {
      // A result without the step that called (it was not recorded): a call of its own.
      const hook = this.#hooks.get(key);
      this.#hooks.delete(key);
      const hookCall = obj(hook?.payload.toolCall);
      const turn = (parent ? this.#tools.get(parent)?.turn : undefined) ?? this.#turnFor(at, conversation, index);
      const tool = this.#newTool(
        str(hookCall?.id) ?? `call-${key}`,
        str(hookCall?.name) ?? "tool",
        hookCall?.args ?? null,
        turn,
        parent ? { kind: "subagent", id: conversation } : { kind: "agent" },
        conversation,
        index,
        record,
        at,
        parent,
      );
      id = tool.id;
    }
    const tool = this.#tools.get(id)!;
    if (!tool.records.includes(record.seq)) tool.records.push(record.seq);
    const status = str(step.status);
    const text = genericText(step);
    if (status === "CANCELED") {
      tool.output = text;
      tool.status = "cancelled";
      tool.ended_at ??= at;
      this.#showCancelled(tool);
      const card = tool.interaction && this.#core.interaction(tool.interaction);
      if (card && interactionOpen(card.state)) {
        this.#core.forgetScreenDialogs(card.id);
        this.#resolve(card, { outcome: "cancelled", cancel_reason: "interrupted", by: { route: "agent" }, default: true, at });
      }
      this.#activityDone();
      return;
    }
    if (!tool.shown) this.#show(tool, at);
    const error = str(step.error);
    if (status === "ERROR" || error) {
      const failure = toolError(error ?? text);
      tool.status = failure.denied ? "denied" : "failed";
      tool.error = failure.text;
      tool.ended_at = at;
      this.#activityDone();
      if (tool.interaction) this.#settle(tool.interaction, failure.denied ? "denied" : "allowed", at);
      else if (failure.denied) {
        const open = this.#core.openInteractions().find((i) => i.kind === "permission" && i.turn === tool.turn);
        if (open) this.#settle(open.id, "denied", at);
      }
      this.#putTool(tool);
      return;
    }
    if (tool.interaction && tool.kind !== "question") this.#settle(tool.interaction, "allowed", at);
    if (status === "RUNNING") {
      const task = backgroundTask(text);
      tool.background = task?.task ?? `${conversation}:${index}`;
      this.#tasks.set(tool.background, tool.id);
      const args = obj(tool.input) ?? {};
      const scheduled = tool.name === "schedule";
      const created = str(step.created_at) ?? at;
      const work = {
        kind: scheduled ? "schedule" : tool.name === "run_command" ? "shell" : "task",
        tool_call: tool.id,
        label: shorten(task?.description ?? tool.title, 80),
        description: task?.description,
        started_at: created,
        parent: tool.actor.id,
        ...(!task && { incomplete: true }),
        ...(scheduled ? schedule(args, created) : { command: str(args.CommandLine) }),
      } as const;
      this.#core.work.start(tool.background, { ...work, stoppable: !!task && !parent && (scheduled || work.kind === "shell") && !!nativeTask(task.task) });
      this.#putTool(tool);
      if (!parent) this.#working("transcript");
      return;
    }
    tool.ended_at = at;
    tool.status = "completed";
    this.#toolResult(tool, text, at);
    this.#putTool(tool);
    this.#activityDone();
  }

  /** What a call's result says, by tool. */
  #toolResult(tool: ToolState, text: string, at: string): void {
    const args = obj(tool.input) ?? {};
    if (/^The tool's output was truncated due to being too long\./.test(text)) tool.outputCut = true;
    switch (tool.name) {
      case "update_steps": {
        const entries = stepEntries(args.steps);
        if (entries) {
          tool.content.push({ type: "todo", entries });
          if (!tool.parent && tool.actor.kind === "agent") {
            this.#core.out.fact("todo_tool", "seen");
            this.#core.emit({ type: "session_updated", patch: { todos: { entries, item: tool.id, turn: tool.turn, updated_at: at } } });
          }
        }
        tool.output = text;
        return;
      }
      case "run_command": {
        const result = commandResult(text);
        if (result) {
          this.#commandContent(tool, str(args.CommandLine) ?? "", result);
          if (result.output !== undefined) tool.output = result.output;
          if (result.exit_code !== undefined && result.exit_code !== 0) tool.status = "failed";
        } else tool.output = text;
        return;
      }
      case "write_file": {
        const path = str(args.Path);
        const content = str(args.Content);
        if (path)
          tool.content = [
            {
              type: "diff",
              path: scopedPath(path, this.#scope),
              change: args.Overwrite === true && !/^Created file/.test(text) ? "modify" : "add",
              ...(content === undefined ? {} : { new_text: bounded(content) }),
            },
          ];
        tool.output = text;
        return;
      }
      case "edit_file": {
        const path = str(args.Path);
        if (path)
          tool.content = [
            {
              type: "diff",
              path: scopedPath(path, this.#scope),
              change: "modify",
              ...(str(args.Target) === undefined ? {} : { old_text: bounded(str(args.Target)!) }),
              ...(str(args.Replacement) === undefined ? {} : { new_text: bounded(str(args.Replacement)!) }),
            },
          ];
        tool.output = text;
        return;
      }
      case "ask_question":
        tool.output = text;
        this.#answered(tool, text, at);
        return;
      case "manage_task": {
        const id = /^Task "([^"]+)" cancelled\./.exec(text)?.[1];
        const call = id && this.#tasks.get(id);
        const target = call && this.#tools.get(call);
        if (target) this.#finishTask(target, text, at);
        tool.output = text;
        return;
      }
      case "manage_subagents": {
        const ids = arr(args.ConversationIds);
        if (args.Action === "kill" && text.startsWith(`Successfully killed ${ids.length} subagent(s)`)) {
          for (const id of ids) {
            const sub = this.#subagents.get(str(id) ?? "");
            if (sub) this.#subagentDone(sub, at, "cancelled");
          }
        }
        tool.output = text;
        return;
      }
      case "invoke_subagent": {
        const id = subagentCreated(text);
        if (id) {
          this.#subagents.set(id, { id, call: tool.id, ...(str(args.Role) ? { name: str(args.Role)! } : {}) });
          tool.subagent = { id, name: str(args.Role), type: str(args.TypeName), started_at: tool.started_at, status: "running" };
          const path = this.#scope.home === undefined ? undefined : joinPath(this.#scope.home, ".gemini/antigravity-cli/brain", id, ".system_generated/logs/transcript_full.jsonl");
          if (path) this.#core.out.follow.push({ path, role: "subagent", key: id });
          // The call ends when the sub-agent is created; the sub-agent runs on.
          tool.status = "running";
          tool.ended_at = undefined;
          tool.background = id;
          this.#core.work.start(id, { kind: "subagent", tool_call: tool.id, label: str(args.Role), parent: tool.actor.id, started_at: tool.started_at });
        }
        tool.output = text;
        return;
      }
      default:
        tool.output = text;
    }
  }

  /** A command's result as the tool's content block. */
  #commandContent(tool: ToolState, command: string, result: { exit_code?: number; output?: string }): void {
    tool.content = [
      { type: "command", command, ...(result.exit_code === undefined ? {} : { exit_code: result.exit_code }), ...(result.output === undefined ? {} : { output: bounded(result.output) }) },
    ];
  }

  #taskDelivery(tool: ToolState, text: string, at: string): void {
    const args = obj(tool.input);
    if (tool.name === "schedule" && args && str(args.CronExpression) && tool.background) {
      if (this.#core.work.task(tool.background)) this.#core.work.start(tool.background, { kind: "schedule", ...schedule(args, at) });
    } else this.#finishTask(tool, text, at);
  }

  #systemMessage(record: RawRecord, step: JsonObject, conversation: string, index: number, at: string): void {
    const message = systemMessage(step);
    const sender = message.sender;
    // Denial alone ends a tool call. The parent can receive the child's cancellation on its next prompt.
    if (sender === "system") {
      const id = cancelledSubagent(message.text);
      const child = id && this.#subagents.get(id);
      if (child && this.#runningChild(child.id)) this.#subagentDone(child, at, "cancelled");
    }
    const call = sender && this.#tasks.get(sender);
    const tool = call ? this.#tools.get(call) : undefined;
    const sub = sender ? this.#subagents.get(sender) : undefined;
    const event = `step-${conversation}-${index}`;
    if (tool || sub) {
      const scheduled = tool?.name === "schedule";
      if (tool) this.#taskDelivery(tool, message.text, at);
      if (sub) this.#subagentDone(sub, at, "completed", message.text);
      const origin = { kind: sub ? "subagent" : scheduled ? "schedule" : "background", task: sender, ...(sub && { agent: sub.id }) } as const;
      const turn = this.#tracker.current?.id ?? this.#startTurn(at, { wake: { ...origin, event }, conversation, step: index });
      this.#core.put(this.#core.newItem(event, turn, { kind: "system" }, { type: "background_event", ...origin, text: message.text }, message.text, record, at));
    } else {
      const turn = this.#turnFor(at, conversation, index);
      this.#core.put(this.#core.newItem(event, turn, { kind: "system" }, { type: "user_message", text: message.text, origin: "system" }, message.text, record, at, { hidden: true }));
    }
    this.#working("transcript");
  }

  // ------------------------------------------------------------------ sub-agents

  #subagentStep(record: RawRecord, step: JsonObject, type: string, index: number, conversation: string, at: string): void {
    const sub = this.#subagents.get(conversation);
    if (!sub) return;
    const call = this.#tools.get(sub.call);
    const turn = call?.turn ?? this.#turnFor(at);
    const actor: Actor = { kind: "subagent", id: sub.id, ...(sub.name ? { name: sub.name } : {}) };
    switch (type) {
      case "PLANNER_RESPONSE":
        return this.#plannerResponse(record, step, conversation, index, at, actor, sub.call, turn);
      case "GENERIC":
        return this.#generic(record, step, conversation, index, at, sub.call);
      case "SYSTEM_MESSAGE": {
        const message = systemMessage(step);
        if (call?.subagent?.ended_at && message.sender === (call.actor.id ?? this.#native)) {
          const { id, name, type } = call.subagent;
          call.subagent = { id, name, type, status: "running", started_at: at };
          call.status = "running";
          call.ended_at = undefined;
          this.#core.work.restart(id, { kind: "subagent", tool_call: call.id, label: name, parent: call.actor.id, started_at: at });
          this.#putTool(call);
        }
        const child = message.sender && this.#subagents.get(message.sender);
        if (child && this.#tools.get(child.call)?.parent === sub.call) this.#subagentDone(child, at, "completed", message.text);
        const id = message.sender && this.#tasks.get(message.sender);
        const task = id && this.#tools.get(id);
        if (task && task.parent === sub.call) this.#taskDelivery(task, message.text, at);
        this.#core.put(
          this.#core.newItem(`step-${conversation}-${index}`, turn, { kind: "agent" }, { type: "user_message", text: message.text, origin: "agent" } as ItemBody, message.text, record, at, {
            parent: sub.call,
            hidden: true,
          }),
        );
        return;
      }
      default:
        return;
    }
  }

  #subagentDone(sub: Subagent, at: string, status: "completed" | "cancelled" | "failed", result?: string): void {
    const tool = this.#tools.get(sub.call);
    if (!tool?.subagent) return;
    if (status === "cancelled") {
      this.#core.cancelChild(
        sub.id,
        at,
        this.#tools.values(),
        (call) => this.#showCancelled(call),
        (card, resolution) => this.#resolve(card, resolution),
      );
    }
    tool.subagent = { ...tool.subagent, status, ended_at: tool.subagent.ended_at ?? at, ...(result && { result }) };
    tool.status = status;
    tool.ended_at ??= at;
    this.#core.work.end(sub.id, status, at);
    this.#putTool(tool);
  }

  // ------------------------------------------------------------------ tool items

  #showCancelled(tool: ToolState): void {
    // A call still waiting for its hook must never open a question after cancellation.
    this.#waiting.delete(tool.id);
    tool.shown = true;
    this.#putTool(tool);
  }

  #putTool(tool: ToolState): void {
    if (!tool.shown) return;
    this.#core.put(this.#toolItem(tool));
  }

  #toolItem(tool: ToolState): Item {
    const final = tool.status !== "running" && tool.status !== "pending";
    const body = {
      type: "tool_call",
      call_id: tool.id,
      name: tool.name,
      kind: tool.kind,
      title: tool.title,
      status: tool.status,
      input: tool.input,
      ...(tool.locations.length > 0 ? { locations: tool.locations.map((path) => ({ path: scopedPath(path, this.#scope) })) } : {}),
      ...(tool.content.length > 0 ? { content: tool.content } : {}),
      ...(tool.output !== undefined ? { output: bounded(tool.output, tool.outputCut ? "agent" : undefined) } : {}),
      ...(tool.error !== undefined ? { error: tool.error } : {}),
      ...(tool.interaction !== undefined ? { interaction: tool.interaction } : {}),
      ...(tool.subagent ? { subagent: tool.subagent } : {}),
      ...(tool.mcp ? { mcp: tool.mcp } : {}),
      ...(tool.background !== undefined ? { background: true } : {}),
      started_at: tool.started_at,
      ...(tool.ended_at ? { ended_at: tool.ended_at } : {}),
    } as ItemBody;
    const source = { ...this.#core.source({ seq: tool.records[0]!, channel: tool.channel, data: { text: "" } } as RawRecord, [...tool.records]) };
    return { id: tool.id, turn: tool.turn, pos: 0, rev: 1, actor: tool.actor, created_at: tool.started_at, final, fallback: tool.title, body, source, ...(tool.parent ? { parent: tool.parent } : {}) };
  }

  // ------------------------------------------------------------------ interactions

  /** `ask_question`'s questions: `{questions: [{question, options, is_multi_select}]}`. */
  #question(tool: ToolState, at: string): void {
    const args = obj(tool.input) ?? {};
    const questions: Question[] = arr(args.questions).flatMap((q, index) => {
      const o = obj(q);
      if (!o) return [];
      const options = arr(o.options).flatMap((x) => (typeof x === "string" ? [x] : str(obj(x)?.label) ? [str(obj(x)?.label)!] : []));
      return [
        {
          id: `q${index + 1}`,
          text: str(o.question) ?? str(o.text) ?? "",
          mode: o.is_multi_select === true ? "multi" : "single",
          options: options.map((label) => ({ id: optionId(label), label })),
          allow_other: true,
        } as Question,
      ];
    });
    const id = `question-${tool.id}`;
    if (questions.length === 0 || this.#core.hasInteraction(id)) return;
    tool.interaction = id;
    const record = { seq: tool.records[0]!, channel: tool.channel, data: { text: "" } } as RawRecord;
    this.#openInteraction(
      {
        id,
        occurrence: "",
        rev: 1,
        turn: tool.turn,
        kind: "question",
        title: questions.length > 1 ? "Questions" : "Question",
        ...(tool.actor.kind === "subagent" && tool.actor.id ? { subagent: { id: tool.actor.id, name: tool.actor.name } } : {}),
        prompt: questions[0]!.text,
        tool_call: tool.id,
        options: [],
        questions,
        state: "pending",
        answerable: [],
        created_at: at,
        source: this.#core.source(record, [...tool.records]),
      },
      record.seq,
    );
  }

  /** The answers of `ask_question`: `A1: Blue` (one line per question; free text as written; `User Skipped` for a skipped one). */
  #answered(tool: ToolState, text: string, at: string): void {
    const id = tool.interaction;
    const interaction = id === undefined ? undefined : this.#core.interaction(id);
    if (!interaction || !interactionOpen(interaction.state)) return;
    const answers = (interaction.questions ?? []).flatMap((q, index) => {
      const line = new RegExp(`^A${index + 1}:\\s*(.*)$`, "m").exec(text)?.[1]?.trim();
      if (line === undefined || line === SKIPPED_ANSWER) return [];
      const labels = line.split(/,\s*/);
      const options = labels.flatMap((l) => q.options?.find((o) => o.label === l)?.id ?? []);
      return [options.length === labels.length && options.length > 0 ? { question: q.id, options } : { question: q.id, text: line }];
    });
    const skipped = answers.length === 0;
    this.#resolve(interaction, { outcome: skipped ? "cancelled" : "answered", ...(answers.length > 0 ? { answers } : {}), by: { route: "terminal" }, at });
  }

  /** The plan: a file agy writes for review (`ArtifactMetadata.RequestFeedback`). */
  #isPlan(tool: ToolState): boolean {
    return obj(obj(tool.input)?.ArtifactMetadata)?.RequestFeedback === true;
  }

  #planWritten(tool: ToolState, at: string): void {
    const args = obj(tool.input) ?? {};
    const text = str(args.Content) ?? "";
    const path = str(args.Path);
    const item = `plan-${tool.id}`;
    if (this.#plan) {
      const old = this.#core.items.get(this.#plan);
      if (old && (old.body as { status?: string }).status === "proposed") this.#core.put({ ...old, body: { ...(old.body as JsonObject), status: "superseded" } as ItemBody });
    }
    this.#plan = item;
    const record = { seq: tool.records[0]!, channel: tool.channel, data: { text: "" } } as RawRecord;
    this.#core.put(
      this.#core.newItem(
        item,
        tool.turn,
        { kind: "agent" },
        { type: "plan_document", text, ...(path ? { path: scopedPath(path, this.#scope) } : {}), status: "proposed" } as ItemBody,
        shorten(text, 200),
        record,
        at,
      ),
    );
  }

  /** The plan waits for its review (OSC `blocked`, "Approve plan"; the review panel on screen). */
  #planApproval(record: RawRecord, at: string): Interaction {
    const open = this.#core.openInteractions().find((i) => i.kind === "plan_approval");
    if (open) return open;
    // The review comes after the turn that wrote the file ended: it belongs to that turn (its answer starts the next one).
    const turn = this.#tracker.current?.id ?? (this.#artifact !== undefined && this.#turns.has(this.#artifact.turn) ? this.#artifact.turn : this.#startTurn(at, { initiator: { kind: "system" } }));
    const id = `plan-approval-${record.seq}`;
    const interaction: Interaction = {
      id,
      occurrence: "",
      rev: 1,
      turn,
      kind: "plan_approval",
      title: "Approve the plan?",
      prompt: this.#artifact?.file ? `Review ${this.#artifact.file}` : "Review the plan",
      ...(this.#artifact ? { subject: { plan: this.#artifact.text } } : {}),
      options: PLAN_OPTIONS,
      state: "pending",
      answerable: [],
      created_at: at,
      source: this.#core.source(record),
    };
    this.#openInteraction(interaction, record.seq);
    return interaction;
  }

  /** `[Approved] plan.md` or `[Rejected] plan.md`: how the review ended. */
  #planReviewed(approved: boolean, at: string): void {
    const open = this.#core.openInteractions().find((i) => i.kind === "plan_approval");
    if (open) {
      this.#resolve(open, { outcome: approved ? "allowed" : "denied", option: approved ? "approve" : "reject", by: { route: "terminal" }, at });
      return;
    }
    this.#planStatus(approved);
  }

  #planStatus(approved: boolean): void {
    const item = this.#plan === undefined ? undefined : this.#core.items.get(this.#plan);
    if (item) this.#core.put({ ...item, body: { ...(item.body as JsonObject), status: approved ? "approved" : "rejected" } as ItemBody });
  }

  /** A permission request: OSC `blocked` and its dialog; the call is the running one the hook announced last. */
  #permission(record: RawRecord, at: string, options: InteractionOption[], title: string | undefined, banner?: string): Interaction {
    const open = this.#core.openInteractions().find((i) => i.kind === "permission");
    const matches = banner
      ? [...this.#subagents.values()].filter((sub) => {
          const child = this.#core.work.child(sub.id);
          return child?.status === "running" && child.name && child.type && `Agent(${child.type}: ${child.name})` === title;
        })
      : [];
    const sub = matches.length === 1 ? matches[0] : undefined;
    const candidates = [...this.#tools.values()].filter((t) => t.status === "running" && t.background === undefined && t.interaction === undefined && t.kind !== "question" && t.actor.id === sub?.id);
    const tool = banner ? (sub && candidates.length === 1 ? candidates[0] : undefined) : candidates.at(-1);
    const attribution = sub ? { subagent: { id: sub.id, name: sub.name }, ...(tool && { tool_call: tool.id, subject: { tool: tool.name, input: tool.input, summary: tool.title } }) } : {};
    if (open) {
      if (banner) {
        if (tool) tool.interaction = open.id;
        this.#updateInteraction({ ...open, ...attribution, options, title: title ?? open.title, prompt: banner });
      } else if (options.length > 0 && !jsonEqual(open.options, options)) this.#updateInteraction({ ...open, options, ...(title ? { title } : {}) });
      return this.#core.interaction(open.id)!;
    }
    const turn = tool?.turn ?? this.#tracker.current?.id ?? (sub ? this.#tools.get(sub.call)?.turn : undefined) ?? this.#startTurn(at, { initiator: { kind: "system" } });
    const id = `permission-${record.seq}`;
    const interaction: Interaction = {
      id,
      occurrence: "",
      rev: 1,
      turn,
      kind: "permission",
      title: title ?? (tool ? `${tool.title}?` : "Allow this?"),
      prompt: banner ?? title ?? "agy asks for permission",
      ...attribution,
      ...(tool ? { tool_call: tool.id, subject: { tool: tool.name, input: tool.input, summary: tool.title } } : {}),
      options: banner || options.length > 0 ? options : PERMISSION_OPTIONS,
      state: "pending",
      answerable: [],
      created_at: at,
      source: this.#core.source(record),
    };
    if (tool) {
      tool.interaction = id;
      this.#putTool(tool);
    }
    this.#openInteraction(interaction, record.seq);
    return interaction;
  }

  /** The agent says how a permission request ended (the call ran: allowed; denied at the dialog). */
  #settle(id: string, outcome: "allowed" | "denied", at: string): void {
    const interaction = this.#core.interaction(id);
    if (!interaction || !interactionOpen(interaction.state) || interaction.kind !== "permission") return;
    const option = interaction.options.find((o) => (outcome === "allowed" ? o.kind === "allow_once" : o.kind === "deny" || o.kind === "cancel"))?.id;
    this.#core.forgetScreenDialogs(id);
    this.#resolve(interaction, { outcome, ...(option ? { option } : {}), by: { route: "terminal" }, at });
  }

  /** Settles an interaction as the agent or the terminal did it, unless a client's answer is being typed (its record settles it). */
  #resolve(interaction: Interaction, resolution: Resolution): void {
    this.#core.resolve(interaction, resolution, this.#ledger.answerExt(interaction.id), (changed) => {
      if (changed) this.#refreshState(interaction.source.channel);
      this.#afterResolved(interaction, resolution);
    });
  }

  #afterResolved(interaction: Interaction, resolution: Resolution): void {
    if (interaction.kind === "plan_approval") this.#planStatus(resolution.outcome === "allowed");
    // A no ends the call (agy records nothing of it).
    const tool = interaction.tool_call === undefined ? undefined : this.#tools.get(interaction.tool_call);
    if (tool && interaction.kind === "permission" && resolution.outcome === "denied" && tool.status === "running") {
      tool.status = "denied";
      tool.ended_at = resolution.at;
      this.#putTool(tool);
    }
    const current = this.#tracker.current;
    if (
      current?.id === interaction.turn &&
      (interaction.kind === "plan_approval" || interaction.kind === "dialog" || interaction.kind === "auth") &&
      current.initiator.kind === "system" &&
      this.#turns.get(current.id)?.users === 0 &&
      // One startup page can follow another before the answer to the first is confirmed.
      !this.#core.openInteractions().some((open) => open.turn === current.id)
    )
      this.#endTurn(resolution.at, "completed", "screen");
    else this.#refreshState(interaction.source.channel);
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
    const at = record.observed_at ?? EPOCH;
    const msg = fields.get("msg");
    const message =
      msg === undefined
        ? undefined
        : (() => {
            const bytes = base64Decode(msg);
            return bytes === undefined ? undefined : utf8Decode(bytes);
          })();
    if (state === "blocked") {
      this.#interruptedNow(at);
      const kind = fields.get("kind");
      this.#blocked = { ...(kind ? { kind } : {}) };
      // A review of an artifact the agent wrote (the plan; a walkthrough after carrying it out): it comes after the turn.
      const reviewing =
        message === "Approve plan" || (!this.#tracker.current && this.#plan !== undefined && (this.#core.items.get(this.#plan)?.body as { status?: string } | undefined)?.status === "proposed");
      if (kind === "permission" && reviewing) {
        this.#planApproval(record, at);
        return;
      }
      if (kind === "permission" && message !== undefined && message !== "Approve subagent action" && /^Approve /.test(message)) {
        this.#permission(record, at, [], undefined);
        return;
      }
      this.#core.setState({
        activity: "waiting",
        waiting_on: kind === "question" ? "question" : kind === "permission" ? "permission" : "dialog",
        ...(this.#tracker.current ? { turn: this.#tracker.current.id } : {}),
        evidence: "osc",
      });
      return;
    }
    const wasBlocked = this.#blocked;
    this.#blocked = undefined;
    if (state === "working") {
      this.#interruptedNow(at);
      // A permission request left behind: answered (the agent goes on).
      if (wasBlocked?.kind === "permission") for (const i of this.#core.openInteractions()) if (i.kind === "permission" && !i.subagent) this.#settle(i.id, "allowed", at);
      if (this.#tracker.current) this.#working("osc");
      else if (this.#core.state.activity !== "working") this.#core.working("osc", undefined);
      return;
    }
    if (state === "idle") {
      // During a turn, idle without a Stop is an interruption (Esc, Ctrl-C, No on a dialog): the records of it may still come.
      if (this.#tracker.current) {
        // A client's interrupt has nothing more to wait for.
        if (this.#clientInterrupt) this.#interrupted(at);
        else this.#idleAt ??= millisFromTimestamp(at) + IDLE_SETTLE_MS;
        return;
      }
      // A question or a dialog left without an answer.
      if (wasBlocked) for (const i of this.#core.openInteractions()) if (i.kind === "permission") this.#settle(i.id, "denied", at);
      if (this.#core.openInteractions().length === 0) this.#core.idle("osc");
      return;
    }
    if (state === "done") {
      // Stop ends a turn; without hooks, `done` does.
      if (this.#tracker.current) this.#endTurn(at, "completed", "osc");
      else if (this.#core.openInteractions().length === 0) this.#core.idle("osc");
    }
  }

  #screen(record: RawRecord, state: JsonObject): void {
    const dialog = obj(state.dialog);
    const input = obj(state.input);
    const at = record.observed_at ?? EPOCH;
    this.#core.dialogShown = dialog !== undefined;
    const observed = obj(state.observed);
    this.#learnVersion(str(observed?.version));
    if (input?.ready === true && observed) {
      const model = str(observed.model);
      const rawMode = str(observed.mode);
      const mode = rawMode === "auto" && this.#bypassLaunch ? "bypass" : rawMode;
      const change = { ...this.#labelFields(model), ...(mode ? { mode } : {}) };
      if (Object.keys(change).length > 0) this.#configure(change, "screen");
    }
    const rule = str(dialog?.rule)?.replace(/@.*$/, "");
    const auth = this.#core.screenDialogs.get("auth");
    if (auth && rule !== "auth") {
      this.#core.screenDialogs.delete("auth");
      this.#screenDialogGone(auth, at);
    }
    if (dialog && rule !== undefined) {
      const kind = str(dialog.kind) ?? "dialog";
      const options = this.#dialogOptions(dialog, kind);
      if (kind === "permission") {
        const interaction = this.#permission(record, at, options, str(dialog.title), rule === "child_permission" ? str(dialog.prompt) : undefined);
        this.#core.screenDialogs.set(rule, { interaction: interaction.id, ...(str(dialog.selected) ? { selected: str(dialog.selected)! } : {}) });
        return;
      }
      if (kind === "question") {
        const open = this.#core.openInteractions().find((i) => i.kind === "question");
        if (open) this.#core.screenDialogs.set(rule, { interaction: open.id });
        return;
      }
      if (kind === "plan_approval") {
        const interaction = this.#planApproval(record, at);
        this.#core.screenDialogs.set(rule, { interaction: interaction.id });
        return;
      }
      const known = this.#core.screenDialogs.get(rule);
      if (known) {
        known.selected = str(dialog.selected) ?? known.selected;
        const interaction = this.#core.interaction(known.interaction);
        if (interaction && interactionOpen(interaction.state) && options.length > 0 && !jsonEqual(interaction.options, options)) this.#updateInteraction({ ...interaction, options });
        if (interaction && interactionOpen(interaction.state)) return;
      }
      const turn = this.#tracker.current?.id ?? this.#startTurn(at, { initiator: { kind: "system" } });
      const id = `${rule}-${record.seq}`;
      const prompt = str(dialog.prompt) ?? str(dialog.title) ?? "A dialog waits for an answer";
      this.#core.screenDialogs.set(rule, { interaction: id, ...(str(dialog.selected) ? { selected: str(dialog.selected)! } : {}) });
      this.#openInteraction(
        {
          id,
          occurrence: "",
          rev: 1,
          turn,
          kind: kind as Interaction["kind"],
          title: str(dialog.title) ?? prompt,
          prompt,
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
    for (const known of this.#core.screenDialogsGone()) this.#screenDialogGone(known, at);
  }

  /** A dialog read from the screen left it. Startup screens: answered at the terminal with the option last selected. Others settle by what the agent does. */
  #screenDialogGone(known: ScreenDialogRef, at: string): void {
    const interaction = this.#core.interaction(known.interaction);
    if (!interaction || !interactionOpen(interaction.state) || (interaction.kind !== "dialog" && interaction.kind !== "auth")) return;
    const option = interaction.options.find((o) => o.id === known.selected) ?? (interaction.options.length === 1 ? interaction.options[0] : undefined);
    this.#resolve(interaction, { outcome: option?.kind === "cancel" || option?.kind === "deny" ? "denied" : "answered", ...(option ? { option: option.id } : {}), by: { route: "terminal" }, at });
  }

  #dialogOptions(dialog: JsonObject, kind: string): InteractionOption[] {
    return arr(dialog.options).flatMap((o) => {
      const x = obj(o);
      if (!x) return [];
      const label = str(x.label) ?? "";
      const optionKind = (str(x.kind) ?? "other") as InteractionOption["kind"];
      return [
        {
          id: str(x.id) ?? optionId(label),
          label,
          kind: optionKind,
          ...(x.persists === true ? { persists: true } : {}),
          ...(kind === "permission" && optionKind === "deny" ? { description: "Also interrupts the turn" } : {}),
        } satisfies InteractionOption,
      ];
    });
  }

  // ------------------------------------------------------------------ settings

  /** The display labels omit the 4 in the launch ids verified with agy models on 1.6.7.
   * Keep the transcript's explicit ids and earlier releases' label interpretation intact. */
  #labelFields(label: string | undefined): { model?: string; effort?: string } {
    const fields = this.#modelFields(label);
    if (this.#atLeast167 && (fields.model === "gemini-neon" || fields.model === "gemini-carbon")) {
      fields.model = fields.model.replace("gemini-", "gemini-4-");
    }
    return fields;
  }

  /** A model id as the model and its effort: the id's last part is the effort (`gemini-4-neon-low` → `gemini-4-neon`, `low`). */
  #modelFields(model: string | undefined): { model?: string; effort?: string } {
    if (model === undefined) return {};
    const { family, effort } = splitModel(model);
    return { model: family, ...(effort ? { effort } : {}) };
  }

  #launchConfig(record: RawRecord): void {
    if (record.label !== "launch_config") return;
    const config = obj(recordObject(record).config);
    const mode = str(config?.mode);
    if (mode === undefined) return;
    this.#bypassLaunch = mode === "bypass";
    if (this.#bypassLaunch) {
      this.#bypassAllowed = true;
      this.#configure({ mode: "bypass" }, "launch");
    } else if (this.#bypassAllowed) {
      this.#configure({ mode }, "launch");
    }
  }

  /** The settings: the mode applies now (Shift+Tab), or by restarting when bypass is in use; the model and its effort restart (`/model` writes the global default). */
  #configure(change: { model?: string; effort?: string; mode?: string }, source: "reported" | "screen" | "launch" = "reported"): void {
    const next = { ...this.#config, ...change };
    if (jsonEqual(next, this.#config)) return;
    for (const key of ["model", "effort", "mode"] as const) if (change[key] !== undefined && change[key] !== this.#config[key]) this.#configSource[key] = source;
    this.#config = next;
    if (change.mode !== undefined) this.#core.out.fact("permission_mode", change.mode);
    const options: ConfigOption[] = [];
    const from = (key: "model" | "effort" | "mode") => this.#configSource[key] ?? "reported";
    if (next.mode !== undefined)
      options.push({
        id: "mode",
        category: "mode",
        label: "Agent mode",
        value: next.mode,
        value_source: from("mode"),
        choices: this.#bypassAllowed ? BYPASS_MODE_CHOICES : MODE_CHOICES,
        settable: true,
        applies: this.#bypassAllowed ? "restart" : "now",
      });
    if (next.model !== undefined) options.push({ id: "model", category: "model", label: "Model", value: next.model, value_source: from("model"), settable: true, applies: "restart" });
    if (next.effort !== undefined)
      options.push({ id: "effort", category: "effort", label: "Reasoning effort", value: next.effort, value_source: from("effort"), choices: EFFORT_CHOICES, settable: true, applies: "restart" });
    this.#core.emit({ type: "session_updated", patch: { config: options } });
  }
}
