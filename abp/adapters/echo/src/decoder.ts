import { bounded, type DecodeOutput, type Decoder, InputLedger, recordObject, sourceOf, TurnTracker } from "@agent-bridge/adapter";
import {
  type AgentAction,
  type Attachment,
  type ConfigOption,
  type Event,
  type Interaction,
  type InteractionOption,
  type Item,
  type ItemBody,
  isJsonObject,
  type JsonObject,
  type JsonValue,
  type RawRecord,
  type SessionState,
  type SlashCommand,
  type ToolContent,
} from "@agent-bridge/protocol";

/** Version of the echo decoder, stamped into item sources. */
export const DECODER_VERSION = "2.1.1";

/** Settings echo reports at session start. */
export const ECHO_CONFIG: ConfigOption[] = [
  {
    id: "model",
    category: "model",
    label: "Model",
    value: "echo-1",
    value_source: "reported",
    choices: [{ value: "echo-1" }, { value: "echo-2" }],
    settable: true,
    applies: "now",
  },
];

/** Slash commands built into echo (its `CommandSource.builtin`). */
export const ECHO_COMMANDS: SlashCommand[] = [
  { name: "compact", description: "Compact the context", source: "builtin" },
  { name: "model", description: "Pick a model", source: "builtin", interactive: true },
];

/** Agent actions echo offers. */
export const ECHO_ACTIONS: AgentAction[] = [{ id: "compact", kind: "compact", label: "Compact", available: true }];

const PERMISSION_OPTIONS: InteractionOption[] = [
  { id: "allow", label: "Allow", kind: "allow_once" },
  { id: "always", label: "Always allow", kind: "allow_always", persists: true },
  { id: "deny", label: "Deny", kind: "deny" },
];

/** Attachments echo recorded with a prompt, as references into the raw record (`raw:<raw_seq>:<index>`). */
function attachmentsOf(record: RawRecord, value: JsonValue | undefined): Attachment[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((a, index) => {
    if (!isJsonObject(a)) return [];
    const kind = a.kind === "image" ? "image" : "file";
    return [{ kind, ...(typeof a.name === "string" ? { name: a.name } : {}), ...(typeof a.mime === "string" ? { mime: a.mime } : {}), ref: `raw:${record.seq}:${index}` } as Attachment];
  });
}

/**
 * The echo decoder. Echo's native data:
 *
 * - hooks (`hook`, label = event): `SessionStart {title?, source?}`,
 *   `UserPromptSubmit {prompt, attachments?: [{kind, name?, mime?}]}`,
 *   `PermissionRequest {id?, tool, input?}`, `Stop {interrupted?}`,
 *   `SessionEnd`;
 * - record lines (`transcript`), JSON with `type`: `session {id, cwd?,
 *   title?, created_at?}` (the header line of a file, read when importing),
 *   `agent {id, text, final?}`, `agent_delta {id, append}`, `tool_call {id,
 *   name, kind?, title?, input?}`, `tool_result {id, status?, output?,
 *   truncated?}`, `todo {entries}`, `question {id, questions}`, `form {id,
 *   title, fields}`, `answer {interaction, option?, answers?, values?}`
 *   (answered at the terminal), `error {name, message}`, `compaction`,
 *   `rewind {to}`, `card {kind, text}`, `context {used, window}`, `config
 *   {id, value}`, `status {text?}`, `title {text}`, `queued {text}` (echo
 *   took input typed while it works, before it records it), `skill {name,
 *   description?}` (a skill it found: a slash command), `history {turns:
 *   [{prompt, reply}]}` (a fork's file starts with the conversation it
 *   continues, as ended turns);
 * - OSC 7501 (`osc`, label = state): activity when no hook says otherwise;
 * - `input` records: the bridge's own inputs, matched to user messages
 *   (the text as typed, file references and attachment paths included).
 */
