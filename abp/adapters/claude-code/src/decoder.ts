/**
 * The terminal decoder of Claude Code: session record lines, hook payloads,
 * OSC 7501 reports and parsed screens → turns, items, interactions and
 * session state.
 *
 * Sources, in order of trust: the session record, then hooks, then the
 * screen. Hooks arrive a few hundred milliseconds before the record lines
 * they describe, so what a hook starts (a turn, a tool call) waits up to
 * {@link RECORD_WAIT_MS} for its line; ids come from what both carry (the
 * prompt id, the tool use id), so a hook that had to go first and the line
 * that follows make one item. Turns and items follow the record's
 * `parentUuid` chain; a new message that hangs under an older one is a
 * rewind.
 */
import {
  BackgroundWork,
  bounded,
  type DecodeOutput,
  type Decoder,
  DecoderCore,
  DialogSchema,
  type ForkProjection,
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
  base64Decode,
  type ConfigOption,
  type ContextUsage,
  EPOCH,
  type FormField,
  type Interaction,
  type InteractionOption,
  InteractionSchema,
  type Item,
  type ItemBody,
  ItemSchema,
  interactionOpen,
  isJsonObject,
  type JsonObject,
  type JsonValue,
  jsonEqual,
  knownItemBody,
  millisFromTimestamp,
  type Question,
  type RawData,
  type RawRecord,
  type Resolution,
  rawDataBytes,
  rawRecordText,
  type SlashCommand,
  type SubagentInfo,
  type TodoEntry,
  type ToolKind,
  type ToolStatus,
  type Turn,
  TurnSchema,
  type TurnUsage,
  timestampFromMillis,
  utf8Decode,
} from "@agent-bridge/protocol";

import { launched, originOf, queuedTaskEnd, receive, stoppedTaskId, taskSnapshot } from "./background.js";
import { forkRecords, type NativeLine } from "./fork.js";
import {
  ATTACHMENT_TYPES,
  BYPASS_MODE_CHOICES,
  EFFORT_ALTERNATION,
  EFFORT_LEVELS,
  LINE_TYPES,
  localCommand,
  MODE_CHOICES,
  num,
  obj,
  queuedPrompt,
  recordedMatchText,
  SYSTEM_SUBTYPES,
  sameText,
  shorten,
  signatureKind,
  str,
  tagged,
  taskNotification,
  type UserLine,
  unwrapPastedContent,
  userLine,
} from "./records.js";
import { mcpName, resultText, TODO_TOOLS, todoStatus, todoWriteEntries, toolContent, toolKind, toolLocations, toolTitle } from "./tools.js";

/** Version of the terminal decoder, stamped into item sources. */
export const DECODER_VERSION = "1.3.17";

/** How long what a hook starts waits for its record line before it is shown from the hook alone. */
export const RECORD_WAIT_MS = 5_000;
/**
 * How long a tool call that already finished waits for its record line: it
 * is not running any more, so nothing is lost by showing it in the record's
 * order (the agent sometimes writes a call's line only with the next one).
 */
export const FINISHED_WAIT_MS = 10_000;
/** Hooks silent this long: OSC 7501 says what the agent does. */
export const HOOK_SILENCE_MS = 120_000;
/** A `done` report returns to idle after this much quiet (OSC 7501 without hooks). */
export const DONE_QUIET_MS = 1_500;

/** The effort levels as `ConfigOption.choices`. */
const EFFORT_CHOICES = EFFORT_LEVELS.map((value) => ({ value }));

/**
 * What a client can do in the session besides typing (`session.actions@1`):
 * each types a slash command. Clearing the goal is offered while one is set.
 */
function agentActions(goal: boolean): AgentAction[] {
  return [
    {
      id: "set_goal",
      kind: "set_goal",
      label: "Set a goal",
      description: "Work towards a condition until it is met (/goal)",
      params: [{ id: "text", label: "Condition", type: "text", required: true }],
      available: true,
    },
    { id: "clear_goal", kind: "clear_goal", label: "Clear the goal", available: goal, ...(goal ? {} : { unavailable_reason: "no goal is set" }) },
    { id: "compact", kind: "compact", label: "Compact the conversation", available: true },
    { id: "clear", kind: "clear", label: "Clear the conversation", description: "Start over with an empty context; the agent's own session id changes", available: true },
    { id: "review", kind: "review", label: "Review the changes", available: true },
  ];
}

/** Options of a permission dialog before the screen shows its own. */
const PERMISSION_OPTIONS: InteractionOption[] = [
  { id: "yes", label: "Yes", kind: "allow_once" },
  { id: "no", label: "No", kind: "deny" },
];

/** Options of the plan approval dialog of 2.1.322 before the screen shows its own. */
const PLAN_OPTIONS: InteractionOption[] = [
  { id: optionId("Yes, and use auto mode"), label: "Yes, and use auto mode", kind: "allow_once", next_mode: "auto" },
  { id: optionId("Yes, manually approve edits"), label: "Yes, manually approve edits", kind: "allow_once", next_mode: "default" },
  { id: optionId("Tell Claude what to change"), label: "Tell Claude what to change", kind: "deny", requires_text: true },
];

interface TurnRec {
  turn: Turn;
  /** The prompt id the agent gave the turn, when it gave one. */
  prompt?: string;
  /** Usage by message id (each content block line repeats it). */
  usage: Map<string, JsonObject>;
  interrupted: boolean;
  /** A slash command that ends with its output. */
  command: boolean;
  /** A sub-agent ran in it (its usage is not in the main record). */
  subagents: boolean;
}

interface ToolState {
  id: string;
  name: string;
  /** A kind the name does not tell (a forked skill runs as a sub-agent). */
  kind?: ToolKind;
  input: JsonValue;
  turn: string;
  actor: Actor;
  parent?: string;
  status: ToolStatus;
  output?: string | undefined;
  outputCut: boolean;
  /** The large output the agent saved to a file of its own, as read so far, and its size. */
  saved?: { text: string; bytes: number; size?: number };
  result?: JsonValue;
  todos?: TodoEntry[];
  error?: string | undefined;
  interaction?: string;
  subagent?: SubagentInfo;
  background?: boolean;
  started_at: string;
  /** When the agent wrote the call, from its record line (else when its hook came). */
  created?: string;
  ended_at?: string;
  duration_ms?: number;
  records: number[];
  channel: string;
  /** Not shown yet: waits for its record line until this time. */
  heldUntil?: number | undefined;
  /** Interactions waiting to be shown with it. */
  waiting: Interaction[];
  /** What a hook said about its interaction, waiting for the record's own word until this time. */
  settle?: { until: number; at: string; outcome: Parameters<ClaudeDecoder["settleLater"]>[1] } | undefined;
}

interface PendingPrompt {
  prompt: string;
  text: string;
  at: string;
  seq: number;
  until: number;
  system: boolean;
  /** A slash command that ends with its output (not one that sets the agent working). */
  command: boolean;
}

interface AgentRec {
  /** Earlier hooks may still have a completion waiting for its transcript line. */
  resumedAt?: number;
  call?: string;
  type?: string;
  /** Lines of its record file seen before its call was known. */
  buffered: RawRecord[];
  /** Launched by a slash command (a forked skill), not by a tool call. */
  skill?: string;
}

/** Claude Code reports a category in `error` and the explanation separately. Later reports can fill in missing details. */
function apiError(data: JsonObject, text: string | undefined, previous?: Turn["error"]): NonNullable<Turn["error"]> {
  const detail = obj(data.error);
  const raw = str(data.error)?.trim();
  const code = str(data.apiErrorType) ?? str(data.error_type) ?? str(detail?.type) ?? raw;
  const fallback = "The API request failed.";
  const description = text?.trim() || str(detail?.message)?.trim() || raw;
  const bareCode = description && /^[\w.-]+$/.test(description) && (description === raw || description === code || description.includes("_"));
  let message = description && !bareCode ? description : fallback;
  if (previous && previous.message !== fallback && (message === fallback || previous.message.length >= message.length)) message = previous.message;

  let name = previous?.name ?? "api_error";
  if (code === "overloaded" || code === "overloaded_error") name = "overloaded";
  else if (code === "authentication_error" || code === "authentication_failed" || code === "auth") name = "auth";
  else if (code === "billing_error" || code === "usage_limit" || /\b(?:quota|usage limit|credit balance is too low)\b/i.test(message)) name = "usage_limit";
  else if (code === "rate_limit" || code === "rate_limit_error" || code === "rate_limited") name = "rate_limited";
  return { name, message };
}

/** What a plan approval option means beyond its kind: the mode it enters, or that it needs a text. */
function planOptionFields(label: string, kind: string | undefined): Partial<InteractionOption> {
  if (kind === "deny") return { requires_text: true };
  if (/auto mode/i.test(label)) return { next_mode: "auto" };
  if (/manually approve/i.test(label)) return { next_mode: "default" };
  if (/accept edits|auto-accept/i.test(label)) return { next_mode: "acceptEdits" };
  return {};
}

/** The sub-agent id of a sub-agent record file (`…/subagents/agent-<id>.jsonl`). */
function subagentFileId(path: string | undefined): string | undefined {
  return path === undefined ? undefined : /[\\/]subagents[\\/]agent-([^\\/]+)\.jsonl$/.exec(path)?.[1];
}

/** The home directory, from a record file path under `<home>/.claude/projects/`. */
function homeOf(transcript: string | undefined): string | undefined {
  if (transcript === undefined) return undefined;
  const match = /[\\/]\.claude[\\/]projects[\\/]/.exec(transcript);
  return match && match.index > 0 ? transcript.slice(0, match.index) : undefined;
}

/** Makes the terminal decoder for one session. */
export function claudeDecoder(name: string): Decoder {
  return new ClaudeDecoder(name);
}

class ClaudeDecoder implements Decoder {
  readonly version = DECODER_VERSION;
  /** The output of each call, the items and interactions emitted, the session's activity. */
  readonly #core: DecoderCore;

  // turns
  readonly #tracker = new TurnTracker("t");
  readonly #turns = new Map<string, TurnRec>();
  #order: string[] = [];
  #byPrompt = new Map<string, string>();
  #pending: PendingPrompt | undefined;
  /** Typed while the agent worked (queued or absorbed later): their texts. */
  #typed: string[] = [];
  #enqueued: string[] = [];
  #dequeued: string[] = [];
  readonly #ledger = new InputLedger(inputMatchText, recordedMatchText);

  // items
  #lines = new Map<string, NativeLine>();
  readonly #inherited = new Set<string>();
  #tools = new Map<string, ToolState>();
  #agents = new Map<string, AgentRec>();
  /** Interactions a hook opened before any call was known: the tool and input they ask about. */
  #unlinked = new Map<string, { name: string; input: JsonValue }>();
  #boundary: { kind: "clear" | "resume"; native: string; at: string; seq: number; until: number } | undefined;

  // session
  #native: string | undefined;
  #main: string | undefined;
  #scope: { cwd?: string; home?: string } = {};
  #config: { model?: string; effort?: string; mode?: string } = {};
  #window: { prompt: string; tokens: number } | undefined;
  #lastContext: { prompt: string; usage: ContextUsage } | undefined;
  /** Where each setting's value was last read. */
  #configSource: { model?: "reported" | "screen"; effort?: "reported" | "screen"; mode?: "reported" | "screen" } = {};
  #bypassAllowed = false;
  #actionsSent = false;
  #title: string | undefined;
  #skills: string[] = [];
  #todoSeen = false;
  #tasks = new Map<string, TodoEntry>();
  #goal: AgentExtra | undefined;
  #hooksSeen = false;
  #lastHookMs = 0;
  #doneAt: number | undefined;
  #nowMs = 0;
  #suggestion: { id: string; text: string } | undefined;

  constructor(name: string) {
    this.#core = new DecoderCore(name, DECODER_VERSION, new BackgroundWork({ requireOrder: true }));
  }

  // ------------------------------------------------------------------ entry points

  forkHistory(history: ForkProjection): Iterable<RawData> {
    return forkRecords(history, this.#lines, this.#inherited, this.#core.items);
  }

  /** Replays a frozen parent projection into this decoder, without creating delivery candidates or live turns. */
  #forkRecord(record: RawRecord): void {
    const data = recordObject(record);
    const turn = data.turn === undefined ? undefined : TurnSchema.safeParse(data.turn).data;
    if (turn) {
      this.#remember(turn);
      this.#order.push(turn.id);
      this.#core.emit({ type: "turn_started", turn });
    }
    if (Array.isArray(data.uuids)) {
      for (const uuid of data.uuids) {
        if (typeof uuid !== "string") continue;
        this.#inherited.add(uuid);
        if (turn) this.#lines.set(uuid, { turn: turn.id });
      }
    }
    if (data.item !== undefined) {
      const item = ItemSchema.safeParse(data.item).data;
      if (item) this.#core.put({ ...item, source: this.#core.source(record) });
    }
    if (data.interaction !== undefined) {
      const interaction = InteractionSchema.safeParse(data.interaction).data;
      if (interaction) this.#core.updateInteraction({ ...interaction, source: this.#core.source(record) });
    }
  }

