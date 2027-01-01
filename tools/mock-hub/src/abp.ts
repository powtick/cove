// ABP wire method dispatcher for the mock hub: enforces `ABP_POLICY`, serves snapshots/replays, runs an in-process
// echo agent with permission/question/form/plan/tool triggers, and validates every response against ABP schemas.
import { itemField, itemFieldText, sliceItemContent } from "@agent-bridge/bridge";
import {
  NOTIFICATIONS as ABP_NOTIFICATIONS,
  concatBytes,
  type Event,
  type EventEnvelope,
  EventEnvelopeSchema,
  FirstInputSchema,
  type HostInfo,
  type InputPart,
  type Interaction,
  type Item,
  isJsonObject,
  type JsonObject,
  type JsonValue,
  METHODS,
  type PendingInput,
  PROTOCOL_VERSION,
  type Session,
  type SessionSnapshot,
  type Turn,
  utf8Decode,
  utf8Encode,
} from "@agent-bridge/protocol";
import { ABP_POLICY, type AbpMethod, type CoveActor, CoveActorSchema } from "@cove/backend/ops";
import { finishAgentSetup } from "./cove-extra.js";
import { syncInbox } from "./inbox.js";
import { assertValid, assertValidJson, compareSemver, MockError, toJson } from "./protocol.js";
import { consumeSwitchForPrompt } from "./providers.js";
import {
  actorOf,
  broadcastSession,
  type HubListeners,
  hostInfoOf,
  type MockSessionRecord,
  type MockState,
  nextId,
  nowIso,
  partsText,
  requireLaunchAgent,
  requireOnlineNode,
  sessionCapabilities,
  sessionOf,
} from "./state.js";

const SOURCE = { decoder: "mock/terminal", decoder_version: "1.0.0", channel: "transcript" } as const;

export interface ConnectionContext {
  readonly connId: string;
  readonly clientId: string;
  readonly deviceId: string;
  readonly clientKind: "desktop" | "ios";
  abpInitialized: boolean;
  wantsStatus: boolean;
  coveInitialized: boolean;
  readonly sessionSubs: Set<string>;
  /** sessionId -> channel number attached on this connection. */
  readonly terminalChannels: Map<string, number>;
  /** channel -> sessionId reverse lookup. */
  readonly channelSessions: Map<number, string>;
  nextChannel: number;
  sendTerminalOutput(channel: number, bytes: Uint8Array): void;
  sendRpcNotification(method: string, params: Record<string, unknown>): void;
}

export function appendEvent(listeners: HubListeners, rec: MockSessionRecord, event: Event): EventEnvelope {
  rec.seq += 1;
  const envelope = assertValid("session/event", EventEnvelopeSchema, {
    session: rec.id,
    epoch: rec.epoch,
    seq: rec.seq,
    event,
  });
  rec.events.push(envelope);
  listeners.onSessionEvent(rec.id, envelope);
  return envelope;
}

function nextPos(rec: MockSessionRecord): number {
  return rec.seq + 1;
}

/** The connection lets go of a session's terminal: its channel is void from now on (channels are never reused). */
function detachTerminal(conn: ConnectionContext, session: string): void {
  const channel = conn.terminalChannels.get(session);
  if (channel === undefined) return;
  conn.terminalChannels.delete(session);
  conn.channelSessions.delete(channel);
}

/**
 * Attaches the connection to a session's terminal, as the bridge does: a new channel, named by the answer,
 * then a full picture on it (a reset, then the screen so far) right after the answer. Taking control of a
 * terminal the connection already has keeps its channel.
 */
function attachTerminal(conn: ConnectionContext, rec: MockSessionRecord, takeControl: boolean, cols?: number, rows?: number): JsonObject {
  let channel = conn.terminalChannels.get(rec.id);
  if (channel === undefined) {
    const fresh = conn.nextChannel++;
    channel = fresh;
    conn.terminalChannels.set(rec.id, fresh);
    conn.channelSessions.set(fresh, rec.id);
    const picture = concatBytes(utf8Encode("\x1bc"), rec.terminal.scrollback);
    // The reply is sent when the handler returns; the picture follows it.
    queueMicrotask(() => {
      if (conn.channelSessions.get(fresh) === rec.id) conn.sendTerminalOutput(fresh, picture);
    });
  }
  if (takeControl) {
    rec.terminal.controllerConn = conn.connId;
    if (cols !== undefined) rec.terminal.cols = cols;
    if (rows !== undefined) rec.terminal.rows = rows;
  }
  const controller = rec.terminal.controllerConn ? { kind: "client" as const, conn: rec.terminal.controllerConn } : { kind: "none" as const };
  return { channel, writable: !rec.archived_at, cols: rec.terminal.cols, rows: rec.terminal.rows, controller };
}

/** Put the first input through the same echo agent as a later prompt. */
export function deliverFirstInput(state: MockState, listeners: HubListeners, rec: MockSessionRecord, raw: unknown, actor: CoveActor) {
  const first = FirstInputSchema.optional().parse(raw);
  if (!first) return {};
  runEchoPrompt(state, listeners, rec, first.input_id, first.parts, actor);
  return { first_input: { input_id: first.input_id, state: "delivered", replayed: false, ext: { _cove: { from: actor } } } };
}

function promptExt(rec: MockSessionRecord, inputId: string, actor: CoveActor, ext?: unknown) {
  const record = rec.switches?.find((item) => item.input_id === inputId);
  const reply = isJsonObject(ext) ? ext._cove_async : undefined;
  return { _cove: toJson({ from: actor, ...(record && { service_switch: record }) }), ...(reply && { _cove_async: reply }) };
}