export function echoDecoder(name: string): Decoder {
  const ctx = { name };
  const turns = new TurnTracker("t");
  const ledger = new InputLedger();
  const skills: SlashCommand[] = [];
  const toolCalls = new Map<string, Item>();
  const agentTexts = new Map<string, Item>();
  const interactions = new Map<string, Interaction>();
  const turnIds: string[] = [];
  /** The turn the last Stop hook ended, until the next prompt or turn. */
  let stopped: string | undefined;
  let state: Omit<SessionState, "presence" | "since" | "fresh"> = { activity: "idle" };
  let hookSeen = false;

  const at = (record: RawRecord) => record.observed_at ?? "1970-01-01T00:00:00.000Z";
  const setState = (next: Omit<SessionState, "presence" | "since" | "fresh">): Event => {
    state = next;
    return { type: "session_updated", patch: { state: { ...next, presence: "live", since: "", fresh: true } as SessionState } };
  };
  const item = (record: RawRecord, id: string, turn: string, actor: Item["actor"], body: ItemBody, fallback: string, extra: Partial<Item> = {}): Item => ({
    id,
    turn,
    pos: 0,
    rev: 1,
    actor,
    created_at: at(record),
    final: true,
    fallback,
    body,
    source: sourceOf(ctx, DECODER_VERSION, record),
    ...extra,
  });
  const ensureTurn = (record: RawRecord): { turn: string; events: Event[] } => {
    const { turn, events } = turns.ensure(at(record));
    if (events.length > 0) {
      turnIds.push(turn.id);
      stopped = undefined;
      events.push(setState({ activity: "working", turn: turn.id, evidence: "transcript" }));
    }
    return { turn: turn.id, events };
  };
  /**
   * The turn of an answer line (a message, a tool call or its result). Echo
   * writes a turn's answer before its Stop hook, but the bridge reads the
   * record file when the hook arrives, so the hook may be decoded first: a
   * line that comes while no turn runs belongs to the turn that Stop ended,
   * until the next prompt. Only without such a turn does a line start one.
   */
  const answerTurn = (record: RawRecord): { turn: string; events: Event[] } =>
    !turns.current && stopped !== undefined && turnIds.includes(stopped) ? { turn: stopped, events: [] } : ensureTurn(record);

  const startTurn = (record: RawRecord, prompt: string, attachments: Attachment[] = []): Event[] => {
    stopped = undefined;
    const matched = ledger.userMessage(prompt);
    const running = turns.current;
    const attached = attachments.length > 0 ? { attachments } : {};
    if (running) {
      // Typed while working: steering into the running turn.
      const message = item(
        record,
        `u${record.seq}`,
        running.id,
        { kind: "user" },
        { type: "user_message", text: prompt, delivery: "steer", origin: matched ? "client" : "terminal", ...(matched ? { input_id: matched.input_id } : {}), ...attached },
        prompt,
        matched?.ext ? { ext: matched.ext } : {},
      );
      return [{ type: "item_added", item: message }];
    }
    const events = turns.start(at(record), { ...(matched ? { input: matched.input_id } : {}), ...(matched?.ext ? { ext: matched.ext } : {}) });
    const turn = turns.current!;
    turnIds.push(turn.id);
    events.push(setState({ activity: "working", turn: turn.id, evidence: "hook" }));
    const message = item(
      record,
      `u${record.seq}`,
      turn.id,
      { kind: "user" },
      { type: "user_message", text: prompt, delivery: "prompt", origin: matched ? "client" : "terminal", ...(matched ? { input_id: matched.input_id } : {}), ...attached },
      prompt,
      matched?.ext ? { ext: matched.ext } : {},
    );
    events.push({ type: "item_added", item: message });
    return events;
  };

  const endTurn = (record: RawRecord, interrupted: boolean): Event[] => {
    const events: Event[] = [];
    // Calls without a result are over now: cancelled when interrupted, else unknown.
    for (const [id, call] of toolCalls) {
      if (call.final) continue;
      const updated = { ...call, final: true, body: { ...(call.body as JsonObject), status: interrupted ? "cancelled" : "unknown" } as ItemBody };
      toolCalls.set(id, updated);
      events.push({ type: "item_updated", item: updated });
    }
    events.push(...turns.end(at(record), interrupted ? "interrupted" : "completed", interrupted ? { stop_reason: "cancelled" } : { stop_reason: "end_turn" }));
    events.push(setState({ activity: "idle", evidence: "hook" }));
    return events;
  };

  const openInteraction = (record: RawRecord, interaction: Omit<Interaction, "occurrence" | "rev" | "created_at" | "source" | "answerable" | "state">): Event[] => {
    const full: Interaction = { ...interaction, occurrence: "", rev: 1, state: "pending", answerable: [], created_at: at(record), source: sourceOf(ctx, DECODER_VERSION, record) };
    interactions.set(full.id, full);
    return [
      { type: "interaction_opened", interaction: full },
      { type: "item_added", item: item(record, `i-${full.id}`, full.turn, { kind: "system" }, { type: "interaction", interaction: full.id }, full.prompt) },
      setState({ ...state, activity: "waiting", waiting_on: full.kind, evidence: "hook" }),
    ];
  };

  const decodeHook = (record: RawRecord, value: JsonObject): Event[] => {
    hookSeen = true;
    switch (record.label) {
      case "SessionStart": {
        const events: Event[] = [
          {
            type: "session_updated",
            patch: {
              ...(typeof value.title === "string" ? { title: value.title, title_source: "agent" } : {}),
              config: ECHO_CONFIG,
              actions: ECHO_ACTIONS,
            },
          },
          setState({ activity: "idle", evidence: "hook", record: typeof value.transcript_path === "string" ? "following" : "none" }),
        ];
        if (value.source === "clear" && typeof value.session_id === "string") {
          const { turn, events: started } = ensureTurn(record);
          events.push(...started, {
            type: "item_added",
            item: item(record, `b${record.seq}`, turn, { kind: "system" }, { type: "boundary", kind: "clear", native_id: value.session_id }, "Context cleared"),
          });
        }
        return events;
      }
      case "UserPromptSubmit":
        return typeof value.prompt === "string" ? startTurn(record, value.prompt, attachmentsOf(record, value.attachments)) : [];
      case "PermissionRequest": {
        const { turn, events } = ensureTurn(record);
        const id = typeof value.id === "string" ? value.id : `p${record.seq}`;
        const tool = typeof value.tool === "string" ? value.tool : "tool";
        const call = toolCalls.get(id);
        return [
          ...events,
          ...openInteraction(record, {
            id,
            turn,
            kind: "permission",
            title: `Allow ${tool}?`,
            prompt: `Allow ${tool}?`,
            ...(call ? { tool_call: call.id } : {}),
            subject: { tool, ...(value.input === undefined ? {} : { input: value.input as JsonValue }) },
            options: PERMISSION_OPTIONS,
          }),
        ];
      }
      case "Stop":
        if (!turns.current) return [setState({ activity: "idle", evidence: "hook" })];
        stopped = turns.current.id;
        return endTurn(record, value.interrupted === true);
      case "SessionEnd":
        return [setState({ activity: "idle", evidence: "hook" })];
      default:
        return [];
    }
  };

  const decodeLine = (record: RawRecord, value: JsonObject): DecodeOutput => {
    const type = value.type;
    const id = typeof value.id === "string" ? value.id : `r${record.seq}`;
    switch (type) {
      case "agent": {
        const { turn, events } = answerTurn(record);
        const text = typeof value.text === "string" ? value.text : "";
        const known = agentTexts.get(id);
        const body = { type: "agent_message", text, ...(value.phase === "commentary" || value.phase === "final" ? { phase: value.phase } : {}) } as ItemBody;
        const next = known ? { ...known, body, fallback: text, final: value.final !== false } : item(record, id, turn, { kind: "agent" }, body, text, { final: value.final !== false });
        agentTexts.set(id, next);
        return { events: [...events, known ? { type: "item_updated", item: next } : { type: "item_added", item: next }] };
      }
      case "agent_delta": {
        const known = agentTexts.get(id);
        if (!known || known.final || typeof value.append !== "string") return { events: [] };
        return { events: [], streams: [{ item: id, field: "text", append: value.append }] };
      }
      case "tool_call": {
        const { turn, events } = answerTurn(record);
        const name = typeof value.name === "string" ? value.name : "tool";
        const kind = typeof value.kind === "string" ? value.kind : "other";
        const known = toolCalls.get(id);
        if (known) return { events };
        const body = {
          type: "tool_call",
          call_id: id,
          name,
          kind,
          title: typeof value.title === "string" ? value.title : name,
          status: "running",
          input: (value.input as JsonValue | undefined) ?? null,
          ...(value.background === true ? { background: true } : {}),
          started_at: at(record),
        } as ItemBody;
        const call = item(record, id, turn, { kind: "agent" }, body, `${name}`, { final: false });
        toolCalls.set(id, call);
        return { events: [...events, { type: "item_added", item: call }] };
      }
      case "tool_result": {
        const output = typeof value.output === "string" ? value.output : "";
        const status = typeof value.status === "string" ? value.status : "completed";
        const known = toolCalls.get(id);
        const text = bounded(output, value.truncated === "agent" ? "agent" : undefined);
        const content: ToolContent[] =
          typeof value.command === "string" ? [{ type: "command", command: value.command, output: text, ...(typeof value.exit_code === "number" ? { exit_code: value.exit_code } : {}) }] : [];
        if (known) {
          const body = { ...(known.body as JsonObject), status, output: text, ...(content.length > 0 ? { content } : {}), ended_at: at(record) } as ItemBody;
          const updated = { ...known, body, final: true, source: { ...known.source, records: [...(known.source.records ?? []), record.seq] } };
          toolCalls.set(id, updated);
          return { events: [{ type: "item_updated", item: updated }] };
        }
        // A result without its call (the call is outside what was read).
        const { turn, events } = answerTurn(record);
        const body = { type: "tool_call", call_id: id, name: "tool", kind: "other", title: "tool", status, input: null, output: text, ...(content.length > 0 ? { content } : {}) } as ItemBody;
        const call = item(record, id, turn, { kind: "agent" }, body, "tool");
        toolCalls.set(id, call);
        return { events: [...events, { type: "item_added", item: call }] };
      }
      case "todo": {
        const { turn, events } = ensureTurn(record);
        const entries = Array.isArray(value.entries) ? (value.entries as JsonValue[]) : [];
        const body = { type: "tool_call", call_id: id, name: "todo", kind: "todo", title: "Update to-dos", status: "completed", input: { entries }, content: [{ type: "todo", entries }] } as ItemBody;
        const todoItem = item(record, id, turn, { kind: "agent" }, body, "to-do list");
        return {
          events: [...events, { type: "item_added", item: todoItem }, { type: "session_updated", patch: { todos: { entries, item: id, updated_at: at(record) } as never } }],
        };
      }
      case "question": {
        const { turn, events } = ensureTurn(record);
        const questions = Array.isArray(value.questions) ? (value.questions as JsonValue[]) : [];
        const first = questions[0] as { text?: string } | undefined;
        return { events: [...events, ...openInteraction(record, { id, turn, kind: "question", title: "Question", prompt: first?.text ?? "Question", options: [], questions: questions as never })] };
      }
      case "form": {
        const { turn, events } = ensureTurn(record);
        const title = typeof value.title === "string" ? value.title : "Form";
        const fields = Array.isArray(value.fields) ? (value.fields as JsonValue[]) : [];
        return { events: [...events, ...openInteraction(record, { id, turn, kind: "form", title, prompt: title, options: [], fields: fields as never })] };
      }
      case "answer": {
        // Answered at the terminal (or the record of a client's answer: the bridge already settled those).
        const interaction = typeof value.interaction === "string" ? interactions.get(value.interaction) : undefined;
        if (!interaction) return { events: [] };
        const option = typeof value.option === "string" ? value.option : undefined;
        const kind = interaction.options.find((o) => o.id === option)?.kind;
        const ext = ledger.answerExt(interaction.id);
        const resolution = {
          outcome: interaction.kind === "permission" ? (kind?.startsWith("deny") ? "denied" : "allowed") : "answered",
          ...(option ? { option } : {}),
          ...(Array.isArray(value.answers) ? { answers: value.answers as never } : {}),
          ...(isJsonObject(value.values) ? { values: value.values as never } : {}),
          by: { route: value.by === "client" ? "client" : "terminal" },
          at: at(record),
          ...(ext ? { ext } : {}),
        } as Interaction["resolution"];
        const settled: Interaction = { ...interaction, state: "resolved", resolution: resolution! };
        interactions.set(settled.id, settled);
        return { events: [{ type: "interaction_updated", interaction: settled }, setState({ ...state, activity: turns.current ? "working" : "idle", evidence: "transcript" })] };
      }
      case "error": {
        const { turn, events } = ensureTurn(record);
        const name = typeof value.name === "string" ? value.name : "internal";
        const message = typeof value.message === "string" ? value.message : "error";
        return { events: [...events, { type: "item_added", item: item(record, id, turn, { kind: "system" }, { type: "error", name, message }, message) }] };
      }
      case "compaction": {
        const { turn, events } = ensureTurn(record);
        return {
          events: [
            ...events,
            { type: "item_added", item: item(record, id, turn, { kind: "system" }, { type: "compaction", trigger: "manual" }, "Context compacted") },
            { type: "session_updated", patch: { context: null } },
          ],
        };
      }
      case "card": {
        const { turn, events } = ensureTurn(record);
        const text = typeof value.text === "string" ? value.text : "";
        return {
          events: [...events, { type: "item_added", item: item(record, id, turn, { kind: "agent" }, { type: "card", kind: typeof value.kind === "string" ? value.kind : "review", text }, text) }],
        };
      }
      case "context":
        return {
          events: [
            {
              type: "session_updated",
              patch: {
                context: {
                  ...(typeof value.used === "number" ? { used_tokens: value.used } : {}),
                  ...(typeof value.window === "number" ? { window_tokens: value.window } : {}),
                  source: "agent",
                  updated_at: at(record),
                },
              },
            },
          ],
        };
      case "config": {
        const configId = typeof value.id === "string" ? value.id : "model";
        const to = typeof value.value === "string" ? value.value : "";
        const { turn, events } = ensureTurn(record);
        const config = ECHO_CONFIG.map((c) => (c.id === configId ? { ...c, value: to } : c));
        return {
          events: [
            ...events,
            { type: "item_added", item: item(record, id, turn, { kind: "system" }, { type: "config_changed", key: configId, to }, `${configId} → ${to}`) },
            { type: "session_updated", patch: { config } },
          ],
        };
      }
      case "status":
        return { events: [], status: { activity_detail: typeof value.text === "string" ? { text: value.text, since: at(record) } : null } };
      case "title":
        return typeof value.text === "string" ? { events: [{ type: "session_updated", patch: { title: value.text, title_source: "agent" } }] } : { events: [] };
      case "queued": {
        // Taken while working, recorded as a user message later: the input it belongs to is no longer at risk of timing out.
        const taken = typeof value.text === "string" ? ledger.taken(value.text) : undefined;
        return taken ? { events: [], taken: [taken.input_id] } : { events: [] };
      }
      case "skill": {
        if (typeof value.name !== "string" || value.name === "" || skills.some((c) => c.name === value.name)) return { events: [] };
        skills.push({ name: value.name, ...(typeof value.description === "string" ? { description: value.description } : {}), source: "skill" });
        return { events: [{ type: "session_updated", patch: { commands: [...skills] } }] };
      }
      case "history": {
        // A fork's file starts with the conversation it continues: its parent's turns up to the fork point, ended.
        const events: Event[] = [];
        const list = Array.isArray(value.turns) ? value.turns : [];
        list.forEach((t, n) => {
          if (!isJsonObject(t)) return;
          const prompt = typeof t.prompt === "string" ? t.prompt : "";
          const reply = typeof t.reply === "string" ? t.reply : "";
          events.push(...turns.start(at(record)));
          const turn = turns.current!.id;
          turnIds.push(turn);
          events.push({ type: "item_added", item: item(record, `h${record.seq}.${n}u`, turn, { kind: "user" }, { type: "user_message", text: prompt, delivery: "prompt" } as ItemBody, prompt) });
          events.push({ type: "item_added", item: item(record, `h${record.seq}.${n}a`, turn, { kind: "agent" }, { type: "agent_message", text: reply } as ItemBody, reply) });
          events.push(...turns.end(at(record), "completed", { stop_reason: "end_turn" }));
        });
        return { events };
      }
      case "rewind": {
        const to = typeof value.to === "string" ? value.to : undefined;
        if (to === undefined || !turnIds.includes(to)) return { events: [] };
        turnIds.splice(turnIds.indexOf(to));
        return { events: [], rewind: { to } };
      }
      default:
        return { events: [] };
    }
  };

  return {
    version: DECODER_VERSION,
    decode(record) {
      ledger.note(record);
      if (record.channel === "input") return ledger.withUnmatched({ events: [] });
      const value = recordObject(record);
      if (record.channel === "hook") return ledger.withUnmatched({ events: decodeHook(record, value) });
      if (record.channel === "transcript") {
        if (record.label === "file_reset" || record.label === "record_dropped" || record.label === "imported") return { events: [] };
        return ledger.withUnmatched(decodeLine(record, value));
      }
      if (record.channel === "osc" && !hookSeen) {
        // Without hooks, OSC 7501 says what the agent is doing.
        if (record.label === "working" && state.activity !== "working") return { events: [setState({ ...state, activity: "working", evidence: "osc" })] };
        if ((record.label === "idle" || record.label === "done") && state.activity !== "idle") return { events: [setState({ activity: "idle", evidence: "osc" })] };
      }
      return { events: [] };
    },
  };
}