  decode(record: RawRecord): DecodeOutput {
    this.#core.begin();
    this.#nowMs = Math.max(this.#nowMs, millisFromTimestamp(record.observed_at));
    if (!this.#actionsSent) {
      this.#actionsSent = true;
      this.#core.emit({ type: "session_updated", patch: { actions: agentActions(this.#goal !== undefined) } });
    }
    this.#ledger.note(record);
    switch (record.channel) {
      case "input":
        if (record.label === "fork_history") {
          this.#forkRecord(record);
          break;
        }
        this.#clientRewind(record);
        this.#clientAnswer(record);
        break;
      case "hook":
        this.#hook(record, recordObject(record));
        break;
      case "transcript":
        if (record.label !== "file_reset" && record.label !== "record_dropped" && record.label !== "imported" && record.label !== "fork_attachment") this.#transcript(record);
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
    return this.#result();
  }

  tick(now_ms: number): DecodeOutput {
    this.#core.begin();
    this.#nowMs = Math.max(this.#nowMs, now_ms);
    if (this.#pending && this.#pending.until <= now_ms) this.#releasePrompt();
    for (const tool of [...this.#tools.values()]) if (tool.heldUntil !== undefined && tool.heldUntil <= now_ms) this.#releaseTool(tool);
    for (const tool of [...this.#tools.values()]) if (tool.settle && tool.settle.until <= now_ms) this.#settleDue(tool);
    if (this.#boundary && this.#boundary.until <= now_ms) this.#flushBoundary();
    if (this.#doneAt !== undefined && this.#doneAt <= now_ms) {
      const due = timestampFromMillis(this.#doneAt);
      this.#doneAt = undefined;
      if (this.#hookQuiet(now_ms)) {
        if (this.#tracker.current) this.#endTurn(due, "completed", "osc", { stop_reason: "end_turn" });
        else this.#idle("osc");
      }
    }
    return this.#result();
  }

  /** The timers the decoder asked for. */
  #timers(): number[] {
    const times: number[] = [];
    if (this.#pending) times.push(this.#pending.until);
    for (const tool of this.#tools.values()) {
      if (tool.heldUntil !== undefined) times.push(tool.heldUntil);
      if (tool.settle) times.push(tool.settle.until);
    }
    if (this.#boundary) times.push(this.#boundary.until);
    if (this.#doneAt !== undefined) times.push(this.#doneAt);
    return times;
  }

  // ------------------------------------------------------------------ helpers

  /** A tool call as it first shows: running, its output not read. */
  #newTool(id: string, name: string, input: JsonValue, turn: string, actor: Actor, channel: string, records: number[], at: string, extra: Partial<ToolState> = {}): ToolState {
    return { id, name, input, turn, actor, status: "running", outputCut: false, started_at: at, records, channel, waiting: [], ...extra };
  }

  #working(evidence: string): void {
    if (this.#core.state.activity === "waiting" && this.#core.openInteractions().length > 0) return;
    this.#core.working(evidence, this.#tracker.current?.id);
  }

  #idle(evidence: string, error = this.#core.state.error): void {
    this.#core.setState({ activity: "idle", evidence, ...(error && { error }) });
  }

  #hookQuiet(now: number): boolean {
    return !this.#hooksSeen || now - this.#lastHookMs > HOOK_SILENCE_MS;
  }

  #learnScope(cwd: string | undefined, transcript: string | undefined): void {
    if (cwd !== undefined && this.#scope.cwd === undefined) this.#scope = { ...this.#scope, cwd };
    const home = homeOf(transcript);
    if (home !== undefined && this.#scope.home === undefined) this.#scope = { ...this.#scope, home };
  }

  // ------------------------------------------------------------------ turns

  #rec(id: string | undefined): TurnRec | undefined {
    return id === undefined ? undefined : this.#turns.get(id);
  }

  /** The running turn, or a turn started now for what arrives without one. */
  #turnFor(record: RawRecord, at: string): string {
    const current = this.#tracker.current;
    if (current) return current.id;
    this.#releasePromptIfAny();
    const started = this.#tracker.current as Turn | undefined;
    if (started) return started.id;
    return this.#startTurn(`sys-${record.seq}`, at, { initiator: { kind: "system" } });
  }

  #releasePromptIfAny(): void {
    if (this.#pending) this.#releasePrompt();
  }

  #startTurn(id: string, at: string, fields: { wake?: Turn["wake"]; initiator?: Actor; input?: string; ext?: Turn["ext"]; prompt?: string; command?: boolean }): string {
    const previous = this.#tracker.current;
    if (previous) this.#settleTools(previous.id, false, at);
    const events = this.#tracker.start(at, {
      id,
      ...(fields.wake && { wake: fields.wake }),
      ...(fields.initiator ? { initiator: fields.initiator } : {}),
      ...(fields.input ? { input: fields.input } : {}),
      ...(fields.ext ? { ext: fields.ext } : {}),
    });
    for (const event of events) {
      if (event.type === "turn_updated" || event.type === "turn_started") this.#remember(event.turn as Turn);
      this.#core.emit(event);
    }
    const rec = this.#turns.get(id)!;
    if (fields.prompt !== undefined) {
      rec.prompt = fields.prompt;
      this.#byPrompt.set(fields.prompt, id);
    }
    rec.command = fields.command === true;
    this.#order.push(id);
    this.#working(this.#hooksSeen ? "hook" : "transcript");
    return id;
  }

  #remember(turn: Turn): void {
    const known = this.#turns.get(turn.id);
    if (known) known.turn = turn;
    else this.#turns.set(turn.id, { turn, usage: new Map(), interrupted: false, command: false, subagents: false });
  }

  /** Ends the running turn. */
  #endTurn(at: string, status: Turn["status"], evidence: string, fields: Partial<Turn> = {}): void {
    const current = this.#tracker.current;
    if (!current) return;
    this.#releaseToolsOf(current.id);
    this.#settleTools(current.id, status === "interrupted", at);
    for (const event of this.#tracker.end(at, status, { ...fields, ...this.#usageOf(current.id) })) {
      if (event.type === "turn_updated") this.#remember(event.turn as Turn);
      this.#core.emit(event);
    }
    this.#typed = [];
    this.#core.out.setStatus({ activity_detail: null });
    this.#idle(evidence, fields.error);
  }

  /** Changes a turn, running or ended. */
  #updateTurn(id: string, fields: Partial<Turn>): void {
    const rec = this.#turns.get(id);
    if (!rec) return;
    const next = { ...rec.turn, ...fields };
    if (jsonEqual(next, rec.turn)) return;
    if (this.#tracker.current?.id === id) {
      for (const event of this.#tracker.update(fields)) {
        if (event.type === "turn_updated") this.#remember(event.turn as Turn);
        this.#core.emit(event);
      }
      return;
    }
    rec.turn = next;
    this.#core.emit({ type: "turn_updated", turn: next });
  }

  #usageOf(id: string): { usage?: TurnUsage } {
    const rec = this.#turns.get(id);
    if (!rec || rec.usage.size === 0) return {};
    let input = 0;
    let output = 0;
    let cacheRead = 0;
    let cacheWrite = 0;
    let reasoning = 0;
    for (const u of rec.usage.values()) {
      input += num(u.input_tokens) ?? 0;
      output += num(u.output_tokens) ?? 0;
      cacheRead += num(u.cache_read_input_tokens) ?? 0;
      cacheWrite += num(u.cache_creation_input_tokens) ?? 0;
      reasoning += num(obj(u.output_tokens_details)?.thinking_tokens) ?? 0;
    }
    return {
      usage: {
        input_tokens: input,
        output_tokens: output,
        cache_read_tokens: cacheRead,
        cache_write_tokens: cacheWrite,
        ...(reasoning > 0 ? { reasoning_tokens: reasoning } : {}),
        completeness: rec.subagents ? "partial" : "complete",
      },
    };
  }

  // ------------------------------------------------------------------ prompts