function runEchoPrompt(
  state: MockState,
  listeners: HubListeners,
  rec: MockSessionRecord,
  inputId: string,
  parts: InputPart[],
  actor: CoveActor,
  origin: "client" | "terminal" = "client",
  ext: JsonObject = promptExt(rec, inputId, actor),
): void {
  const now = nowIso(state);
  const text = partsText(parts);
  const turnId = `t-${rec.turns.length + 1}`;
  const turn: Turn = {
    id: turnId,
    pos: nextPos(rec),
    initiator: { kind: "user" },
    input: inputId,
    status: "running",
    started_at: now,
    ext: { _cove: toJson({ from: actor }) },
  };
  rec.turns.push(turn);
  appendEvent(listeners, rec, { type: "turn_started", turn });

  const userItem: Item = {
    id: `u-${rec.items.length + 1}`,
    turn: turnId,
    pos: nextPos(rec),
    rev: 1,
    actor: { kind: "user" },
    created_at: now,
    final: true,
    fallback: text,
    body: { type: "user_message", text, input_id: inputId, delivery: "prompt", origin },
    source: SOURCE,
    ext,
  };
  rec.items.push(userItem);
  appendEvent(listeners, rec, { type: "item_added", item: userItem });

  const lower = text.trim().toLowerCase();
  if (lower.startsWith("ask ")) {
    const cmd = text.trim().slice(4).trim() || "echo test";
    const intId = `int-${rec.interactions.length + 1}`;
    const toolItem: Item = {
      id: `c-${rec.items.length + 1}`,
      turn: turnId,
      pos: nextPos(rec),
      rev: 1,
      actor: { kind: "tool" },
      created_at: now,
      final: false,
      fallback: `Run ${cmd}`,
      body: { type: "tool_call", call_id: `call-${rec.items.length + 1}`, name: "Bash", kind: "execute", title: `Run ${cmd}`, status: "pending", input: { command: cmd }, interaction: intId },
      source: SOURCE,
    };
    rec.items.push(toolItem);
    appendEvent(listeners, rec, { type: "item_added", item: toolItem });
    const interaction: Interaction = {
      id: intId,
      occurrence: "occ-1",
      rev: 1,
      turn: turnId,
      kind: "permission",
      title: `Run ${cmd}`,
      prompt: `Allow running \`${cmd}\`?`,
      tool_call: toolItem.id,
      subject: { tool: "Bash", kind: "execute", summary: cmd, input: { command: cmd } },
      options: [
        { id: "allow", label: "Allow once", kind: "allow_once" },
        { id: "always", label: "Always allow", kind: "allow_always", persists: true },
        { id: "deny", label: "Deny", kind: "deny" },
      ],
      state: "pending",
      answerable: ["client", "terminal"],
      created_at: now,
      source: SOURCE,
    };
    rec.interactions.push(interaction);
    appendEvent(listeners, rec, { type: "interaction_opened", interaction });
    rec.session = {
      ...rec.session,
      state: { ...rec.session.state, activity: "waiting", waiting_on: "permission", turn: turnId, since: now, fresh: true },
      updated_at: now,
      last_activity_at: now,
    };
    appendEvent(listeners, rec, { type: "session_updated", patch: { state: rec.session.state, updated_at: now, last_activity_at: now } });
    broadcastSession(state, listeners, rec);
    return;
  }

  if (lower.startsWith("question")) {
    const intId = `int-${rec.interactions.length + 1}`;
    const interaction: Interaction = {
      id: intId,
      occurrence: "occ-1",
      rev: 1,
      turn: turnId,
      kind: "question",
      title: "Clarification",
      prompt: "Pick an option to continue.",
      options: [],
      questions: [
        {
          id: "q1",
          header: "Choice",
          text: text.trim().slice(8).trim() || "How should we proceed?",
          mode: "single",
          options: [
            { id: "opt1", label: "Option A", recommended: true },
            { id: "opt2", label: "Option B" },
          ],
          allow_other: true,
        },
      ],
      state: "pending",
      answerable: ["client", "terminal"],
      created_at: now,
      source: SOURCE,
    };
    rec.interactions.push(interaction);
    appendEvent(listeners, rec, { type: "interaction_opened", interaction });
    rec.session = {
      ...rec.session,
      state: { ...rec.session.state, activity: "waiting", waiting_on: "question", turn: turnId, since: now, fresh: true },
      updated_at: now,
      last_activity_at: now,
    };
    appendEvent(listeners, rec, { type: "session_updated", patch: { state: rec.session.state, updated_at: now, last_activity_at: now } });
    broadcastSession(state, listeners, rec);
    return;
  }

  if (lower.startsWith("form")) {
    const intId = `int-${rec.interactions.length + 1}`;
    const interaction: Interaction = {
      id: intId,
      occurrence: "occ-1",
      rev: 1,
      turn: turnId,
      kind: "form",
      title: text.trim().slice(4).trim() || "Configure target",
      prompt: "Fill out the parameters to continue.",
      options: [],
      fields: [
        {
          id: "target",
          label: "Target environment",
          type: "choice",
          required: true,
          default: "staging",
          choices: [
            { value: "staging", label: "Staging" },
            { value: "preview", label: "Preview" },
          ],
        },
        { id: "dry_run", label: "Dry run", type: "boolean", default: true },
      ],
      state: "pending",
      answerable: ["client", "terminal"],
      created_at: now,
      source: SOURCE,
    };
    rec.interactions.push(interaction);
    appendEvent(listeners, rec, { type: "interaction_opened", interaction });
    rec.session = {
      ...rec.session,
      state: { ...rec.session.state, activity: "waiting", waiting_on: "form", turn: turnId, since: now, fresh: true },
      updated_at: now,
      last_activity_at: now,
    };
    appendEvent(listeners, rec, { type: "session_updated", patch: { state: rec.session.state, updated_at: now, last_activity_at: now } });
    broadcastSession(state, listeners, rec);
    return;
  }

  if (lower.startsWith("plan")) {
    const planItem: Item = {
      id: `p-${rec.items.length + 1}`,
      turn: turnId,
      pos: nextPos(rec),
      rev: 1,
      actor: { kind: "agent" },
      created_at: now,
      final: true,
      fallback: "Plan: 1. Run checks 2. Build bundle 3. Verify health",
      body: { type: "plan_document", text: "# Rollout Plan\n\n1. Run typecheck and unit tests\n2. Generate release bundle\n3. Verify health check", status: "proposed" },
      source: SOURCE,
    };
    rec.items.push(planItem);
    appendEvent(listeners, rec, { type: "item_added", item: planItem });
    const intId = `int-${rec.interactions.length + 1}`;
    const interaction: Interaction = {
      id: intId,
      occurrence: "occ-1",
      rev: 1,
      turn: turnId,
      kind: "plan_approval",
      title: text.trim().slice(4).trim() || "Approve rollout plan",
      prompt: "Review the proposed steps before executing.",
      options: [
        { id: "approve", label: "Approve plan", kind: "allow_once" },
        { id: "reject", label: "Reject", kind: "deny" },
      ],
      state: "pending",
      answerable: ["client", "terminal"],
      created_at: now,
      source: SOURCE,
    };
    rec.interactions.push(interaction);
    appendEvent(listeners, rec, { type: "interaction_opened", interaction });
    rec.session = {
      ...rec.session,
      state: { ...rec.session.state, activity: "waiting", waiting_on: "plan_approval", turn: turnId, since: now, fresh: true },
      updated_at: now,
      last_activity_at: now,
    };
    appendEvent(listeners, rec, { type: "session_updated", patch: { state: rec.session.state, updated_at: now, last_activity_at: now } });
    broadcastSession(state, listeners, rec);
    return;
  }

  if (lower.startsWith("tool")) {
    const cmd = text.trim().slice(4).trim() || "bun test";
    const fullLines = Array.from({ length: 180 }, (_, idx) => `[${String(idx + 1).padStart(3, "0")}] ${cmd}: check passed`).join("\n");
    const preview = fullLines.split("\n").slice(0, 12).join("\n");
    const itemId = `c-${rec.items.length + 1}`;
    const toolItem: Item = {
      id: itemId,
      turn: turnId,
      pos: nextPos(rec),
      rev: 1,
      actor: { kind: "tool" },
      created_at: now,
      final: true,
      fallback: `Ran ${cmd}`,
      body: {
        type: "tool_call",
        call_id: `call-${rec.items.length + 1}`,
        name: "shell",
        kind: "execute",
        title: `Run ${cmd}`,
        status: "completed",
        input: { command: cmd },
        content: [{ type: "command", command: cmd, exit_code: 0, output: { text: preview, bytes: utf8Encode(fullLines).length, truncated: "bridge" } }],
        duration_ms: 420,
      },
      source: SOURCE,
    };
    rec.items.push(toolItem);
    rec.fullContent.set(`${itemId}:content.0`, fullLines);
    rec.fullContent.set(`${itemId}:output`, fullLines);
    appendEvent(listeners, rec, { type: "item_added", item: toolItem });
    const doneTurn: Turn = { ...turn, status: "completed", ended_at: now, stop_reason: "end_turn" };
    rec.turns[rec.turns.length - 1] = doneTurn;
    appendEvent(listeners, rec, { type: "turn_updated", turn: doneTurn });
    rec.session = { ...rec.session, state: { presence: "live", activity: "idle", since: now, fresh: true, evidence: "hook" }, updated_at: now, last_activity_at: now };
    appendEvent(listeners, rec, { type: "session_updated", patch: { state: rec.session.state, updated_at: now, last_activity_at: now } });
    broadcastSession(state, listeners, rec);
    return;
  }

  if (lower.startsWith("error")) {
    const errMsg = text.trim().slice(5).trim() || "Simulated agent error";
    const errItem: Item = {
      id: `e-${rec.items.length + 1}`,
      turn: turnId,
      pos: nextPos(rec),
      rev: 1,
      actor: { kind: "system" },
      created_at: now,
      final: true,
      fallback: errMsg,
      body: { type: "error", name: "api_error", message: errMsg, retryable: true },
      source: SOURCE,
    };
    rec.items.push(errItem);
    appendEvent(listeners, rec, { type: "item_added", item: errItem });
    const endedTurn: Turn = { ...turn, status: "failed", ended_at: now, error: { name: "api_error", message: errMsg } };
    rec.turns[rec.turns.length - 1] = endedTurn;
    appendEvent(listeners, rec, { type: "turn_updated", turn: endedTurn });
    rec.session = {
      ...rec.session,
      state: { presence: "live", activity: "idle", since: now, fresh: true, evidence: "hook", error: { name: "api_error", message: errMsg } },
      updated_at: now,
      last_activity_at: now,
    };
    appendEvent(listeners, rec, { type: "session_updated", patch: { state: rec.session.state, updated_at: now, last_activity_at: now } });
    broadcastSession(state, listeners, rec);
    return;
  }

  const replyText = `echo: ${text}`;
  const replyItem: Item = {
    id: `m-${rec.items.length + 1}`,
    turn: turnId,
    pos: nextPos(rec),
    rev: 1,
    actor: { kind: "agent" },
    created_at: now,
    final: true,
    fallback: replyText,
    body: { type: "agent_message", text: replyText, phase: "final" },
    source: SOURCE,
  };
  rec.items.push(replyItem);
  appendEvent(listeners, rec, { type: "item_added", item: replyItem });

  const doneTurn: Turn = { ...turn, status: "completed", ended_at: now, stop_reason: "end_turn" };
  rec.turns[rec.turns.length - 1] = doneTurn;
  appendEvent(listeners, rec, { type: "turn_updated", turn: doneTurn });

  rec.session = {
    ...rec.session,
    state: { presence: "live", activity: "idle", since: now, fresh: true, evidence: "hook" },
    updated_at: now,
    last_activity_at: now,
  };
  appendEvent(listeners, rec, { type: "session_updated", patch: { state: rec.session.state, updated_at: now, last_activity_at: now } });
  broadcastSession(state, listeners, rec);
}

/** Handles one ABP client-to-bridge JSON-RPC request and returns a schema-validated result. */
export function handleAbpMethod(state: MockState, listeners: HubListeners, conn: ConnectionContext, method: AbpMethod, rawParams: unknown): JsonValue {
  const policy = ABP_POLICY[method];
  if (policy.kind === "reject") {
    const hint = policy.instead ? `use _cove/${policy.instead} instead` : `${method} is not allowed on client connections`;
    throw new MockError("forbidden", hint);
  }

  const spec = METHODS[method];
  const parsed = spec.params.safeParse(rawParams ?? {});
  if (!parsed.success) {
    throw new MockError("invalid_params", `${method}: ${parsed.error.message}`);
  }
  const params = parsed.data as Record<string, unknown>;

  if (method !== "initialize" && method !== "ping" && (!conn.abpInitialized || !conn.coveInitialized)) {
    throw new MockError("not_initialized", "call initialize and _cove/hello first");
  }

  const result = dispatchAbp(state, listeners, conn, method, params);
  return assertValidJson(`abp.result(${method})`, spec.result, result);
}

function dispatchAbp(state: MockState, listeners: HubListeners, conn: ConnectionContext, method: AbpMethod, params: Record<string, unknown>): unknown {
  switch (method) {
    case "initialize": {
      const client = params.client as { name: string; version?: string };
      const versions = params.protocol_versions as string[];
      if (!versions.includes(PROTOCOL_VERSION)) {
        throw new MockError("unsupported_version", `unsupported ABP protocol versions: ${versions.join(", ")}`);
      }
      const minVer = conn.clientKind === "ios" ? state.minClient.ios : state.minClient.desktop;
      if (client.version !== undefined && compareSemver(client.version, minVer) < 0) {
        throw new MockError("client_outdated", `client version ${client.version} is below minimum ${minVer}`, { min_version: minVer });
      }
      conn.abpInitialized = true;
      conn.wantsStatus = isJsonObject(params.capabilities) && Object.hasOwn(params.capabilities, "session.status@1");
      return {
        protocol_version: PROTOCOL_VERSION,
        server: { name: "cove-mock-hub", version: state.hubVersion },
        capabilities: {
          "bridge.sessions@1": {},
          "bridge.hosts@1": {},
          "bridge.lifecycle@1": { agents: [...state.devices.values()].flatMap((d) => (hostInfoOf(d)?.capabilities?.["bridge.lifecycle@1"]?.agents as unknown[]) ?? []) },
          "bridge.hosted_store@1": {},
          ...sessionCapabilities(false),
        },
        connection: { id: conn.connId },
        limits: {
          max_frame_payload: 16 * 1024 * 1024,
          max_input_bytes: 256 * 1024,
          ping_interval_ms: 25_000,
          ping_timeout_ms: 60_000,
          max_ext_bytes: 16 * 1024,
        },
      };
    }

    case "ping":
      return {};

    case "hosts/list": {
      const hosts: HostInfo[] = [];
      for (const dev of state.devices.values()) {
        const info = hostInfoOf(dev);
        if (info) hosts.push(info);
      }
      return { hosts };
    }

    case "session/subscribe": {
      const rec = sessionOf(state, String(params.session));
      const after = params.after as { epoch: number; seq: number } | undefined;
      const tailTurns = (params.tail_turns as number | undefined) ?? 20;
      const wantTerminal = params.terminal === true;
      conn.sessionSubs.add(rec.id);
      // Subscribing again lets go of the terminal; with `terminal` it comes back on a new channel.
      detachTerminal(conn, rec.id);
      const terminal = wantTerminal ? attachTerminal(conn, rec, false) : undefined;

      if (after && after.epoch === rec.epoch && after.seq <= rec.seq) {
        const oldest = rec.events[0]?.seq ?? rec.seq + 1;
        if (after.seq === rec.seq || after.seq + 1 >= oldest) {
          const missed = rec.events.filter((e) => e.seq > after.seq);
          queueMicrotask(() => {
            for (const env of missed) conn.sendRpcNotification("session/event", env as unknown as Record<string, unknown>);
            const synced = assertValid("session/synced", ABP_NOTIFICATIONS["session/synced"], { session: rec.id, cursor: { epoch: rec.epoch, seq: rec.seq } });
            conn.sendRpcNotification("session/synced", synced as unknown as Record<string, unknown>);
          });
          return { mode: "replay", cursor: { epoch: rec.epoch, seq: rec.seq }, ...(terminal ? { terminal } : {}) };
        }
      }

      const startIdx = Math.max(0, rec.turns.length - tailTurns);
      const turns = rec.turns.slice(startIdx);
      const turnIds = new Set(turns.map((t) => t.id));
      const items = rec.items.filter((it) => turnIds.has(it.turn));
      const interactions = rec.interactions.filter((i) => turnIds.has(i.turn) || i.state === "pending" || i.state === "resolving");
      const snapshot: SessionSnapshot = {
        session: rec.session,
        cursor: { epoch: rec.epoch, seq: rec.seq },
        turns,
        items,
        interactions,
        inputs: rec.inputs.filter((i) => i.state === "queued" || i.state === "sending" || i.state === "unknown"),
        has_more_before: startIdx > 0,
        ...(startIdx > 0 ? { before: `turn:${startIdx}` } : {}),
        ...(conn.wantsStatus && rec.status ? { status: rec.status } : {}),
      };
      return {
        mode: "snapshot",
        snapshot,
        ...(after ? { reset: after.epoch !== rec.epoch ? "epoch_changed" : after.seq > rec.seq ? "cursor_ahead" : "cursor_expired" } : {}),
        ...(terminal ? { terminal } : {}),
      };
    }

    case "session/unsubscribe": {
      const id = String(params.session);
      conn.sessionSubs.delete(id);
      detachTerminal(conn, id);
      return {};
    }

    case "session/history": {
      const rec = sessionOf(state, String(params.session));
      const beforeStr = String(params.before);
      const endIdx = Number.parseInt(beforeStr.replace(/^turn:/, ""), 10);
      const limit = (params.turns as number | undefined) ?? 20;
      const safeEnd = Number.isNaN(endIdx) ? 0 : Math.max(0, Math.min(endIdx, rec.turns.length));
      const startIdx = Math.max(0, safeEnd - limit);
      const turns = rec.turns.slice(startIdx, safeEnd);
      const turnIds = new Set(turns.map((t) => t.id));
      return {
        turns,
        items: rec.items.filter((it) => turnIds.has(it.turn)),
        interactions: rec.interactions.filter((i) => turnIds.has(i.turn)),
        has_more_before: startIdx > 0,
        ...(startIdx > 0 ? { before: `turn:${startIdx}` } : {}),
      };
    }

    case "session/turn": {
      const rec = sessionOf(state, String(params.session));
      const turn = rec.turns.find((t) => t.id === params.turn);
      if (!turn) throw new MockError("not_found", `turn ${String(params.turn)} not found`);
      return {
        turn,
        items: rec.items.filter((it) => it.turn === turn.id),
        interactions: rec.interactions.filter((i) => i.turn === turn.id),
      };
    }

    case "item/content": {
      const rec = sessionOf(state, String(params.session));
      const itemId = String(params.item);
      const field = String(params.field);
      const item = rec.items.find((entry) => entry.id === itemId);
      if (!item) throw new MockError("unknown_item", "no such item");
      const full = rec.fullContent.get(`${itemId}:${field}`);
      const value = itemField(item, field) ?? full;
      if (value === undefined) throw new MockError("invalid_params", "no such field");
      if (typeof value === "object" && value !== null && "truncated" in value && value.truncated === "agent") throw new MockError("truncated_by_agent", "the agent truncated this field");
      const text = full ?? itemFieldText(value);
      return { ...sliceItemContent(text, Number(params.offset ?? 0), Number(params.length ?? 1024 * 1024)) };
    }

    case "session/set_meta": {
      const rec = sessionOf(state, String(params.session));
      if (params.archived !== undefined) throw new MockError("forbidden", "archived is managed by the hub");
      const extPatch = params.ext as Record<string, unknown> | undefined;
      if (extPatch && Object.hasOwn(extPatch, "_cove")) throw new MockError("forbidden", "_cove namespace is managed by the gateway");
      const now = nowIso(state);
      const title = params.title as string | null | undefined;
      if (title !== undefined) {
        rec.session = {
          ...rec.session,
          ...(title === null ? {} : { title, title_source: "user" }),
          updated_at: now,
        };
        if (title === null) delete rec.session.title;
        appendEvent(listeners, rec, { type: "session_updated", patch: { title, title_source: title === null ? null : "user", updated_at: now } });
        broadcastSession(state, listeners, rec);
      }
      return {};
    }

    case "session/prompt": {
      const rec = sessionOf(state, String(params.session));
      const inputId = String(params.input_id);
      const parts = params.parts as InputPart[];
      const actor = actorOf(conn);
      requireOnlineNode(state, rec.device);
      const prior = rec.switches?.find((item) => item.input_id === inputId);
      const record = prior ?? consumeSwitchForPrompt(state, rec, inputId);
      if (record?.outcome === "failed") {
        if (!prior) broadcastSession(state, listeners, rec);
        throw new MockError("service_switch_failed", "Model switch failed", { service: record.target.service ?? "subscription", reason: record.reason ?? "invalid_params" });
      }
      const ext = promptExt(rec, inputId, actor, params.ext);
      if (prior) {
        const input = rec.inputs.find((item) => item.id === inputId);
        if (input || rec.turns.some((turn) => turn.input === inputId)) return { input_id: inputId, state: input?.state ?? "delivered", replayed: true, ext };
      }
      const now = nowIso(state);

      if (rec.session.state.activity === "working" || rec.session.state.activity === "waiting" || rec.status?.input_draft) {
        if (params.when_busy === "reject") throw new MockError("not_idle", "input box is busy", { current: toJson(rec.session.state) });
        const card = rec.session.capabilities["session.queue@1"];
        const available = rec.session.state.activity === "working" && !rec.status?.input_draft && !rec.session.queue_paused && !rec.interactions.some((i) => i.state === "pending");
        if (available && params.when_busy === "steer") {
          if (card?.recall === "all") for (const row of queued(rec).filter((i) => i.native)) deliverInput(state, listeners, rec, row, actor);
          const item = steerInput(state, listeners, rec, inputId, parts, ext);
          return { input_id: inputId, state: "delivered", item: item.id, replayed: false, ext };
        }
        const pending: PendingInput = {
          ...(available && card?.recall ? { native: true } : {}),
          id: inputId,
          rev: 1,
          kind: "prompt",
          parts,
          state: "queued",
          position: rec.inputs.filter((i) => i.state === "queued").length + 1,
          created_at: now,
          updated_at: now,
          ext,
        };
        rec.inputs.push(pending);
        appendEvent(listeners, rec, { type: "input_updated", input: pending });
        broadcastSession(state, listeners, rec);
        return { input_id: inputId, state: "queued", replayed: false, ext, ...(params.when_busy === "steer" ? { now_refused: { name: "not_idle", message: "the terminal is busy" } } : {}) };
      }

      runEchoPrompt(state, listeners, rec, inputId, parts, actor, "client", ext);
      return { input_id: inputId, state: "delivered", replayed: false, ext };
    }

    case "session/steer": {
      const rec = sessionOf(state, String(params.session));
      const inputId = String(params.input_id);
      const parts = params.parts as InputPart[];
      const actor = actorOf(conn);
      const ext = promptExt(rec, inputId, actor, params.ext);
      const item = steerInput(state, listeners, rec, inputId, parts, ext);
      return { input_id: inputId, state: "delivered", item: item.id, replayed: false, ext };
    }

    case "session/command": {
      const rec = sessionOf(state, String(params.session));
      const inputId = String(params.input_id);
      const name = String(params.name);
      const args = params.args ? String(params.args) : undefined;
      const actor = actorOf(conn);
      const now = nowIso(state);
      const turnId = rec.turns.at(-1)?.id ?? "t1";
      if (name === "goal" && args) {
        const extras = [{ key: "goal", label: "Goal", text: args, status: "active", updated_at: now }];
        rec.session = { ...rec.session, extras, updated_at: now };
        appendEvent(listeners, rec, { type: "session_updated", patch: { extras, updated_at: now } });
      } else {
        const item: Item = {
          id: `n-${rec.items.length + 1}`,
          turn: turnId,
          pos: nextPos(rec),
          rev: 1,
          actor: { kind: "system" },
          created_at: now,
          final: true,
          fallback: `/${name}${args ? ` ${args}` : ""} executed`,
          body: { type: "notice", level: "info", name: "command_output", text: `/${name}${args ? ` ${args}` : ""} executed` },
          source: SOURCE,
        };
        rec.items.push(item);
        appendEvent(listeners, rec, { type: "item_added", item });
      }
      return { input_id: inputId, state: "delivered", replayed: false, ext: { _cove: { from: actor } } };
    }

    case "session/agent_message":
    case "session/background_stop":
      sessionOf(state, String(params.session));
      throw new MockError("capability_missing", "The mock agent does not offer this action.");

    case "session/interrupt": {
      const rec = sessionOf(state, String(params.session));
      const now = nowIso(state);
      const last = rec.turns.at(-1);
      // As ABP: nothing running, or `turn` names one that is over, is `not_working`; a late interrupt never stops the next turn.
      if (last?.status !== "running" || (params.turn !== undefined && params.turn !== last.id)) throw new MockError("not_working", "the agent is not working");
      const updated: Turn = { ...last, status: "interrupted", ended_at: now, stop_reason: "cancelled" };
      rec.turns[rec.turns.length - 1] = updated;
      appendEvent(listeners, rec, { type: "turn_updated", turn: updated });
      for (const interaction of rec.interactions) {
        if (interaction.turn !== last?.id || interaction.state !== "pending") continue;
        interaction.state = "cancelled";
        interaction.rev += 1;
        interaction.resolution = { outcome: "cancelled", by: { route: "client" }, at: now };
        appendEvent(listeners, rec, { type: "interaction_updated", interaction });
      }
      const returned =
        rec.session.capabilities["session.queue@1"]?.interrupt === "return"
          ? queued(rec)
              .filter((i) => i.native)
              .map((i) => updateInput(state, listeners, rec, i, { state: "cancelled", returned: true }))
          : [];
      rec.session = { ...rec.session, state: { presence: "live", activity: "idle", since: now, fresh: true, evidence: "hook" }, updated_at: now };
      appendEvent(listeners, rec, { type: "session_updated", patch: { state: rec.session.state, updated_at: now } });
      drainQueue(state, listeners, rec, actorOf(conn));
      broadcastSession(state, listeners, rec);
      return returned.length ? { returned } : {};
    }

    case "input/cancel":
    case "input/send_now":
    case "input/resume": {
      const rec = sessionOf(state, String(params.session));
      requireOnlineNode(state, rec.device);
      if (method === "input/resume") {
        delete rec.session.queue_paused;
        appendEvent(listeners, rec, { type: "session_updated", patch: { queue_paused: null } });
        drainQueue(state, listeners, rec, actorOf(conn));
      } else {
        const pending = rec.inputs.find((i) => i.id === params.input_id);
        if (!pending) throw new MockError("unknown_input", "no such input");
        if (pending.state !== "queued" && !(method === "input/cancel" && pending.state === "unknown")) throw new MockError("input_not_editable", "input is no longer queued");
        const native = queued(rec).filter((i) => i.native);
        const group = pending.native && rec.session.capabilities["session.queue@1"]?.recall === "all";
        if (pending.native && (native.at(-1) !== pending || (group && native.length > 1 && method === "input/cancel" && params.all !== true)))
          throw new MockError("input_not_editable", "the agent cannot recall this input alone");
        const rows = group ? native : [pending];
        const returned = rows.map((row) => editQueued(state, listeners, rec, method, rec.inputs.find((i) => i.id === row.id)!, actorOf(conn)));
        broadcastSession(state, listeners, rec);
        return method === "input/cancel" ? { returned } : {};
      }
      broadcastSession(state, listeners, rec);
      return {};
    }

    case "session/set_config": {
      const rec = sessionOf(state, String(params.session));
      const id = String(params.id);
      const value = String(params.value);
      const config = (rec.session.config ?? []).map((opt) => (opt.id === id ? { ...opt, value } : opt));
      const now = nowIso(state);
      rec.session = { ...rec.session, config, updated_at: now };
      appendEvent(listeners, rec, { type: "session_updated", patch: { config, updated_at: now } });
      broadcastSession(state, listeners, rec);
      return { config, restarted: false };
    }

    case "session/action": {
      sessionOf(state, String(params.session));
      return {};
    }

    case "session/rewind": {
      const rec = sessionOf(state, String(params.session));
      if (params.preview) {
        const to = String(params.to ?? rec.turns.at(-1)?.id ?? "");
        const idx = rec.turns.findIndex((t) => t.id === to);
        const removed = idx >= 0 ? rec.turns.slice(idx).map((t) => t.id) : [];
        const firstUser = rec.items.find((it) => it.turn === to && it.body.type === "user_message");
        const returnsText = firstUser && firstUser.body.type === "user_message" ? String(firstUser.body.text) : undefined;
        const token = nextId(state, "0190a8f9");
        rec.previews.set(token, { kind: "rewind", seq: rec.seq, to, ...(returnsText === undefined ? {} : { returnsText }) });
        return { token, turns: removed, files: ["restore", "keep"], ...(returnsText === undefined ? {} : { returns_text: returnsText }) };
      }
      const token = String(params.token ?? "");
      const preview = rec.previews.get(token);
      if (preview?.kind !== "rewind" || preview.seq !== rec.seq) throw new MockError("preview_stale", "invalid or expired rewind token");
      rec.previews.delete(token);
      const idx = rec.turns.findIndex((t) => t.id === preview.to);
      if (idx >= 0) {
        const keep = new Set(rec.turns.slice(0, idx).map((t) => t.id));
        rec.turns = rec.turns.slice(0, idx);
        rec.items = rec.items.filter((it) => keep.has(it.turn));
        rec.interactions = rec.interactions.filter((i) => keep.has(i.turn));
      }
      rec.epoch += 1;
      rec.seq = 1;
      rec.events = [];
      return {};
    }

    case "session/fork": {
      const rec = sessionOf(state, String(params.session));
      if (params.preview) {
        const token = nextId(state, "0190a8f9");
        const at = params.at === undefined ? rec.turns.at(-1) : rec.turns.find((t) => t.id === params.at);
        if (params.at !== undefined && !at) throw new MockError("unknown_turn", "no such turn");
        rec.previews.set(token, { kind: "fork", seq: rec.seq, ...(at && { at: at.id }) });
        return { token, turns: at ? rec.turns.indexOf(at) + 1 : 0, files: "shared" };
      }
      const token = String(params.token ?? "");
      const preview = rec.previews.get(token);
      if (preview?.kind !== "fork" || preview.seq !== rec.seq) throw new MockError("preview_stale", "invalid or expired fork token");
      requireLaunchAgent(state, rec.device, rec.session.agent.id, rec.service !== undefined);
      rec.previews.delete(token);
      const now = nowIso(state);
      const forkId = nextId(state, "0190a8f4");
      const actor = actorOf(conn);
      const turns = rec.turns.slice(0, rec.turns.findIndex((t) => t.id === preview.at) + 1);
      const kept = new Set(turns.map((t) => t.id));
      const forkedSession: Session = {
        ...rec.session,
        id: forkId,
        origin: { kind: "fork", from_session: rec.id },
        created_at: now,
        updated_at: now,
        last_activity_at: now,
        ext: { _cove: toJson({ created_by: actor, ...(rec.worktree ? { worktree: rec.worktree.id } : {}), ...(rec.service ? { service: rec.service } : {}) }) },
      };
      const forked: MockSessionRecord = {
        ...rec,
        id: forkId,
        created_by: actor,
        opened_at: now,
        seen_at: now,
        session: forkedSession,
        turns: structuredClone(turns),
        items: structuredClone(rec.items.filter((i) => kept.has(i.turn))),
        interactions: [],
        inputs: [],
        events: [],
        previews: new Map(),
        fullContent: new Map(rec.fullContent),
        terminal: { ...rec.terminal },
      };
      delete forked.replaced_by;
      state.sessions.set(forkId, forked);
      broadcastSession(state, listeners, forked);
      const first = deliverFirstInput(state, listeners, forked, params.first_input, actor);
      return { session: forked.session, ...first };
    }

    case "session/close":
      endSession(state, listeners, String(params.session));
      return {};

    case "interaction/respond":
    case "interaction/approve_edited": {
      const rec = sessionOf(state, String(params.session));
      const interaction = rec.interactions.find((i) => i.id === params.interaction);
      if (!interaction) throw new MockError("not_found", `interaction ${String(params.interaction)} not found`);
      if (interaction.state !== "pending") throw new MockError("already_resolved", "interaction already resolved");
      if (interaction.occurrence !== params.occurrence) throw new MockError("stale_request", "interaction occurrence mismatch");
      const now = nowIso(state);
      const option = params.option as string | undefined;
      const chosen = interaction.options.find((o) => o.id === option);
      const outcome =
        method === "interaction/approve_edited"
          ? "allowed"
          : interaction.kind === "question" || interaction.kind === "form"
            ? params.action === "decline" || params.action === "cancel"
              ? "denied"
              : "answered"
            : chosen?.kind.startsWith("deny")
              ? "denied"
              : "allowed";
      const resolution = {
        outcome,
        ...(option === undefined ? {} : { option }),
        ...(params.answers === undefined ? {} : { answers: params.answers as Interaction["resolution"] extends { answers?: infer A } ? A : never }),
        ...(params.values === undefined ? {} : { values: params.values as JsonObject }),
        ...(params.reason === undefined ? {} : { reason: String(params.reason) }),
        by: { route: "client" as const },
        ...(method === "interaction/approve_edited" ? { edited: true } : {}),
        at: now,
        ext: { _cove: toJson({ by: { ...actorOf(conn), via: "app" } }) },
      };
      interaction.state = "resolved";
      interaction.rev += 1;
      interaction.resolution = resolution;
      appendEvent(listeners, rec, { type: "interaction_updated", interaction });

      const lastTurn = rec.turns.find((t) => t.id === interaction.turn);
      if (lastTurn && lastTurn.status === "running") {
        lastTurn.status = "completed";
        lastTurn.ended_at = now;
        appendEvent(listeners, rec, { type: "turn_updated", turn: lastTurn });
      }
      rec.session = { ...rec.session, state: { presence: "live", activity: "idle", since: now, fresh: true, evidence: "hook" }, updated_at: now, last_activity_at: now };
      appendEvent(listeners, rec, { type: "session_updated", patch: { state: rec.session.state, updated_at: now, last_activity_at: now } });
      broadcastSession(state, listeners, rec);

      drainQueue(state, listeners, rec, actorOf(conn));
      const matching = state.notifications.filter((p) => p.interaction === interaction.id).map((p) => p.id);
      if (matching.length > 0) {
        state.notifications = state.notifications.filter((p) => !matching.includes(p.id));
        listeners.onNotifyWithdrawn(matching);
      }
      return { resolution };
    }

    case "interaction/release": {
      const rec = sessionOf(state, String(params.session));
      const interaction = rec.interactions.find((i) => i.id === params.interaction);
      if (!interaction) throw new MockError("not_found", `interaction ${String(params.interaction)} not found`);
      interaction.answerable = ["terminal"];
      interaction.rev += 1;
      appendEvent(listeners, rec, { type: "interaction_updated", interaction });
      return {};
    }

    case "terminal/attach": {
      const rec = sessionOf(state, String(params.session));
      detachTerminal(conn, rec.id);
      return attachTerminal(conn, rec, false);
    }

    case "terminal/take_control": {
      const rec = sessionOf(state, String(params.session));
      return attachTerminal(conn, rec, true, params.cols as number | undefined, params.rows as number | undefined);
    }

    case "terminal/detach": {
      detachTerminal(conn, String(params.session));
      return {};
    }

    case "terminal/resize": {
      const rec = sessionOf(state, String(params.session));
      rec.terminal.cols = Number(params.cols);
      rec.terminal.rows = Number(params.rows);
      return {};
    }

    default:
      throw new MockError("forbidden", `${method} is not supported`);
  }
}