  /** A prompt a hook announced: it waits for its record line, or is shown from the hook once the wait is over. */
  #announce(prompt: string, text: string, record: RawRecord, at: string, system: boolean, command = false): void {
    this.#releasePromptIfAny();
    this.#pending = { prompt, text, at, seq: record.seq, until: millisFromTimestamp(at) + RECORD_WAIT_MS, system, command };
  }

  /** The announced prompt shown from its hook alone. */
  #releasePrompt(): void {
    const p = this.#pending;
    if (!p) return;
    this.#pending = undefined;
    const notification = p.system ? taskNotification(p.text) : undefined;
    const matched = p.system ? undefined : this.#ledger.userMessage(p.text);
    const id = this.#startTurn(this.#turns.has(p.prompt) ? `prompt-${p.seq}` : p.prompt, p.at, {
      ...(notification && { wake: originOf(this.#core.work, notification, `prompt-${p.prompt}`) }),
      initiator: { kind: p.system ? "system" : "user" },
      ...(matched ? { input: matched.input_id } : {}),
      ...(matched?.ext ? { ext: matched.ext } : {}),
      prompt: p.prompt,
      command: p.command,
    });
    const record: RawRecord = { seq: p.seq, channel: "hook", data: { text: "" } };
    if (notification) {
      this.#notified(record, notification, id, p.at, `prompt-${p.prompt}`);
      this.#flushBoundaryAfterPrompt();
      return;
    }
    const body = this.#userBody(record, p, p.system ? "system" : matched && !matched.terminal ? "client" : "terminal", "prompt", matched?.input_id);
    this.#core.put(
      this.#core.newItem(`prompt-${p.prompt}`, id, { kind: p.system ? "system" : "user" }, body, body.text, record, p.at, {
        ...(p.system ? { hidden: true } : {}),
        ...(matched?.ext ? { ext: matched.ext } : {}),
      }),
    );
    this.#flushBoundaryAfterPrompt();
  }

  #userBody(
    record: RawRecord,
    { text, images = [] }: { text: string; images?: readonly JsonObject[] },
    origin: "client" | "terminal" | "system",
    delivery: "prompt" | "steer" | "queued",
    input: string | undefined,
  ): Extract<ItemBody, { type: "user_message" }> {
    const attachments: Attachment[] = images.map((image, index) => {
      const mime = str(obj(image.source)?.media_type);
      return { kind: "image", ...(mime ? { mime } : {}), ref: `raw:${record.seq}:${index}` };
    });
    return {
      type: "user_message",
      text: unwrapPastedContent(text),
      origin,
      delivery,
      ...(input === undefined ? {} : { input_id: input }),
      ...(attachments.length > 0 ? { attachments } : {}),
    };
  }

  /** A user line that starts a turn: a prompt typed, a command, a task notification. */
  #promptLine(record: RawRecord, line: JsonObject, parsed: Extract<UserLine, { kind: "prompt" | "command" }>, at: string): void {
    const uuid = str(line.uuid) ?? `r${record.seq}`;
    const promptId = str(line.promptId);
    const text = parsed.text;
    const notification = parsed.kind === "prompt" ? taskNotification(text) : undefined;
    const originKind = str(obj(line.origin)?.kind);
    const system = notification !== undefined || (originKind !== undefined && originKind !== "human") || line.promptSource === "system";
    // A wakeup or a cron job that came due: its prompt is what woke the agent.
    const scheduled = notification === undefined && str(line.scheduledTaskId) !== undefined;
    const file = record.file?.path ?? "";

    // The prompt a hook started from its own data already: the line confirms it.
    const hookTurn = promptId === undefined ? undefined : this.#byPrompt.get(promptId);
    const hookItem = promptId === undefined ? undefined : this.#core.items.get(`prompt-${promptId}`);
    if (
      hookTurn !== undefined &&
      hookItem &&
      !this.#lines.has(`prompt-${promptId}`) &&
      sameText((hookItem.body as { text: string }).text) === sameText(notification?.event ?? notification?.summary ?? unwrapPastedContent(text))
    ) {
      this.#lines.set(`prompt-${promptId}`, { turn: hookTurn, file });
      this.#lines.set(uuid, { turn: hookTurn, file });
      const source: Item["source"] = { ...hookItem.source, channel: "transcript", records: [...(hookItem.source.records ?? []), record.seq] };
      if (scheduled) {
        // The hook looks like one for a typed prompt; only the line tells them apart.
        this.#updateTurn(hookTurn, { initiator: { kind: "system" }, wake: { kind: "schedule", event: hookItem.id } });
        this.#core.put({ ...hookItem, actor: { kind: "system" }, body: { type: "background_event", kind: "schedule", text }, fallback: text, source });
      } else this.#core.put({ ...hookItem, source });
      return;
    }

    // A rewind: the line hangs under an older message, or under nothing in a file that had turns.
    this.#detectRewind(line, file);

    const p = this.#pending;
    const want = sameText(text);
    // The prompt the hook announced: the same text, or the command it became (`/review` runs as `/code-review`).
    const fromHook = p !== undefined && (sameText(p.text) === want || ((parsed.kind === "command" || text.startsWith("/")) && promptId !== undefined && p.prompt === promptId));
    if (fromHook) this.#pending = undefined;
    const turnId = fromHook ? (this.#turns.has(p!.prompt) ? uuid : p!.prompt) : promptId !== undefined && !this.#turns.has(promptId) && this.#pending?.prompt !== promptId ? promptId : uuid;
    const queuedAt = this.#dequeued.findIndex((t) => sameText(t) === want);
    const delivery = queuedAt >= 0 ? "queued" : "prompt";
    if (queuedAt >= 0) this.#dequeued.splice(queuedAt, 1);
    const typedAt = this.#typed.findIndex((t) => sameText(t) === want);
    if (typedAt >= 0) this.#typed.splice(typedAt, 1);
    const matched = system ? undefined : this.#ledger.userMessage(text);
    const turn = this.#startTurn(turnId, at, {
      ...(notification ? { wake: originOf(this.#core.work, notification, uuid) } : scheduled ? { wake: { kind: "schedule", event: uuid } } : {}),
      initiator: { kind: system ? "system" : "user" },
      ...(matched ? { input: matched.input_id } : {}),
      ...(matched?.ext ? { ext: matched.ext } : {}),
      ...(promptId === undefined ? {} : { prompt: promptId }),
      command: fromHook ? p!.command : parsed.kind === "command",
    });
    this.#lines.set(uuid, { turn, file });
    if (notification) {
      this.#notified(record, notification, turn, at, uuid, fromHook ? p!.seq : record.seq);
      this.#flushBoundaryAfterPrompt();
      return;
    }
    if (scheduled) {
      this.#core.put(this.#core.newItem(uuid, turn, { kind: "system" }, { type: "background_event", kind: "schedule", text }, text, record, at));
      this.#flushBoundaryAfterPrompt();
      return;
    }
    const body = this.#userBody(record, parsed, system ? "system" : matched && !matched.terminal ? "client" : "terminal", delivery, matched?.input_id);
    this.#core.put(
      this.#core.newItem(uuid, turn, { kind: system ? "system" : "user" }, body, body.text, record, at, { ...(system ? { hidden: true } : {}), ...(matched?.ext ? { ext: matched.ext } : {}) }),
    );
    if (parsed.kind === "command") this.#commandEffects(parsed.name, parsed.args);
    this.#flushBoundaryAfterPrompt();
  }

  /** Effects of a slash command typed at the terminal. */
  #commandEffects(name: string, args: string): void {
    if (name === "goal" && args === "clear") this.#setGoal(undefined);
  }

  #learnMainFile(file: string | undefined): void {
    if (file === undefined || this.#main !== undefined) return;
    this.#main = file;
    for (const [uuid, line] of this.#lines) {
      if (line.file === undefined) this.#lines.set(uuid, { ...line, file });
    }
  }

  #detectRewind(line: JsonObject, file: string): void {
    if (line.isSidechain === true || file !== this.#main) return;
    const parent = str(line.parentUuid);
    let after: number;
    if (parent === undefined) {
      if (line.parentUuid !== null) return;
      // Under nothing: before every turn of this file.
      const first = new Set([...this.#lines.values()].filter((l) => l.file === file).map((l) => l.turn));
      after = this.#order.findIndex((id) => first.has(id));
      if (after < 0) return;
      after -= 1;
    } else {
      const known = this.#lines.get(parent);
      if (!known) return;
      after = this.#order.indexOf(known.turn);
      if (after < 0) return;
    }
    const removed = this.#order.slice(after + 1);
    if (removed.length === 0) return;
    // Only turns the record showed can be missing from its chain; one known from hooks alone was never on it.
    const recorded = new Set([...this.#lines.values()].map((l) => l.turn));
    if (!removed.some((id) => recorded.has(id))) return;
    this.#rewindTo(removed);
  }

  /** The turns from `removed[0]` on are no longer on the timeline. */
  #rewindTo(removed: string[]): void {
    const gone = new Set(removed);
    this.#core.out.rewind = { to: removed[0]! };
    this.#order = this.#order.filter((id) => !gone.has(id));
    this.#core.dropTurns(gone);
    for (const [id, tool] of this.#tools) if (gone.has(tool.turn)) this.#tools.delete(id);
    for (const [id, line] of this.#lines) if (gone.has(line.turn)) this.#lines.delete(id);
    for (const id of removed) {
      const rec = this.#turns.get(id);
      if (rec?.prompt !== undefined && this.#byPrompt.get(rec.prompt) === id) this.#byPrompt.delete(rec.prompt);
      this.#turns.delete(id);
    }
    const current = this.#tracker.current;
    if (current && gone.has(current.id)) this.#tracker.end(EPOCH, "unknown");
    // What follows belongs to the new epoch: held back until the rewind took effect.
    this.#core.deferRest();
  }

  /** Ends a call: the events after a rewind wait for the next one. */
  #result(): DecodeOutput {
    return this.#ledger.withUnmatched(this.#core.finish(this.#nowMs, this.#timers()));
  }

  // ------------------------------------------------------------------ hooks

  #hook(record: RawRecord, payload: JsonObject): void {
    const event = record.label ?? str(payload.hook_event_name) ?? "";
    const at = record.observed_at ?? EPOCH;
    const session = str(payload.session_id);
    const agent = str(payload.agent_id);
    // Another native session (a process the session started): kept apart, not decoded.
    if (session !== undefined && this.#native !== undefined && session !== this.#native && !(event === "SessionStart" && (payload.source === "clear" || payload.source === "resume"))) return;
    this.#hooksSeen = true;
    this.#lastHookMs = millisFromTimestamp(at);
    this.#learnScope(str(payload.cwd), str(payload.transcript_path));
    if (this.#native === undefined && session !== undefined) this.#native = session;
    this.#learnMainFile(str(payload.transcript_path));
    this.#configFromHook(payload);
    switch (event) {
      case "SessionStart":
        return this.#sessionStart(record, payload, at);
      case "UserPromptSubmit":
        return this.#userPromptSubmit(record, payload, at);
      case "PreToolUse":
        return this.#preToolUse(record, payload, at, agent);
      case "PostToolUse":
      case "PostToolUseFailure":
        return this.#postToolUse(record, payload, at, event === "PostToolUseFailure");
      case "PermissionRequest":
        return this.#permissionRequest(record, payload, at, agent);
      case "PermissionDenied":
        return this.#permissionDenied(record, payload, at);
      case "Stop":
        return this.#stop(payload, at);
      case "StopFailure": {
        const prompt = str(payload.prompt_id);
        const turn = prompt !== undefined && prompt !== this.#pending?.prompt ? this.#byPrompt.get(prompt) : undefined;
        return this.#reportApiError(record, at, payload, str(payload.last_assistant_message), turn);
      }
      case "SubagentStart":
        return this.#subagentStart(payload, at, record.seq);
      case "SubagentStop":
        return this.#subagentStop(payload, at);
      case "PreCompact":
        if (payload.trigger === "manual" && !this.#tracker.current && str(payload.prompt_id) !== undefined) {
          const instructions = str(payload.custom_instructions);
          this.#announce(str(payload.prompt_id)!, `/compact${instructions ? ` ${instructions}` : ""}`, record, at, false, true);
          this.#core.setState({ activity: "working", evidence: "hook" });
        }
        return;
      case "PostCompact":
        return this.#finishCompaction("hook");
      case "Elicitation":
        return this.#elicitation(record, payload, at);
      case "ElicitationResult":
        return this.#elicitationResult(payload, at);
      case "SessionEnd":
        return this.#sessionEnd(record, payload, at);
      default:
        return;
    }
  }

  #configFromHook(payload: JsonObject): void {
    if (str(payload.agent_id) !== undefined) return;
    // Main-agent hooks can precede or follow the transcript's usage for this prompt.
    const prompt = str(payload.prompt_id);
    const tokens = num(obj(payload.context_window)?.context_window_size);
    if (prompt && tokens !== undefined && Number.isSafeInteger(tokens) && tokens > 0) {
      this.#window = { prompt, tokens };
      if (this.#lastContext?.prompt === prompt && this.#lastContext.usage.window_tokens !== tokens) this.#reportContext(prompt, this.#lastContext.usage);
    }
    const effort = str(obj(payload.effort)?.level);
    const mode = str(payload.permission_mode);
    const model = payload.hook_event_name === "SessionStart" ? str(payload.model) : undefined;
    this.#configure({ ...(effort ? { effort } : {}), ...(mode ? { mode } : {}), ...(model ? { model } : {}) });
  }

  #reportContext(prompt: string | undefined, usage: ContextUsage): void {
    const context = this.#window && this.#window.prompt === prompt ? { ...usage, window_tokens: this.#window.tokens } : usage;
    this.#lastContext = prompt ? { prompt, usage: context } : undefined;
    this.#core.emit({ type: "session_updated", patch: { context } });
  }

  #clearContext(): void {
    this.#window = undefined;
    this.#lastContext = undefined;
    this.#core.emit({ type: "session_updated", patch: { context: null } });
  }

  #finishCompaction(evidence: "hook" | "transcript"): void {
    this.#clearContext();
    // Idle compaction has no Stop. A manual /compact can still be waiting for its prompt line.
    if (!this.#tracker.current && !this.#pending) this.#idle(evidence);
  }

  /**
   * The settings: the model applies by restarting (in place it would be
   * saved as the user's default); the permission mode and the effort apply
   * now (Shift+Tab, and the `/model` picker's choice for this session only).
   * `source` says where a changed value was read.
   */
  #configure(change: { model?: string; effort?: string; mode?: string }, source: "reported" | "screen" = "reported"): void {
    const next = { ...this.#config, ...change };
    const bypass = this.#bypassAllowed || next.mode === "bypassPermissions";
    if (jsonEqual(next, this.#config) && bypass === this.#bypassAllowed) return;
    this.#bypassAllowed = bypass;
    for (const key of ["model", "effort", "mode"] as const) if (change[key] !== undefined && change[key] !== this.#config[key]) this.#configSource[key] = source;
    this.#config = next;
    if (change.mode !== undefined) this.#core.out.fact("permission_mode", change.mode);
    const from = (key: "model" | "effort" | "mode") => this.#configSource[key] ?? "reported";
    const options: ConfigOption[] = [];
    if (next.model !== undefined) options.push({ id: "model", category: "model", label: "Model", value: next.model, value_source: from("model"), settable: true, applies: "restart" });
    if (next.mode !== undefined)
      options.push({
        id: "mode",
        category: "mode",
        label: "Permission mode",
        value: next.mode,
        value_source: from("mode"),
        choices: this.#bypassAllowed ? BYPASS_MODE_CHOICES : MODE_CHOICES,
        settable: true,
        applies: "now",
      });
    if (next.effort !== undefined)
      options.push({ id: "effort", category: "effort", label: "Effort", value: next.effort, value_source: from("effort"), choices: EFFORT_CHOICES, settable: true, applies: "now" });
    this.#core.emit({ type: "session_updated", patch: { config: options } });
  }

  /**
   * A client's answer ({@link DecoderCore.clientAnswer}): while the bridge
   * types it, a dialog leaving the screen is not the terminal's answer; once
   * it is done (`answered`), the interaction is settled as the bridge settled
   * it, so decoding again gives the same resolution (the agent's own record
   * may still correct it later). If it failed, what the agent or the screen
   * said meanwhile settles it.
   */
  #clientAnswer(record: RawRecord): void {
    const answer = this.#core.clientAnswer(record);
    if (answer?.action === "failed") {
      for (const known of answer.gone) this.#screenDialogGone(known, record.observed_at ?? EPOCH);
      return;
    }
    if (answer?.action !== "answered") return;
    // A startup dialog's turn of its own ends with it.
    const { interaction, resolution } = answer;
    if (this.#isScreenTurn(interaction.turn)) this.#endTurn(resolution.at, "completed", "screen");
  }

  /** A rewind a client asked for and the bridge carried out: the turns from `to` on go now, not only with the next message. */
  #clientRewind(record: RawRecord): void {
    if (record.label !== "rewind") return;
    const data = recordObject(record);
    if (data?.action !== "done" || typeof data.to !== "string") return;
    const at = this.#order.indexOf(data.to);
    if (at >= 0) this.#rewindTo(this.#order.slice(at));
  }

  #sessionStart(record: RawRecord, payload: JsonObject, at: string): void {
    const session = str(payload.session_id);
    const source = str(payload.source);
    if ((source === "clear" || source === "resume") && session !== undefined && session !== this.#native) {
      this.#native = session;
      this.#main = str(payload.transcript_path) ?? this.#main;
      if (source === "clear") this.#clearContext();
      this.#boundary = { kind: source, native: session, at, seq: record.seq, until: millisFromTimestamp(at) + RECORD_WAIT_MS };
    }
    if (source !== "compact" && !this.#tracker.current && !this.#pending) this.#idle("hook");
  }

  #sessionEnd(record: RawRecord, payload: JsonObject, at: string): void {
    if (payload.reason === "clear") {
      // The `/clear` typed: its turn shows once the new record names it.
      const prompt = str(payload.prompt_id);
      this.#endTurn(at, "unknown", "hook");
      if (prompt !== undefined && !this.#byPrompt.has(prompt)) this.#announce(prompt, "/clear", record, at, false, true);
      return;
    }
    this.#releasePromptIfAny();
    if (this.#tracker.current) this.#endTurn(at, "unknown", "hook");
    this.#idle("hook");
  }

  #userPromptSubmit(record: RawRecord, payload: JsonObject, at: string): void {
    const prompt = str(payload.prompt_id);
    const text = str(payload.prompt);
    if (prompt === undefined || text === undefined) return;
    const current = this.#rec(this.#tracker.current?.id);
    // Typed while the agent works: queued by the agent, taken into the turn or sent after it.
    if (current && current.prompt === prompt) {
      this.#typed.push(text);
      return;
    }
    if (this.#pending?.prompt === prompt) {
      this.#typed.push(text);
      return;
    }
    this.#announce(prompt, text, record, at, taskNotification(text) !== undefined);
    this.#core.setState({ activity: "working", evidence: "hook" });
  }

  // ------------------------------------------------------------------ tools

  #toolActor(agent: string | undefined): Actor {
    if (agent === undefined) return { kind: "agent" };
    const name = this.#core.work.child(agent)?.name;
    return { kind: "subagent", id: agent, ...(name && { name }) };
  }

  /** The turn and parent call of a sub-agent's item. */
  #agentPlace(agent: string): { turn?: string; parent?: string } {
    const rec = this.#agents.get(agent);
    if (!rec?.call) return {};
    const call = this.#tools.get(rec.call) ?? undefined;
    const item = this.#core.items.get(rec.call);
    const turn = call?.turn ?? item?.turn;
    return { ...(turn ? { turn } : {}), parent: rec.call };
  }

  #toolTurn(prompt: string | undefined, record: RawRecord, at: string): string {
    if (this.#pending && (prompt === undefined || this.#pending.prompt === prompt)) this.#releasePrompt();
    const byPrompt = prompt === undefined ? undefined : this.#byPrompt.get(prompt);
    if (byPrompt !== undefined && this.#turns.has(byPrompt)) return byPrompt;
    return this.#turnFor(record, at);
  }

  #preToolUse(record: RawRecord, payload: JsonObject, at: string, agent: string | undefined): void {
    const id = str(payload.tool_use_id);
    const name = str(payload.tool_name);
    if (id === undefined || name === undefined) return;
    if (TODO_TOOLS.has(name)) this.#sawTodoTool();
    let tool = this.#tools.get(id);
    if (!tool) {
      const place = agent === undefined ? {} : this.#agentPlace(agent);
      const turn = place.turn ?? this.#toolTurn(str(payload.prompt_id), record, at);
      tool = this.#newTool(id, name, (payload.tool_input as JsonValue | undefined) ?? null, turn, this.#toolActor(agent), "hook", [record.seq], at, {
        ...(obj(payload.tool_input as JsonValue)?.run_in_background === true ? { background: true } : {}),
        ...(place.parent ? { parent: place.parent } : {}),
        heldUntil: millisFromTimestamp(at) + RECORD_WAIT_MS,
      });
      this.#tools.set(id, tool);
      this.#linkAsked(tool);
    } else this.#noteSeq(tool, record.seq);
    if (agent === undefined) {
      this.#working("hook");
      this.#core.out.setStatus({ activity_detail: { text: shorten(toolTitle(name, tool.input, this.#scope), 160), tool: name, since: at } });
    } else {
      const rec = this.#rec(tool.turn);
      if (rec) rec.subagents = true;
    }
  }

  #postToolUse(record: RawRecord, payload: JsonObject, at: string, failed: boolean): void {
    const id = str(payload.tool_use_id);
    if (id === undefined) return;
    let tool = this.#tools.get(id);
    if (!tool) {
      this.#preToolUse(record, payload, at, str(payload.agent_id));
      tool = this.#tools.get(id);
      if (!tool) return;
    }
    this.#noteSeq(tool, record.seq);
    const response = payload.tool_response as JsonValue | undefined;
    tool.ended_at = at;
    if (failed) {
      tool.status = payload.is_interrupt === true ? "cancelled" : "failed";
      tool.error = str(payload.error) ?? tool.error;
      if (tool.output === undefined && str(payload.error) !== undefined) tool.output = str(payload.error);
    } else if (tool.status !== "failed" && tool.status !== "denied" && tool.status !== "cancelled") {
      tool.status = "completed";
      if (response !== undefined) tool.result = response;
      if (tool.output === undefined && isJsonObject(response) && typeof response.stdout === "string") {
        tool.output = [response.stdout, str(response.stderr) ?? ""].filter((t) => t !== "").join("\n");
      }
      this.#backgroundResult(tool, response, at);
    }
    if (num(payload.duration_ms) !== undefined) tool.duration_ms = num(payload.duration_ms)!;
    if (tool.heldUntil !== undefined && this.#main !== undefined) tool.heldUntil = Math.max(tool.heldUntil, millisFromTimestamp(at) + FINISHED_WAIT_MS);
    // It ran: whatever it was asked, it was allowed (unless it never got that far).
    // The mode it runs in now tells which approving option of a plan was chosen. The record's result line says more
    // (answers, an instruction added to "Yes"): it settles the interaction when it comes soon enough.
    if (payload.is_interrupt !== true) this.settleLater(tool, { outcome: "allowed", result: response, mode: str(payload.permission_mode) }, at);
    this.#showTool(tool);
    if (str(payload.agent_id) === undefined) this.#working("hook");
  }

  /** Hooks and transcript lines can report the same launch or stop in either order. */
  #backgroundResult(tool: ToolState, result: JsonValue | undefined, at: string): void {
    if (!isJsonObject(result)) return;
    const work = this.#core.work;
    if (tool.name === "TaskStop") {
      if (tool.status !== "completed") return;
      const id = stoppedTaskId(tool.input, result);
      if (!id || this.#precedesResume(id, tool.records[0]!)) return;
      if (work.task(id)?.kind === "subagent" || work.child(id)?.status === "running") this.#subagentDone(id, "cancelled", at);
      else work.end(id, "cancelled", at);
      return;
    }
    if (launched(work, tool, result)) tool.background = true;
    if (toolKind(tool.name) !== "task") return;
    const agent = str(result.agentId);
    if (agent === undefined) return;
    this.#mapAgent(agent, tool.id);
    const async = result.isAsync === true || result.status === "async_launched";
    if (async) {
      tool.background = true;
      this.#trackChild(tool, agent);
    }
    if (tool.subagent && !tool.subagent.ended_at && !async && (result.status === "completed" || tool.status === "completed")) {
      tool.subagent = { ...tool.subagent, status: "completed", ended_at: tool.ended_at, duration_ms: num(result.totalDurationMs) };
    }
  }

  #trackChild(tool: ToolState, id: string): void {
    const description = str(obj(tool.input)?.description);
    this.#core.work.start(id, {
      kind: "subagent",
      tool_call: tool.id,
      label: description,
      description,
      parent: tool.actor.id,
      started_at: tool.subagent?.started_at ?? tool.started_at,
      stoppable: !tool.actor.id,
    });
  }

  #mapAgent(agent: string, call: string): void {
    const rec = this.#agents.get(agent) ?? { buffered: [] };
    if (rec.call === call) return;
    rec.call = call;
    this.#agents.set(agent, rec);
    const tool = this.#tools.get(call);
    if (tool) {
      tool.subagent = { status: "running", started_at: tool.started_at, ...tool.subagent, id: agent, name: str(obj(tool.input)?.description), type: rec.type ?? str(obj(tool.input)?.subagent_type) };
      this.#showTool(tool);
      const turn = this.#rec(tool.turn);
      if (turn) turn.subagents = true;
    }
    // Lines of its record file read before the call was known.
    const buffered = rec.buffered.splice(0);
    for (const line of buffered) this.#transcript(line);
  }

  #subagentStart(payload: JsonObject, at: string, seq: number): void {
    const agent = str(payload.agent_id);
    if (agent === undefined) return;
    const rec = this.#agents.get(agent) ?? { buffered: [] };
    const type = str(payload.agent_type);
    if (type) rec.type = type;
    this.#agents.set(agent, rec);
    if (rec.call) {
      const tool = this.#tools.get(rec.call);
      if (tool?.subagent) {
        if (tool.subagent.ended_at) {
          rec.resumedAt = seq;
          tool.subagent = { id: agent, name: tool.subagent.name, status: "running", type, started_at: at };
          this.#core.work.restart(agent, { kind: "subagent", label: tool.subagent.name, tool_call: tool.id, started_at: at, parent: tool.actor.id, stoppable: !tool.actor.id });
        } else tool.subagent = { ...tool.subagent, type };
        this.#showTool(tool);
      }
      return;
    }
    // Wait for agentId in the result if several launches could match the hook.
    const mapped = new Set([...this.#agents.values()].flatMap((a) => (a.call ? [a.call] : [])));
    const candidates = [...this.#tools.values()].filter((t) => toolKind(t.name) === "task" && !mapped.has(t.id));
    const typed = candidates.filter((t) => str(obj(t.input)?.subagent_type) === type);
    const match = typed.length === 1 ? typed[0] : candidates.length === 1 ? candidates[0] : undefined;
    if (match) this.#mapAgent(agent, match.id);
  }

  #subagentStop(payload: JsonObject, at: string): void {
    const id = str(payload.agent_id);
    if (id) this.#subagentDone(id, "completed", at, str(payload.last_assistant_message));
  }

  /** A delayed result or notification can belong to the child's previous run. */
  #precedesResume(agent: string, announced: number): boolean {
    const resumed = this.#agents.get(agent)?.resumedAt;
    return resumed !== undefined && announced < resumed;
  }

  #subagentDone(agent: string, status: "completed" | "failed" | "cancelled", at: string, result?: string): void {
    const rec = this.#agents.get(agent);
    const call = rec?.call ? this.#tools.get(rec.call) : undefined;
    if (status === "cancelled") {
      this.#core.cancelChild(
        agent,
        at,
        this.#tools.values(),
        (tool) => {
          if (tool.heldUntil !== undefined) this.#releaseTool(tool);
          else this.#showTool(tool);
        },
        (card, resolution) => this.#core.resolve(card, resolution, this.#ledger.answerExt(card.id)),
      );
    }
    if (call?.subagent) {
      call.subagent = { ...call.subagent, status, ended_at: call.subagent.ended_at ?? at, ...(result && { result }) };
      if (rec?.skill && call.status === "running") call.status = status === "completed" ? "completed" : "failed";
      this.#showTool(call);
    }
    this.#core.work.end(agent, status, at);
  }

  #sawTodoTool(): void {
    if (this.#todoSeen) return;
    this.#todoSeen = true;
    this.#core.out.fact("todo_tool", "seen");
  }

  /** Shows a tool call (or updates it), unless it still waits for its record line. */
  #showTool(tool: ToolState): void {
    if (tool.heldUntil !== undefined) return;
    // Commit a task mutation once. The same result may arrive from the hook and the transcript.
    const entries = tool.status === "completed" && !tool.todos && !tool.parent && tool.actor.kind === "agent" && TODO_TOOLS.has(tool.name) ? this.#todoEntriesFor(tool) : undefined;
    if (entries) tool.todos = entries;
    this.#core.put(this.#toolItem(tool));
    if (entries) this.#core.emit({ type: "session_updated", patch: { todos: { entries, item: tool.id, turn: tool.turn, updated_at: tool.ended_at ?? tool.started_at } } });
  }

  /** Notes the record a call was read from, once. */
  #noteSeq(tool: ToolState, seq: number): void {
    if (!tool.records.includes(seq)) tool.records.push(seq);
  }

  #releaseTool(tool: ToolState): void {
    if (tool.heldUntil === undefined) return;
    tool.heldUntil = undefined;
    this.#showTool(tool);
    for (const interaction of tool.waiting.splice(0)) this.#core.openInteraction(interaction, tool.records.at(-1) ?? 0);
  }

  /** The calls of a turn that ends: those still running are shown now; finished ones keep waiting for their record line. */
  #releaseToolsOf(turn: string): void {
    for (const tool of [...this.#tools.values()]) {
      if (tool.turn === turn && tool.heldUntil !== undefined && (tool.status === "running" || tool.status === "pending")) this.#releaseTool(tool);
    }
    for (const tool of [...this.#tools.values()]) if (tool.turn === turn) this.#settleDue(tool);
  }

  /** Calls of a turn still without a result: over now. */
  #settleTools(turn: string, interrupted: boolean, at: string): void {
    for (const tool of this.#tools.values()) {
      if (tool.turn !== turn || tool.actor.kind === "subagent" || tool.background) continue;
      if (tool.status !== "running" && tool.status !== "pending") continue;
      tool.status = interrupted ? "cancelled" : "unknown";
      tool.ended_at ??= at;
      this.#showTool(tool);
    }
  }

  #toolItem(tool: ToolState): Item {
    const scope = this.#scope;
    const described = tool.kind === "task" ? str(obj(tool.input)?.description) : undefined;
    const title = described ?? toolTitle(tool.name, tool.input, scope);
    const final = tool.status !== "running" && tool.status !== "pending";
    const full = tool.saved !== undefined && !tool.outputCut ? tool.output : undefined;
    const content = tool.result !== undefined || tool.name === "Bash" ? toolContent(tool.name, tool.input, tool.result, scope, full) : [];
    const locations = toolLocations(tool.name, tool.input, scope);
    const mcp = mcpName(tool.name);
    const todos = tool.todos;
    const body = {
      type: "tool_call",
      call_id: tool.id,
      name: tool.name,
      kind: tool.kind ?? toolKind(tool.name),
      title,
      status: tool.status,
      input: tool.input,
      ...(locations ? { locations } : {}),
      ...(todos ? { content: [{ type: "todo", entries: todos }] } : content.length > 0 ? { content } : {}),
      ...(tool.output === undefined ? {} : { output: bounded(tool.output, tool.outputCut ? "agent" : undefined) }),
      ...(tool.error === undefined ? {} : { error: tool.error }),
      ...(tool.interaction === undefined ? {} : { interaction: tool.interaction }),
      ...(tool.subagent ? { subagent: tool.subagent } : {}),
      ...(mcp ? { mcp } : {}),
      ...(tool.background ? { background: true } : {}),
      started_at: tool.started_at,
      ...(tool.ended_at === undefined || !final ? {} : { ended_at: tool.ended_at }),
      ...(tool.duration_ms === undefined ? {} : { duration_ms: tool.duration_ms }),
    } as ItemBody;
    const fallback = tool.status === "failed" ? `${title} (failed)` : title;
    return {
      id: tool.id,
      turn: tool.turn,
      pos: 0,
      rev: 1,
      ...(tool.parent ? { parent: tool.parent } : {}),
      actor: tool.actor,
      created_at: tool.created ?? tool.started_at,
      ...(tool.ended_at === undefined || !final ? {} : { updated_at: tool.ended_at }),
      final,
      fallback,
      body,
      source: { decoder: this.#core.name, decoder_version: DECODER_VERSION, channel: tool.channel, records: [...tool.records] },
    };
  }

  /** A `tool_use` block of an assistant line. */
  #toolUseLine(record: RawRecord, block: JsonObject, turn: string, actor: Actor, parent: string | undefined, at: string): void {
    const id = str(block.id);
    const name = str(block.name);
    if (id === undefined || name === undefined) return;
    if (TODO_TOOLS.has(name)) this.#sawTodoTool();
    let tool = this.#tools.get(id);
    if (!tool) {
      tool = this.#newTool(id, name, (block.input as JsonValue | undefined) ?? null, turn, actor, "transcript", [], at, { ...(parent ? { parent } : {}) });
      this.#tools.set(id, tool);
      this.#linkAsked(tool);
    }
    tool.channel = "transcript";
    tool.created ??= at;
    tool.input = (block.input as JsonValue | undefined) ?? tool.input;
    if (obj(tool.input)?.run_in_background === true) tool.background = true;
    this.#noteSeq(tool, record.seq);
    if (tool.heldUntil !== undefined) this.#releaseTool(tool);
    else this.#showTool(tool);
    if (name === "ExitPlanMode") this.#planDocument(tool, record, at);
  }

  /** A `tool_result` block of a user line. */
  #toolResultLine(record: RawRecord, line: JsonObject, block: JsonObject, texts: readonly string[], at: string): void {
    const id = str(block.tool_use_id);
    if (id === undefined) return;
    let tool = this.#tools.get(id);
    if (!tool) {
      // The result without its call (the call is outside what was read).
      const turn = this.#lineTurn(record, line, at);
      const agent = str(line.agentId);
      tool = this.#newTool(id, "tool", null, turn, this.#toolActor(line.isSidechain === true ? agent : undefined), "transcript", [], at);
      this.#tools.set(id, tool);
    }
    this.#noteSeq(tool, record.seq);
    tool.channel = "transcript";
    const result = line.toolUseResult as JsonValue | undefined;
    const text = resultText(block.content as JsonValue | undefined);
    const rejected = line.toolDenialKind !== undefined || (block.is_error === true && /^The user doesn't want to proceed with this tool use/.test(text));
    const persisted = isJsonObject(result) && (str(result.persistedOutputPath) !== undefined || text.startsWith("<persisted-output>"));
    if (tool.saved === undefined || tool.outputCut) {
      // A large output: the agent kept part of it here and saved all of it to a file, which is read next.
      tool.output = persisted ? (str(obj(result)?.stdout) ?? text) : text;
      tool.outputCut = persisted;
    }
    if (isJsonObject(result) && str(result.persistedOutputPath) !== undefined) {
      tool.saved = { text: tool.saved?.text ?? "", bytes: tool.saved?.bytes ?? 0, ...(num(result.persistedOutputSize) === undefined ? {} : { size: num(result.persistedOutputSize)! }) };
      this.#core.out.follow.push({ path: str(result.persistedOutputPath)!, role: "attachment", key: id });
    }
    if (result !== undefined && !(typeof result === "string" && block.is_error === true)) tool.result = result;
    if (rejected) {
      // Refused at a permission dialog; without one, the user stopped it while it ran.
      tool.status = tool.interaction === undefined ? "cancelled" : "denied";
      tool.error = text;
    } else if (block.is_error === true) {
      tool.status = "failed";
      tool.error = typeof result === "string" ? result : text;
    } else tool.status = "completed";
    tool.ended_at = str(line.timestamp) ?? at;
    this.#backgroundResult(tool, result, at);
    // The decision the record states settles the interaction (with what the hook knew that the line does not say).
    const hookSaid = tool.settle?.outcome;
    tool.settle = undefined;
    const decision = obj(line.permissionDecision);
    const reason = texts.join("\n").trim();
    if (rejected) this.#settleInteraction(tool, { outcome: tool.name === "AskUserQuestion" ? "cancelled" : "denied", reason: tool.name === "ExitPlanMode" ? this.#planFeedback(text) : undefined }, at);
    else if (tool.status === "completed") this.#settleInteraction(tool, { outcome: "allowed", decision, reason: reason === "" ? undefined : reason, result, mode: hookSaid?.mode }, at);
    if (tool.heldUntil !== undefined) this.#releaseTool(tool);
    else this.#showTool(tool);
  }

  /** A piece of a large output the agent saved to a file: once all of it is read, it is the call's output. */
  #savedOutput(record: RawRecord, id: string): void {
    const tool = this.#tools.get(id);
    if (!tool) return;
    const bytes = rawDataBytes(record.data);
    const saved = tool.saved ?? { text: "", bytes: 0 };
    tool.saved = { ...saved, text: saved.text + utf8Decode(bytes), bytes: saved.bytes + bytes.length };
    this.#noteSeq(tool, record.seq);
    if (tool.saved.size !== undefined && tool.saved.bytes < tool.saved.size) return;
    tool.output = tool.saved.text;
    tool.outputCut = false;
    this.#showTool(tool);
  }

  /** The feedback a rejected plan carries ("the user said: …"). */
  #planFeedback(text: string): string | undefined {
    const at = text.indexOf("the user said:");
    return at < 0 ? undefined : text.slice(at + "the user said:".length).trim();
  }

  #planDocument(tool: ToolState, record: RawRecord, at: string): void {
    const plan = str(obj(tool.input)?.plan);
    if (plan === undefined) return;
    const id = `plan-${tool.id}`;
    if (this.#core.items.has(id)) return;
    const path = str(obj(tool.input)?.planFilePath);
    this.#core.put(
      this.#core.newItem(
        id,
        tool.turn,
        tool.actor,
        { type: "plan_document", text: plan, ...(path ? { path: scopedPath(path, this.#scope) } : {}), status: "proposed" } as ItemBody,
        plan.split("\n", 1)[0] ?? "Plan",
        record,
        at,
        tool.parent ? { parent: tool.parent } : {},
      ),
    );
  }

  // ------------------------------------------------------------------ to-dos

  #todoEntriesFor(tool: ToolState): TodoEntry[] | undefined {
    if (tool.name === "TodoWrite") {
      const entries = todoWriteEntries(tool.input);
      if (entries) this.#tasks.clear();
      return entries;
    }
    return this.#taskListAfter(tool);
  }

  /** The task list after a `TaskCreate` or `TaskUpdate` call (the tools change one entry at a time). */
  #taskListAfter(tool: ToolState): TodoEntry[] | undefined {
    const input = obj(tool.input) ?? {};
    const result = obj(tool.result);
    if (tool.name === "TaskCreate") {
      const created = obj(result?.task);
      const id = str(created?.id);
      const text = str(input.subject) ?? str(created?.subject);
      if (id === undefined || !text?.trim()) return undefined;
      if (!this.#tasks.has(id)) {
        this.#tasks.set(id, { id, text, status: "pending", ...(str(input.activeForm) ? { active_text: str(input.activeForm)! } : {}) });
      }
    } else if (tool.name === "TaskUpdate") {
      const id = str(input.taskId) ?? str(result?.taskId);
      const known = id === undefined ? undefined : this.#tasks.get(id);
      if (id === undefined || !known) return undefined;
      const status = str(input.status) ?? str(obj(result?.statusChange)?.to);
      if (status === "deleted") this.#tasks.delete(id);
      else
        this.#tasks.set(id, {
          ...known,
          ...(status === undefined ? {} : { status: todoStatus(status) }),
          ...(str(input.subject) ? { text: str(input.subject)! } : {}),
          ...(str(input.activeForm) ? { active_text: str(input.activeForm)! } : {}),
        });
    }
    return [...this.#tasks.values()];
  }

  // ------------------------------------------------------------------ interactions

  #permissionRequest(record: RawRecord, payload: JsonObject, at: string, agent: string | undefined): void {
    const name = str(payload.tool_name);
    if (name === undefined) return;
    const input = (payload.tool_input as JsonValue | undefined) ?? null;
    // The call it asks about: the latest one with this tool and input that has no interaction yet.
    const tool = [...this.#tools.values()].reverse().find((t) => t.name === name && t.interaction === undefined && (t.status === "running" || t.status === "pending") && jsonEqual(t.input, input));
    const kind = name === "AskUserQuestion" ? "question" : name === "ExitPlanMode" ? "plan_approval" : "permission";
    const id = `${kind === "plan_approval" ? "plan" : kind === "question" ? "question" : "perm"}-${tool?.id ?? `r${record.seq}`}`;
    if (this.#core.hasInteraction(id)) return;
    const turn = tool?.turn ?? (agent !== undefined ? this.#agentPlace(agent).turn : undefined) ?? this.#toolTurn(str(payload.prompt_id), record, at);
    const scope = this.#scope;
    const i = obj(input) ?? {};
    const summary = str(i.command) ?? str(i.file_path) ?? str(i.url) ?? str(i.pattern);
    const questions = kind === "question" ? this.#questions(input) : undefined;
    const interaction: Interaction = {
      id,
      occurrence: "",
      rev: 1,
      turn,
      kind,
      title: kind === "question" ? "Question" : kind === "plan_approval" ? "Approve the plan?" : `Allow ${toolTitle(name, input, scope)}?`,
      prompt: kind === "question" ? (questions?.[0]?.text ?? "Question") : kind === "plan_approval" ? "Would you like to proceed with this plan?" : `Allow ${toolTitle(name, input, scope)}?`,
      ...(tool ? { tool_call: tool.id } : {}),
      subject: {
        tool: name,
        kind: toolKind(name),
        ...(summary && kind === "permission" ? { summary: summary.split("\n", 1)[0] } : {}),
        ...(kind === "permission" ? { input } : {}),
        ...(kind === "plan_approval" && str(i.plan) ? { plan: str(i.plan)! } : {}),
        ...(str(i.description) && kind === "permission" ? { reason: str(i.description)! } : {}),
      },
      options: kind === "permission" ? PERMISSION_OPTIONS : kind === "plan_approval" ? PLAN_OPTIONS : [],
      ...(questions ? { questions } : {}),
      state: "pending",
      answerable: [],
      ...(agent !== undefined ? { subagent: { id: agent, name: this.#core.work.child(agent)?.name } } : {}),
      created_at: at,
      source: this.#core.source(record),
    };
    if (!tool) this.#unlinked.set(id, { name, input });
    if (tool) {
      tool.interaction = id;
      tool.status = "pending";
      this.#noteSeq(tool, record.seq);
      // Someone has to answer: the question is shown now; the call itself may still wait for its record line (its place).
      if (tool.heldUntil === undefined) this.#showTool(tool);
    }
    this.#core.openInteraction(interaction, record.seq);
  }

  #questions(input: JsonValue): Question[] {
    const list = obj(input)?.questions;
    if (!Array.isArray(list)) return [];
    return list.flatMap((q, index) => {
      if (!isJsonObject(q)) return [];
      const text = str(q.question) ?? "";
      const options = Array.isArray(q.options) ? q.options.filter(isJsonObject) : [];
      return [
        {
          id: `q${index + 1}`,
          ...(str(q.header) ? { header: str(q.header)! } : {}),
          text,
          mode: q.multiSelect === true ? "multi" : "single",
          options: options.map((o) => ({ id: optionId(str(o.label) ?? ""), label: str(o.label) ?? "", ...(str(o.description) ? { description: str(o.description)! } : {}) })),
          allow_other: true,
        } as Question,
      ];
    });
  }

  /** A call that shows up after the interaction that asked about it (the same tool and input): linked. */
  #linkAsked(tool: ToolState): void {
    if (tool.interaction !== undefined) return;
    for (const [id, asked] of this.#unlinked) {
      const interaction = this.#core.interaction(id);
      if (!interaction || asked.name !== tool.name || !jsonEqual(asked.input, tool.input)) continue;
      this.#unlinked.delete(id);
      tool.interaction = id;
      if (interactionOpen(interaction.state)) this.#core.updateInteraction({ ...interaction, tool_call: tool.id });
      return;
    }
  }

  /** A hook says how the interaction of a call ended: settled now without a record file, else once the record's line came or the wait is over. */
  settleLater(tool: ToolState, outcome: { outcome: "allowed" | "denied" | "cancelled"; result?: JsonValue | undefined; mode?: string | undefined }, at: string): void {
    if (tool.interaction === undefined) return;
    if (this.#main === undefined) return this.#settleInteraction(tool, outcome, at);
    tool.settle = { until: millisFromTimestamp(at) + RECORD_WAIT_MS, at, outcome };
  }

  #settleDue(tool: ToolState): void {
    const pending = tool.settle;
    if (!pending) return;
    tool.settle = undefined;
    this.#settleInteraction(tool, pending.outcome, pending.at);
  }

  /** The record or a hook says how the interaction of a call ended. */
  #settleInteraction(
    tool: ToolState,
    outcome: { outcome: "allowed" | "denied" | "cancelled"; reason?: string | undefined; decision?: JsonObject | undefined; result?: JsonValue | undefined; mode?: string | undefined },
    at: string,
  ): void {
    if (tool.interaction === undefined) return;
    const waiting = tool.waiting.find((i) => i.id === tool.interaction);
    const interaction = this.#core.interaction(tool.interaction) ?? waiting;
    if (!interaction || !interactionOpen(interaction.state)) return;
    // A client's answer is being typed: the bridge's record of it settles the interaction (the agent's record can come first).
    if (this.#core.holdWhileAnswering(interaction.id, () => this.#settleInteraction(tool, outcome, at))) return;
    const ext = this.#ledger.answerExt(interaction.id);
    let resolution: Resolution;
    if (interaction.kind === "question") {
      const answers = this.#answers(interaction, outcome.result);
      resolution = outcome.outcome === "allowed" ? { outcome: "answered", ...(answers ? { answers } : {}), by: { route: "terminal" }, at } : { outcome: "cancelled", by: { route: "terminal" }, at };
    } else if (interaction.kind === "plan_approval") {
      const option =
        outcome.outcome === "allowed" ? interaction.options.find((o) => o.next_mode !== undefined && o.next_mode === outcome.mode)?.id : interaction.options.find((o) => o.requires_text)?.id;
      resolution = { outcome: outcome.outcome, ...(option ? { option } : {}), ...(outcome.reason ? { reason: outcome.reason } : {}), by: { route: "terminal" }, at };
    } else {
      const scope = str(outcome.decision?.grantScope);
      const kinds =
        outcome.outcome === "allowed"
          ? scope === undefined || scope === "once"
            ? ["allow_once"]
            : scope === "session"
              ? ["allow_session", "allow_always"]
              : ["allow_always", "allow_session"]
          : ["deny"];
      const option = interaction.options.find((o) => kinds.includes(o.kind))?.id;
      resolution = { outcome: outcome.outcome, ...(option ? { option } : {}), ...(outcome.reason ? { reason: outcome.reason } : {}), by: { route: "terminal" }, at };
    }
    if (ext) resolution = { ...resolution, ext };
    const state = resolution.outcome === "cancelled" ? "cancelled" : "resolved";
    const next: Interaction = { ...interaction, state, resolution };
    if (waiting) {
      tool.waiting = tool.waiting.map((i) => (i.id === next.id ? next : i));
      return;
    }
    this.#core.updateInteraction(next);
    if (interaction.kind === "plan_approval") this.#planStatus(tool, resolution.outcome === "allowed" ? "approved" : "rejected");
  }

  #planStatus(tool: ToolState, status: "approved" | "rejected"): void {
    const item = this.#core.items.get(`plan-${tool.id}`);
    if (!item) return;
    this.#core.put({ ...item, body: { ...(item.body as JsonObject), status } as ItemBody });
  }

  /** Answers to questions, from the record: `{"<question>": "<label>, <label>"}`. */
  #answers(interaction: Interaction, result: JsonValue | undefined): Resolution["answers"] {
    const given = obj(obj(result)?.answers);
    if (!given) return undefined;
    return (interaction.questions ?? []).flatMap((q) => {
      const answer = str(given[q.text]);
      if (answer === undefined) return [];
      const labels = q.mode === "multi" ? answer.split(", ") : [answer];
      const ids = labels.flatMap((label) => q.options?.find((o) => o.label === label)?.id ?? []);
      const other = labels.filter((label) => !q.options?.some((o) => o.label === label));
      return [{ question: q.id, ...(ids.length > 0 ? { options: ids } : {}), ...(other.length > 0 ? { text: other.join(", ") } : {}) }];
    });
  }

  #permissionDenied(record: RawRecord, payload: JsonObject, at: string): void {
    const id = str(payload.tool_use_id);
    const tool = id === undefined ? undefined : this.#tools.get(id);
    if (!tool) return;
    this.#noteSeq(tool, record.seq);
    tool.status = "denied";
    const reason = str(payload.reason);
    if (reason) tool.error = reason;
    const interaction = tool.interaction === undefined ? undefined : this.#core.interaction(tool.interaction);
    if (interaction && interactionOpen(interaction.state)) {
      this.#core.updateInteraction({ ...interaction, state: "resolved", resolution: { outcome: "denied", ...(reason ? { reason } : {}), by: { route: "agent" }, at } });
    }
    this.#showTool(tool);
  }

  #elicitation(record: RawRecord, payload: JsonObject, at: string): void {
    const schema = obj(payload.requested_schema);
    const properties = obj(schema?.properties) ?? {};
    const required = Array.isArray(schema?.required) ? schema.required.filter((r): r is string => typeof r === "string") : [];
    const fields: FormField[] = Object.entries(properties).flatMap(([key, value]) => {
      const p = obj(value);
      if (!p) return [];
      const type = str(p.type);
      const choices = Array.isArray(p.enum) ? p.enum.filter((e): e is string => typeof e === "string") : undefined;
      return [
        {
          id: key,
          label: str(p.title) ?? key,
          ...(str(p.description) ? { description: str(p.description)! } : {}),
          type: choices ? "choice" : type === "integer" || type === "number" || type === "boolean" ? type : "string",
          ...(required.includes(key) ? { required: true } : {}),
          ...(choices ? { choices: choices.map((c) => ({ value: c })) } : {}),
          ...(num(p.minimum) !== undefined ? { min: num(p.minimum)! } : num(p.minLength) !== undefined ? { min: num(p.minLength)! } : {}),
          ...(num(p.maximum) !== undefined ? { max: num(p.maximum)! } : num(p.maxLength) !== undefined ? { max: num(p.maxLength)! } : {}),
        } as FormField,
      ];
    });
    const server = str(payload.mcp_server_name) ?? "an MCP server";
    const call = [...this.#tools.values()].reverse().find((t) => mcpName(t.name)?.server === server && (t.status === "running" || t.status === "pending"));
    const turn = call?.turn ?? this.#toolTurn(str(payload.prompt_id), record, at);
    const interaction: Interaction = {
      id: `form-${record.seq}`,
      occurrence: "",
      rev: 1,
      turn,
      kind: "form",
      title: `${server} asks for input`,
      prompt: str(payload.message) ?? `${server} asks for input`,
      ...(call ? { tool_call: call.id } : {}),
      options: [],
      fields,
      state: "pending",
      answerable: [],
      created_at: at,
      source: this.#core.source(record),
    };
    // Shown with the call that asked, once that call is.
    if (call?.heldUntil !== undefined) call.waiting.push(interaction);
    else this.#core.openInteraction(interaction, record.seq);
  }

  #elicitationResult(payload: JsonObject, at: string): void {
    const server = str(payload.mcp_server_name);
    const waiting = [...this.#tools.values()].flatMap((t) => t.waiting.map((i) => ({ tool: t, interaction: i })));
    const open = [...this.#core.openInteractions(), ...waiting.map((w) => w.interaction)].filter((i) => i.kind === "form" && (server === undefined || i.title.startsWith(server)));
    const interaction = open.at(-1);
    if (!interaction) return;
    // A client's answer: the bridge's record of it settles the form.
    if (this.#core.holdWhileAnswering(interaction.id, () => this.#elicitationResult(payload, at))) return;
    const holder = waiting.find((w) => w.interaction.id === interaction.id)?.tool;
    const action = str(payload.action);
    const values = obj(payload.content);
    const outcome = action === "accept" ? "answered" : action === "decline" ? "denied" : "cancelled";
    const ext = this.#ledger.answerExt(interaction.id);
    const settled: Interaction = {
      ...interaction,
      state: outcome === "cancelled" ? "cancelled" : "resolved",
      resolution: { outcome, ...(values && outcome === "answered" ? { values } : {}), by: { route: "terminal" }, at, ...(ext ? { ext } : {}) },
    };
    if (holder) holder.waiting = holder.waiting.map((i) => (i.id === settled.id ? settled : i));
    else this.#core.updateInteraction(settled);
  }

  // ------------------------------------------------------------------ turn ends

  #stop(payload: JsonObject, at: string): void {
    this.#releasePromptIfAny();
    if (Array.isArray(payload.background_tasks)) {
      const tasks = payload.background_tasks.filter(isJsonObject);
      for (const task of tasks) taskSnapshot(this.#core.work, task, at);
      this.#core.work.order(tasks.map((task) => str(task.id) ?? ""));
    }
    if (this.#tracker.current) this.#endTurn(at, "completed", "hook", { stop_reason: "end_turn" });
    else this.#idle("hook");
  }

  /** The hook, transcript and OSC report can arrive in any order, even after the first one ended the turn. */
  #reportApiError(record: RawRecord, at: string, data: JsonObject, text: string | undefined, turn?: string): void {
    turn ??= (this.#core.state.error ? this.#order.at(-1) : undefined) ?? this.#turnFor(record, at);
    const turnError = this.#rec(turn)?.turn.error;
    const transient = record.channel === "transcript" && data.apiErrorIsTransient === true;
    if (transient && turnError) return;
    const id = `error-${turn}`;
    const known = this.#core.items.get(id);
    // Until the agent stops, only the item carries the explanation for a retry.
    const priorBody = known && knownItemBody(known.body);
    const error = apiError(data, text, turnError ?? (priorBody?.type === "error" ? priorBody : undefined));
    const body: ItemBody = { type: "error", ...error, ...(transient && { ends_turn: false }) };
    if (!jsonEqual(known?.body, body) || (record.channel === "transcript" && known?.source.channel !== "transcript")) {
      const source = this.#core.source(record, [...(known?.source.records ?? []), record.seq]);
      if (known?.source.channel === "transcript") source.channel = "transcript";
      this.#core.put(this.#core.newItem(id, turn, { kind: "system" }, body, error.message, record, known?.created_at ?? at, { source }));
    }
    if (transient) return;

    const fields = { stop_reason: "error", error };
    if (this.#tracker.current?.id === turn) {
      this.#doneAt = undefined;
      return this.#endTurn(at, "failed", record.channel, fields);
    }
    this.#updateTurn(turn, { status: "failed", ...fields });
    // Late evidence for an earlier turn must not stop a new prompt.
    if (this.#order.at(-1) !== turn || this.#pending) return;
    this.#idle(record.channel === "hook" ? "hook" : (this.#core.state.evidence ?? record.channel), error);
  }

  // ------------------------------------------------------------------ session record lines

  #transcript(record: RawRecord): void {
    // A large output saved next to the session record, read in pieces.
    if (record.label?.startsWith("attachment:")) return this.#savedOutput(record, record.label.slice("attachment:".length));
    const text = rawRecordText(record);
    if (text === undefined) return;
    let line: JsonObject;
    try {
      const parsed = JSON.parse(text) as JsonValue;
      if (!isJsonObject(parsed)) return;
      line = parsed;
    } catch {
      this.#core.out.diagnostics.push({ code: "decode_failed", severity: "warning", message: `record ${record.seq} is not JSON`, data: { raw_seq: record.seq } });
      return;
    }
    const type = str(line.type) ?? "";
    if (!(type in LINE_TYPES)) {
      this.#core.out.diagnostics.push({ code: "record_unknown", severity: "info", message: `unknown record type ${type}`, data: { raw_seq: record.seq, type } });
      return;
    }
    const path = record.file?.path;
    const at = str(line.timestamp) ?? record.observed_at ?? EPOCH;
    const fileAgent = subagentFileId(path);
    const sidechain = fileAgent !== undefined || line.isSidechain === true;
    if (!sidechain) this.#learnMainFile(path);
    const uuid = str(line.uuid);
    if (uuid !== undefined && this.#inherited.has(uuid)) {
      // The native skill list describes the current session even when it arrives in the copied prefix.
      const attachment = obj(line.attachment);
      if (line.type === "attachment" && attachment?.type === "skill_listing") this.#skillListing(attachment);
      return;
    }
    // A sub-agent's record file: its lines wait until its call is known.
    if (sidechain) {
      const agent = str(line.agentId) ?? fileAgent;
      if (agent === undefined) return;
      const rec = this.#agents.get(agent) ?? { buffered: [] };
      this.#agents.set(agent, rec);
      if (!rec.call) {
        rec.buffered.push(record);
        return;
      }
      return this.#sidechainLine(record, line, agent, at);
    }
    if (str(line.cwd) !== undefined) this.#learnScope(str(line.cwd), path);
    switch (type) {
      case "user":
        return this.#userLine(record, line, at);
      case "assistant":
        return this.#assistantLine(record, line, at);
      case "system":
        return this.#systemLine(record, line, at);
      case "attachment":
        return this.#attachmentLine(record, line, at);
      case "queue-operation":
        return this.#queueLine(line, at);
      case "permission-mode":
        if (str(line.permissionMode) !== undefined) this.#configure({ mode: str(line.permissionMode)! });
        return;
      case "ai-title":
      case "custom-title": {
        const title = str(line.aiTitle) ?? str(line.customTitle) ?? str(line.title);
        if (title !== undefined && title !== this.#title) {
          this.#title = title;
          this.#core.emit({ type: "session_updated", patch: { title, title_source: "agent" } });
        }
        return;
      }
      default:
        return;
    }
  }

  /**
   * The turn of a line: its parent's, else the running turn, else the last
   * one (a line written after the turn's end was reported), else a new one.
   */
  #lineTurn(record: RawRecord, line: JsonObject, at: string): string {
    const parent = str(line.parentUuid) ?? str(line.logicalParentUuid);
    const known = parent === undefined ? undefined : this.#lines.get(parent);
    const last = this.#order.at(-1);
    const turn = known && this.#turns.has(known.turn) ? known.turn : (this.#tracker.current?.id ?? (this.#pending === undefined && last !== undefined ? last : this.#turnFor(record, at)));
    const uuid = str(line.uuid);
    if (uuid !== undefined) this.#lines.set(uuid, { turn, file: record.file?.path ?? "" });
    return turn;
  }

  /** Remembers the turn of a line that shows nothing (its parent's, or the running one), without starting one. */
  #noteLine(record: RawRecord, line: JsonObject): void {
    const uuid = str(line.uuid);
    if (uuid === undefined) return;
    const parent = str(line.parentUuid) ?? str(line.logicalParentUuid);
    const known = parent === undefined ? undefined : this.#lines.get(parent);
    const turn = known && this.#turns.has(known.turn) ? known.turn : this.#tracker.current?.id;
    if (turn !== undefined) this.#lines.set(uuid, { turn, file: record.file?.path ?? "" });
  }

  #userLine(record: RawRecord, line: JsonObject, at: string): void {
    const parsed = userLine(line);
    switch (parsed.kind) {
      case "prompt":
      case "command":
        return this.#promptLine(record, line, parsed, at);
      case "command_output": {
        const turn = this.#lineTurn(record, line, at);
        this.#commandOutput(record, str(line.uuid) ?? `r${record.seq}`, parsed.text, turn, at);
        return;
      }
      case "interrupt": {
        const turn = this.#lineTurn(record, line, at);
        const rec = this.#rec(turn);
        if (rec) rec.interrupted = true;
        if (this.#tracker.current?.id === turn) this.#endTurn(at, "interrupted", "transcript", { stop_reason: "cancelled" });
        else this.#settleTools(turn, true, at);
        return;
      }
      case "tool_result": {
        this.#noteLine(record, line);
        for (const block of parsed.results) this.#toolResultLine(record, line, block, parsed.texts, at);
        return;
      }
      default:
        this.#noteLine(record, line);
        return;
    }
  }

  #commandOutput(record: RawRecord, id: string, text: string, turn: string, at: string): void {
    if (text !== "") this.#core.put(this.#core.newItem(id, turn, { kind: "system" }, { type: "notice", level: "info", name: "command_output", text } as ItemBody, text, record, at));
    // A model or effort set in place says so: `Set model to … with low effort`, `Set effort level to low …`.
    const effort = new RegExp(`\\bwith \`?(${EFFORT_ALTERNATION})\`? effort\\b`).exec(text)?.[1] ?? new RegExp(`^Set effort level to (${EFFORT_ALTERNATION})\\b`).exec(text)?.[1];
    if (effort) this.#configure({ effort });
    const rec = this.#rec(turn);
    if (rec?.command && this.#tracker.current?.id === turn) this.#endTurn(at, "completed", "transcript", { stop_reason: "end_turn" });
  }

  #assistantLine(record: RawRecord, line: JsonObject, at: string): void {
    const turn = this.#lineTurn(record, line, at);
    const message = obj(line.message);
    const uuid = str(line.uuid) ?? `r${record.seq}`;
    const content = message?.content;
    const blocks = Array.isArray(content) ? content.filter(isJsonObject) : typeof content === "string" ? [{ type: "text", text: content } as JsonObject] : [];
    const stop = str(message?.stop_reason);
    const phase = stop === "tool_use" ? "commentary" : stop === "end_turn" ? "final" : undefined;
    // Usage, context and settings come from the main agent's messages.
    const usage = obj(message?.usage);
    const messageId = str(message?.id);
    const rec = this.#rec(turn);
    if (usage && messageId !== undefined && rec) rec.usage.set(messageId, usage);
    if (usage) {
      const used = (num(usage.input_tokens) ?? 0) + (num(usage.cache_creation_input_tokens) ?? 0) + (num(usage.cache_read_input_tokens) ?? 0) + (num(usage.output_tokens) ?? 0);
      if (used > 0) this.#reportContext(rec?.prompt, { used_tokens: used, source: "agent", updated_at: at });
    }
    const model = str(message?.model);
    const effort = str(line.effort);
    this.#configure({ ...(model && model !== "<synthetic>" ? { model } : {}), ...(effort ? { effort } : {}) });
    if (line.isApiErrorMessage === true) {
      const text = blocks.map((b) => str(b.text) ?? "").join("\n");
      return this.#reportApiError(record, at, line, text, turn);
    }
    blocks.forEach((block, index) => {
      const id = index === 0 ? uuid : `${uuid}#${index}`;
      this.#assistantBlock(record, block, id, turn, { kind: "agent" }, undefined, phase, usage, at);
    });
  }

  #assistantBlock(
    record: RawRecord,
    block: JsonObject,
    id: string,
    turn: string,
    actor: Actor,
    parent: string | undefined,
    phase: string | undefined,
    usage: JsonObject | undefined,
    at: string,
  ): void {
    const extra = parent ? { parent } : {};
    switch (block.type) {
      case "text": {
        const text = str(block.text) ?? "";
        if (text === "") return;
        this.#core.put(this.#core.newItem(id, turn, actor, { type: "agent_message", text, ...(phase ? { phase } : {}) } as ItemBody, text, record, at, extra));
        return;
      }
      case "thinking":
      case "redacted_thinking": {
        const text = str(block.thinking) ?? "";
        // A progress note to the user comes as a thinking block too; only its signature tells. The usage counts the real thinking.
        const note = signatureKind(str(block.signature) ?? "") === "narration" ? text.trimEnd() : "";
        if (note !== "") {
          this.#core.put(this.#core.newItem(id, turn, actor, { type: "reasoning", text: note, summary: true }, note, record, at, extra));
          return;
        }
        const tokens = num(obj(usage?.output_tokens_details)?.thinking_tokens);
        const body = { type: "reasoning", ...(text === "" ? { redacted: true } : { text }), summary: false, ...(tokens ? { tokens } : {}) } as ItemBody;
        this.#core.put(this.#core.newItem(id, turn, actor, body, text === "" ? "Thinking" : text, record, at, extra));
        return;
      }
      case "tool_use":
        this.#toolUseLine(record, block, turn, actor, parent, at);
        return;
      default:
        return;
    }
  }

  /** A line of a sub-agent's record file. */
  #sidechainLine(record: RawRecord, line: JsonObject, agent: string, at: string): void {
    const place = this.#agentPlace(agent);
    const turn = place.turn;
    if (turn === undefined) return;
    const actor = this.#toolActor(agent);
    const uuid = str(line.uuid) ?? `r${record.seq}`;
    const attachment = obj(line.attachment);
    const queued = attachment?.type === "queued_command" && obj(attachment.origin)?.kind === "human" ? queuedPrompt(attachment.prompt) : undefined;
    const direct =
      line.type === "user" ? /^The user sent a new message while you were working:\n([\s\S]+?)\n\nThis is how Claude Code surfaces/.exec(str(obj(line.message)?.content) ?? "")?.[1] : undefined;
    const prompt = queued ?? (direct ? { text: direct } : undefined);
    if (prompt && place.parent) {
      const body = this.#userBody(record, prompt, "terminal", queued ? "queued" : "prompt", undefined);
      this.#core.put(this.#core.newItem(uuid, turn, { kind: "user" }, body, body.text, record, at, { parent: place.parent }));
      return;
    }
    if (line.type === "assistant") {
      const message = obj(line.message);
      const content = message?.content;
      const blocks = Array.isArray(content) ? content.filter(isJsonObject) : [];
      const stop = str(message?.stop_reason);
      const phase = stop === "tool_use" ? "commentary" : stop === "end_turn" ? "final" : undefined;
      blocks.forEach((block, index) => {
        this.#assistantBlock(record, block, index === 0 ? uuid : `${uuid}#${index}`, turn, actor, place.parent, phase, obj(message?.usage), at);
      });
      return;
    }
    if (line.type === "user") {
      const parsed = userLine(line);
      if (parsed.kind === "tool_result") for (const block of parsed.results) this.#toolResultLine(record, line, block, parsed.texts, at);
    }
  }

  #systemLine(record: RawRecord, line: JsonObject, at: string): void {
    const subtype = str(line.subtype) ?? "";
    if (!(subtype in SYSTEM_SUBTYPES)) {
      this.#core.out.diagnostics.push({ code: "record_unknown", severity: "info", message: `unknown system record ${subtype}`, data: { raw_seq: record.seq, subtype } });
      this.#noteLine(record, line);
      return;
    }
    const uuid = str(line.uuid) ?? `r${record.seq}`;
    switch (subtype) {
      case "turn_duration": {
        const turn = this.#lineTurn(record, line, at);
        const rec = this.#rec(turn);
        if (!rec) return;
        const duration = num(line.durationMs);
        if (this.#tracker.current?.id === turn) {
          this.#endTurn(at, rec.interrupted ? "interrupted" : "completed", "transcript", {
            stop_reason: rec.interrupted ? "cancelled" : "end_turn",
            ...(duration === undefined ? {} : { duration_ms: duration }),
          });
        } else this.#updateTurn(turn, { ...(duration === undefined ? {} : { duration_ms: duration }), ...this.#usageOf(turn) });
        return;
      }
      case "compact_boundary": {
        // A manual compaction shows under the `/compact` a hook announced.
        this.#releasePromptIfAny();
        const running = this.#tracker.current?.id;
        const turn = running ?? this.#lineTurn(record, line, at);
        if (running !== undefined && str(line.uuid) !== undefined) this.#lines.set(str(line.uuid)!, { turn, file: record.file?.path ?? "" });
        const meta = obj(line.compactMetadata);
        const trigger = str(meta?.trigger) === "manual" ? "manual" : "auto";
        const before = num(meta?.preTokens);
        const after = num(meta?.postTokens);
        const body = { type: "compaction", trigger, ...(before === undefined ? {} : { tokens_before: before }), ...(after === undefined ? {} : { tokens_after: after }) } as ItemBody;
        this.#core.put(this.#core.newItem(uuid, turn, { kind: "system" }, body, "Context compacted", record, at));
        return this.#finishCompaction("transcript");
      }
      case "local_command": {
        const content = str(line.content) ?? "";
        const parsed = localCommand(content);
        // Opening a task view is navigation, including when typing to a child.
        if ((parsed.kind === "command" && parsed.name === "tasks") || obj(line.commandRun)?.command === "tasks") return this.#noteLine(record, line);
        if (parsed.kind === "command") return this.#promptLine(record, line, parsed, at);
        const turn = this.#lineTurn(record, line, at);
        const launch = this.#forkedSkill(content);
        if (launch) this.#skillLaunched(record, launch, turn, at);
        if (parsed.kind === "command_output") this.#commandOutput(record, uuid, parsed.text, turn, at);
        return;
      }
      case "informational": {
        const turn = this.#lineTurn(record, line, at);
        const text = str(line.content) ?? "";
        if (text !== "")
          this.#core.put(
            this.#core.newItem(uuid, turn, { kind: "system" }, { type: "notice", level: line.level === "warning" ? "warning" : "info", name: "informational", text } as ItemBody, text, record, at),
          );
        return;
      }
      case "api_error": {
        const turn = this.#lineTurn(record, line, at);
        const error = obj(line.error);
        const message = str(error?.message) ?? str(line.content) ?? "API error";
        this.#core.put(this.#core.newItem(uuid, turn, { kind: "system" }, { type: "error", name: "api_error", message, retryable: true, ends_turn: false } as ItemBody, message, record, at));
        return;
      }
      case "stop_hook_summary": {
        const errors = Array.isArray(line.hookErrors) ? line.hookErrors.filter((e): e is string => typeof e === "string") : [];
        if (errors.length === 0) return this.#noteLine(record, line);
        const turn = this.#lineTurn(record, line, at);
        errors.forEach((text, index) => {
          this.#core.put(this.#core.newItem(`${uuid}#${index}`, turn, { kind: "system" }, { type: "notice", level: "warning", name: "hook_error", text } as ItemBody, text, record, at));
        });
        return;
      }
      default:
        this.#noteLine(record, line);
        return;
    }
  }

  /** A skill forked into a sub-agent by a slash command (`/review` runs one). */
  #forkedSkill(content: string): { agent: string; skill?: string; description?: string } | undefined {
    const body = tagged(content, "forked-skill-launch");
    if (body === undefined) return undefined;
    try {
      const value = JSON.parse(body) as JsonValue;
      const o = obj(value);
      const agent = str(o?.agentId);
      return agent === undefined ? undefined : { agent, ...(str(o?.skillName) ? { skill: str(o?.skillName)! } : {}), ...(str(o?.description) ? { description: str(o?.description)! } : {}) };
    } catch {
      return undefined;
    }
  }

  /** The sub-agent of a forked skill: shown as a sub-agent call of its own (the record names no tool call). */
  #skillLaunched(record: RawRecord, launch: { agent: string; skill?: string; description?: string }, turn: string, at: string): void {
    const id = `agent-${launch.agent}`;
    if (this.#tools.has(id)) return;
    const rec = this.#agents.get(launch.agent) ?? { buffered: [] };
    rec.skill = launch.skill ?? "skill";
    this.#agents.set(launch.agent, rec);
    const tool = this.#newTool(
      id,
      launch.skill ?? "skill",
      { ...(launch.skill ? { skill: launch.skill } : {}), ...(launch.description ? { description: launch.description } : {}) },
      turn,
      { kind: "agent" },
      "transcript",
      [record.seq],
      at,
      {
        kind: "task",
        subagent: { id: launch.agent, name: launch.description, type: rec.type, status: "running" },
        background: true,
      },
    );
    this.#tools.set(id, tool);
    this.#trackChild(tool, launch.agent);
    this.#showTool(tool);
    this.#mapAgent(launch.agent, id);
  }

  #attachmentLine(record: RawRecord, line: JsonObject, at: string): void {
    const attachment = obj(line.attachment) ?? {};
    const type = str(attachment.type) ?? "";
    if (!(type in ATTACHMENT_TYPES)) {
      this.#noteLine(record, line);
      return;
    }
    switch (type) {
      case "queued_command":
        return this.#steered(record, line, attachment, at);
      case "goal_status": {
        const condition = str(attachment.condition);
        if (condition === undefined) return;
        const met = attachment.met === true;
        this.#setGoal({ key: "goal", label: "Goal", text: condition, status: met ? "completed" : "active", updated_at: at });
        if (met) {
          const turn = this.#lineTurn(record, line, at);
          const reason = str(attachment.reason);
          this.#core.put(
            this.#core.newItem(
              str(line.uuid) ?? `r${record.seq}`,
              turn,
              { kind: "system" },
              { type: "card", kind: "goal", title: "Goal achieved", text: condition, data: { condition, met, ...(reason ? { reason } : {}) } } as ItemBody,
              `Goal achieved: ${condition}`,
              record,
              at,
            ),
          );
        } else this.#noteLine(record, line);
        return;
      }
      case "skill_listing":
        this.#noteLine(record, line);
        return this.#skillListing(attachment);
      case "hook_non_blocking_error": {
        const turn = this.#lineTurn(record, line, at);
        const text = str(attachment.stderr) ?? str(attachment.content) ?? `${str(attachment.hookName) ?? "A hook"} failed`;
        this.#core.put(this.#core.newItem(str(line.uuid) ?? `r${record.seq}`, turn, { kind: "system" }, { type: "notice", level: "warning", name: "hook_error", text } as ItemBody, text, record, at));
        return;
      }
      default:
        this.#noteLine(record, line);
        return;
    }
  }

  #skillListing(attachment: JsonObject): void {
    const names = Array.isArray(attachment.names) ? attachment.names.filter((n): n is string => typeof n === "string") : [];
    const next = [...new Set([...this.#skills, ...names])];
    if (next.length !== this.#skills.length) {
      this.#skills = next;
      this.#core.emit({ type: "session_updated", patch: { commands: next.map((name) => ({ name, source: "skill" }) as SlashCommand) } });
    }
  }

  #setGoal(goal: AgentExtra | undefined): void {
    if (jsonEqual(goal, this.#goal)) return;
    const had = this.#goal !== undefined;
    this.#goal = goal;
    this.#core.emit({ type: "session_updated", patch: { extras: goal ? [goal] : null, ...(had !== (goal !== undefined) ? { actions: agentActions(goal !== undefined) } : {}) } });
  }

  /** A prompt taken into the running turn at a tool boundary. */
  #steered(record: RawRecord, line: JsonObject, attachment: JsonObject, at: string): void {
    const turn = this.#lineTurn(record, line, at);
    const prompt = queuedPrompt(attachment.prompt);
    if (!prompt) return;
    const { text } = prompt;
    const notification = taskNotification(text);
    const want = sameText(text);
    const typedAt = this.#typed.findIndex((t) => sameText(t) === want);
    if (typedAt >= 0) this.#typed.splice(typedAt, 1);
    const id = str(attachment.source_uuid) ?? str(line.uuid) ?? `r${record.seq}`;
    if (notification) return this.#notified(record, notification, turn, at, id);
    const matched = this.#ledger.userMessage(text);
    const body = this.#userBody(record, prompt, matched && !matched.terminal ? "client" : "terminal", "steer", matched?.input_id);
    this.#core.put(this.#core.newItem(id, turn, { kind: "user" }, body, body.text, record, at, { ...(matched?.ext && { ext: matched.ext }) }));
  }

  /** A task notification: a background task or sub-agent ended; a review skill's result becomes a card. */
  #notified(record: RawRecord, notification: ReturnType<typeof taskNotification> & object, turn: string, at: string, id: string, announced = record.seq): void {
    const source = originOf(this.#core.work, notification, id);
    // The old delivery is visible even if a newer segment already started.
    const stale = source.agent !== undefined && this.#precedesResume(source.agent, announced);
    const { status, text, seq } = receive(this.#core.work, notification, at, stale);
    this.#core.put(this.#core.newItem(id, turn, { kind: "system" }, { type: "background_event", kind: source.kind, task: source.task, agent: source.agent, text, seq }, text, record, at));
    const agent = notification.task;
    if (!agent) return;
    if (status && source.agent && !stale) this.#subagentDone(agent, status, at, notification.result);
    const skill = this.#agents.get(agent)?.skill;
    if (skill !== undefined && /review/.test(skill) && notification.result !== undefined) {
      this.#core.put(
        this.#core.newItem(
          `review-${agent}`,
          turn,
          { kind: "agent" },
          { type: "card", kind: "review", title: notification.summary ?? "Review", text: notification.result, data: { skill, agent } } as ItemBody,
          notification.result,
          record,
          at,
        ),
      );
    }
  }

  #queueLine(line: JsonObject, at: string): void {
    const operation = str(line.operation);
    const content = str(line.content);
    if (operation === "enqueue" && content !== undefined) {
      this.#enqueued.push(content);
      const notification = taskNotification(content);
      if (notification) queuedTaskEnd(this.#core.work, notification, at);
      else {
        const taken = this.#ledger.taken(content);
        if (taken) this.#core.out.taken.push(taken.input_id);
      }
    } else if (operation === "dequeue") {
      const next = this.#enqueued.shift();
      if (next !== undefined && taskNotification(next) === undefined) this.#dequeued.push(next);
    } else if (operation === "remove" && content !== undefined) {
      const want = sameText(content);
      const index = this.#enqueued.findIndex((t) => sameText(t) === want);
      if (index >= 0) this.#enqueued.splice(index, 1);
    }
  }

  // ------------------------------------------------------------------ boundaries

  #flushBoundaryAfterPrompt(): void {
    if (this.#boundary && this.#tracker.current) this.#flushBoundary();
  }

  #flushBoundary(): void {
    const b = this.#boundary;
    if (!b) return;
    this.#boundary = undefined;
    const record: RawRecord = { seq: b.seq, channel: "hook", data: { text: "" } };
    const turn = this.#tracker.current?.id ?? this.#startTurn(`sys-${b.seq}`, b.at, { initiator: { kind: "system" } });
    const text = b.kind === "clear" ? "Context cleared" : "Another session resumed";
    this.#core.put(this.#core.newItem(`boundary-${b.native}`, turn, { kind: "system" }, { type: "boundary", kind: b.kind, native_id: b.native } as ItemBody, text, record, b.at));
  }

  // ------------------------------------------------------------------ OSC 7501 and the screen

  #osc(record: RawRecord): void {
    const text = rawRecordText(record) ?? "";
    const fields = new Map(text.split(":").map((part) => [part.slice(0, part.indexOf("=")), part.slice(part.indexOf("=") + 1)] as const));
    const state = fields.get("state") ?? record.label ?? "";
    const at = record.observed_at ?? EPOCH;
    const now = millisFromTimestamp(at);
    const quiet = this.#hookQuiet(now);
    // OSC has no prompt id. A report observed before the next prompt belongs to the previous turn.
    if (state === "error" && (!quiet || now < millisFromTimestamp(this.#pending?.at) || now < millisFromTimestamp(this.#tracker.current?.started_at))) return;
    const encoded = fields.get("msg");
    let message: string | undefined;
    if (encoded !== undefined) {
      try {
        const bytes = base64Decode(encoded);
        message = bytes === undefined ? undefined : utf8Decode(bytes);
      } catch {
        message = undefined;
      }
    }
    if ((state === "working" || state === "blocked") && message) this.#core.out.setStatus({ activity_detail: { text: shorten(message, 160), since: at } });
    else if (state !== "blocked") this.#core.out.setStatus({ activity_detail: null });
    if (!quiet) return;
    // No hooks (or silent ones): OSC 7501 says what the agent does.
    if (state === "working") {
      this.#doneAt = undefined;
      this.#working("osc");
    } else if (state === "error") {
      this.#reportApiError(record, at, {}, message);
    } else if (state === "done") this.#doneAt = now + DONE_QUIET_MS;
    else if (state === "idle") {
      this.#doneAt = undefined;
      // Claude Code can report idle before the trust dialog disappears or the client's answer is recorded.
      // Only that confirmation settles a standalone dialog. Idle still interrupts a running prompt.
      const trust = this.#core.screenDialogs.get("trust");
      if (trust && this.#isScreenTurn(this.#core.interaction(trust.interaction)?.turn)) return;
      if (this.#tracker.current) this.#endTurn(at, "interrupted", "osc", { stop_reason: "cancelled" });
      else this.#idle("osc");
    } else if (state === "blocked") {
      const kind = fields.get("kind");
      this.#core.setState({
        activity: "waiting",
        ...(kind === "question" ? { waiting_on: "question" } : { waiting_on: "permission" }),
        ...(this.#tracker.current ? { turn: this.#tracker.current.id } : {}),
        evidence: "osc",
      });
    }
  }

  #screen(record: RawRecord, state: JsonObject): void {
    const dialog = obj(state.dialog);
    const input = obj(state.input);
    const at = record.observed_at ?? EPOCH;
    this.#core.dialogShown = dialog !== undefined;
    // The mode and the effort the lines around the input box show (a picker's tentative choice does not count).
    const observed = obj(state.observed);
    if (input?.ready === true && observed) {
      const mode = str(observed.mode);
      const effort = str(observed.effort);
      if (mode !== undefined || effort !== undefined) this.#configure({ ...(mode ? { mode } : {}), ...(effort ? { effort } : {}) }, "screen");
    }
    // A suggested next prompt, only as far as the screen shows one.
    const suggestion = str(input?.suggestion);
    if (suggestion !== this.#suggestion?.text) {
      this.#suggestion = suggestion === undefined ? undefined : { id: `suggestion-${record.seq}`, text: suggestion };
      this.#core.out.setStatus({ suggestion: this.#suggestion ?? null });
    }
    const rule = str(dialog?.rule)?.replace(/@.*$/, "");
    // Dialogs a hook announces get their options from the screen.
    if (dialog && rule !== undefined) {
      const kind = str(dialog.kind) ?? "dialog";
      const options = this.#dialogOptions(dialog);
      const approval = kind === "permission" || kind === "plan_approval";
      if (approval || kind === "question" || kind === "form") {
        const open = this.#core
          .openInteractions()
          .filter((i) => i.kind === kind)
          .at(-1);
        if (approval && open && options.length > 0 && !jsonEqual(open.options, options)) this.#core.updateInteraction({ ...open, options });
        // A hook from before a restart cannot announce a request made while the bridge was away.
        if (open || (this.#hooksSeen && state.reattached !== true)) return;
      }
      const known = this.#core.screenDialogs.get(rule);
      if (known) {
        known.selected = str(dialog.selected) ?? known.selected;
        const interaction = this.#core.interaction(known.interaction);
        if (interaction && options.length > 0 && !jsonEqual(interaction.options, options)) this.#core.updateInteraction({ ...interaction, options });
        return;
      }
      const turn = this.#tracker.current?.id ?? this.#startTurn(`screen-${record.seq}`, at, { initiator: { kind: "system" } });
      const id = `${rule}-${record.seq}`;
      const prompt = str(dialog.prompt) ?? str(dialog.title) ?? "A dialog waits for an answer";
      const questions = kind === "question" ? DialogSchema.shape.questions.safeParse(dialog.questions).data : undefined;
      this.#core.screenDialogs.set(rule, { interaction: id, ...(str(dialog.selected) ? { selected: str(dialog.selected)! } : {}) });
      this.#core.openInteraction(
        {
          id,
          occurrence: "",
          rev: 1,
          turn,
          kind: kind as Interaction["kind"],
          title: str(dialog.title) ?? prompt,
          prompt,
          options,
          ...(questions ? { questions } : {}),
          state: "pending",
          answerable: [],
          created_at: at,
          source: this.#core.source(record),
        },
        record.seq,
      );
      return;
    }
    // Dialogs read from the screen end when they leave it (a client's answer is settled by the bridge's record of it).
    for (const known of this.#core.screenDialogsGone()) this.#screenDialogGone(known, at);
  }

  #isScreenTurn(id: string | undefined): boolean {
    const turn = this.#tracker.current;
    return turn?.initiator.kind === "system" && turn.id === id && turn.id.startsWith("screen-");
  }

  /** A dialog read from the screen left it: answered at the terminal, with the option last selected. */
  #screenDialogGone(known: ScreenDialogRef, at: string): void {
    const interaction = this.#core.interaction(known.interaction);
    if (!interaction || !interactionOpen(interaction.state)) return;
    const ext = this.#ledger.answerExt(interaction.id);
    this.#core.updateInteraction({
      ...interaction,
      state: "resolved",
      resolution: { outcome: "answered", ...(known.selected ? { option: known.selected } : {}), by: { route: "terminal" }, at, ...(ext ? { ext } : {}) },
    });
    if (this.#isScreenTurn(interaction.turn)) this.#endTurn(at, "completed", "screen");
  }

  #dialogOptions(dialog: JsonObject): InteractionOption[] {
    const options = Array.isArray(dialog.options) ? dialog.options.filter(isJsonObject) : [];
    const plan = dialog.kind === "plan_approval";
    return options.map((o) => ({
      id: str(o.id) ?? optionId(str(o.label) ?? ""),
      label: str(o.label) ?? "",
      kind: (str(o.kind) ?? "other") as InteractionOption["kind"],
      ...(o.persists === true ? { persists: true } : {}),
      ...(o.requires_text === true ? { requires_text: true } : {}),
      ...(str(o.next_mode) ? { next_mode: str(o.next_mode)! } : {}),
      ...(str(o.description) ? { description: str(o.description)! } : {}),
      // A plan's approving options name the mode that follows; the other one takes what to change.
      ...(plan ? planOptionFields(str(o.label) ?? "", str(o.kind)) : {}),
    }));
  }
}