function steerInput(state: MockState, listeners: HubListeners, rec: MockSessionRecord, inputId: string, parts: InputPart[], ext: JsonObject): Item {
  const now = nowIso(state);
  const turnId = rec.turns.at(-1)?.id ?? "t1";
  const text = partsText(parts);
  const item: Item = {
    id: `u-${rec.items.length + 1}`,
    turn: turnId,
    pos: nextPos(rec),
    rev: 1,
    actor: { kind: "user" },
    created_at: now,
    final: true,
    fallback: text,
    body: { type: "user_message", text, input_id: inputId, delivery: "steer", origin: "client" },
    source: SOURCE,
    ext,
  };
  rec.items.push(item);
  appendEvent(listeners, rec, { type: "item_added", item });
  if (state.modules.includes("inbox")) syncInbox(state, listeners, rec);
  return item;
}

function queued(rec: MockSessionRecord) {
  return rec.inputs.filter((i) => i.state === "queued").sort((a, b) => a.position! - b.position!);
}

function updateInput(state: MockState, listeners: HubListeners, rec: MockSessionRecord, input: PendingInput, patch: Partial<PendingInput>) {
  const changed = { ...input, ...patch, rev: input.rev + 1, updated_at: nowIso(state) };
  if (changed.state !== "queued") {
    delete changed.position;
    delete changed.native;
  }
  rec.inputs[rec.inputs.indexOf(input)] = changed;
  appendEvent(listeners, rec, { type: "input_updated", input: changed });
  return changed;
}

function deliverInput(state: MockState, listeners: HubListeners, rec: MockSessionRecord, input: PendingInput, fallback: CoveActor): void {
  const stamp = input.ext?._cove;
  const actor = isJsonObject(stamp) ? CoveActorSchema.safeParse(stamp.from).data : undefined;
  updateInput(state, listeners, rec, input, { state: "delivered" });
  const ext = promptExt(rec, input.id, actor ?? fallback, input.ext);
  if (rec.session.state.activity === "working") steerInput(state, listeners, rec, input.id, input.parts, ext);
  else runEchoPrompt(state, listeners, rec, input.id, input.parts, actor ?? fallback, "client", ext);
}

function drainQueue(state: MockState, listeners: HubListeners, rec: MockSessionRecord, actor: CoveActor): void {
  for (const input of queued(rec)) {
    if (rec.session.state.activity !== "idle" || rec.status?.input_draft || rec.session.queue_paused) break;
    deliverInput(state, listeners, rec, input, actor);
  }
  queued(rec).forEach((i, n) => {
    if (i.position !== n + 1) updateInput(state, listeners, rec, i, { position: n + 1 });
  });
}

function editQueued(state: MockState, listeners: HubListeners, rec: MockSessionRecord, method: string, input: PendingInput, actor: CoveActor) {
  const others = queued(rec).filter((i) => i.id !== input.id);
  if (method === "input/send_now") {
    if (rec.status?.input_draft) throw new MockError("not_idle", "terminal holds a draft", { current: toJson(rec.session.state) });
    deliverInput(state, listeners, rec, input, actor);
  } else {
    updateInput(state, listeners, rec, input, { state: "cancelled" });
  }
  others.forEach((i, n) => {
    if (i.position !== n + 1) updateInput(state, listeners, rec, i, { position: n + 1 });
  });
  return rec.inputs.find((i) => i.id === input.id)!;
}

/** Handles incoming terminal input bytes (`FrameKind.TerminalInput`) by echoing them back on the same channel. */
export function handleTerminalInput(state: MockState, listeners: HubListeners, conn: ConnectionContext, channel: number, bytes: Uint8Array): void {
  const sessionId = conn.channelSessions.get(channel);
  if (!sessionId) return;
  const rec = state.sessions.get(sessionId);
  if (!rec || rec.archived_at) return;
  const text = utf8Decode(bytes);
  if (Object.hasOwn(rec.session.capabilities, "session.prompt@1")) {
    let draft = rec.terminal.draft ?? "";
    for (const key of text) {
      if (key === "\r" || key === "\n") {
        if (draft) runEchoPrompt(state, listeners, rec, nextId(state, "terminal"), [{ type: "text", text: draft }], actorOf(conn), "terminal");
        draft = "";
      } else if (key === "\x7f" || key === "\b") draft = Array.from(draft).slice(0, -1).join("");
      else if (key === "\x15") draft = "";
      else if (key >= " ") draft += key;
    }
    rec.terminal.draft = draft;
    rec.status = { ...rec.status, session: rec.id, input_draft: draft.length > 0 };
    listeners.onSessionStatus(rec.id, rec.status);
    if (!draft) drainQueue(state, listeners, rec, actorOf(conn));
  }
  const echoed = text.includes("\r") ? utf8Encode(`${text}\n> `) : bytes;
  const combined = new Uint8Array(rec.terminal.scrollback.length + echoed.length);
  combined.set(rec.terminal.scrollback);
  combined.set(echoed, rec.terminal.scrollback.length);
  rec.terminal.scrollback = combined.subarray(Math.max(0, combined.length - 64 * 1024));
  conn.sendTerminalOutput(channel, echoed);
}

/** Ends a session and puts it in the archive. */
export function endSession(state: MockState, listeners: HubListeners, session: string): void {
  const rec = sessionOf(state, session);
  const now = nowIso(state);
  rec.archived_at = now;
  rec.session = {
    ...rec.session,
    state: { presence: "exited", activity: "idle", since: now, fresh: true, evidence: "hook" },
    archived_at: now,
    updated_at: now,
  };
  delete rec.session.run;
  appendEvent(listeners, rec, { type: "session_updated", patch: { state: rec.session.state, archived_at: now, run: null, updated_at: now } });
  broadcastSession(state, listeners, rec);
  if (rec.purpose === "agent_setup") finishAgentSetup(state, listeners, rec);
}
