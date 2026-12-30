// In-memory state model for the mock hub: pairing codes, clients, devices, sessions, workspaces, providers,
// models, tasks, files and views.
import type { Capabilities, ConfigOption, EventEnvelope, HostInfo, InputPart, Interaction, Item, JsonValue, PendingInput, Session, SessionStatus, SessionSummary, Turn } from "@agent-bridge/protocol";
import type {
  CoveActor,
  CoveSession,
  CoveTask,
  CoveWorkspace,
  Device,
  Domain,
  LatestClient,
  NotifyPrefsSchema,
  Posted,
  Provider,
  ProviderModel,
  RequestStateSchema,
  ServiceSwitchReceipt,
  SessionTopic,
  TaskRun,
  Topic,
} from "@cove/backend/ops";
import { agentsInPickerOrder, agentUnavailableReasons, backgroundSummary } from "@cove/backend/ops";
import type * as z from "zod";
import { type MockInboxEntry, syncInbox } from "./inbox.js";
import type { MockPlugins } from "./plugins.js";
import { isoAt, MockError, type TopicLog, toJson } from "./protocol.js";

export type NotifyPrefs = z.infer<typeof NotifyPrefsSchema>;
export type RequestState = z.infer<typeof RequestStateSchema>;

export const SCENARIO_NAMES = [
  "default",
  "single-device",
  "offline-node",
  "hub-unreachable",
  "setup-pending",
  "api-newer",
  "credential-revoked",
  "agent-unlogged",
  "high-cpu",
  "resource-critical",
  "update-available",
  "update-running",
  "update-failed",
  "update-hub-failed",
  "backup-running",
  "backup-failed",
  "many-sessions",
  "client-outdated",
  "empty",
  "replay-reset",
  "comms",
  "topics",
  "topic-legacy",
  "topic-home-later",
  "topic-home-ready",
  "topic-copy-failed",
  "topic-node-old",
] as const;
export type ScenarioName = (typeof SCENARIO_NAMES)[number];

/** A one-time pairing code (`cvt_…`): 10 minutes, used once. There is one user, so the code alone pairs a client. */
export interface MockPairingCode {
  code: string;
  expiresAtMs: number;
  used: boolean;
}

export interface MockCredential {
  token: string;
  clientId: string;
  deviceId: string;
  revoked: boolean;
}

export interface MockUpload {
  id: string;
  name: string;
  mime: string;
  expectedSize: number;
  chunks: Uint8Array[];
  offset: number;
  done: boolean;
  ref?: string;
}

export interface MockFile {
  ref: string;
  name: string;
  mime: string;
  kind: "image" | "file";
  bytes: Uint8Array;
}

export interface MockDownload {
  id: string;
  session: string;
  path: string;
  mime: string;
  bytes: Uint8Array;
  expiresAtMs: number;
}

export interface MockSessionRecord {
  id: string;
  device: string;
  created_by: CoveActor;
  origin?: { task: string; run: string };
  service?: string;
  worktree?: { id: string; path: string; branch?: string };
  project_path?: string;
  subdir?: string;
  branch_gone: boolean;
  opened_at: string;
  archived_at?: string;
  model_id?: string;
  pending_model_id?: string;
  pending_switch?: { service: string | null; model?: string; effort?: string };
  switches?: ServiceSwitchReceipt[];
  purpose?: "agent_setup";
  topic?: string;
  home_topic?: string;
  home_name?: string;
  /** The session that took over from it as the main one of its topic. */
  replaced_by?: string;
  /** How far any client has seen the session (single user). */
  seen_at?: string;
  /** Full ABP session object. */
  session: Session;
  /** ABP timeline generation and event log for replay. */
  epoch: number;
  seq: number;
  events: EventEnvelope[];
  turns: Turn[];
  items: Item[];
  interactions: Interaction[];
  inputs: PendingInput[];
  /** Full uncut text for `item/content`, keyed by `${itemId}:${field}`. */
  fullContent: Map<string, string>;
  status?: SessionStatus;
  /** Terminal scrollback bytes and size. */
  terminal: {
    cols: number;
    rows: number;
    controllerConn?: string;
    draft?: string;
    scrollback: Uint8Array;
  };
  /** Preview tokens for rewind / fork. */
  previews: Map<string, { kind: "rewind" | "fork"; seq: number; at?: string; to?: string; returnsText?: string }>;
}

export interface MockTopic extends Omit<SessionTopic, "open" | "waiting" | "closed"> {
  /** Its counts as last pushed. */
  pushed?: string;
}

export interface MockRequestRecord {
  request_id: string;
  caller: string;
  op: string;
  fingerprint: string;
  state: RequestState;
  result?: JsonValue;
  error?: JsonValue;
}

export interface MockFsEntry {
  editLimit?: number;
  /** A directory and its checkouts survive removal from a device's registry. */
  projects?: Map<string, MockWorkspace>;
  /** Local and remote refs of a Git directory, including branches without a checkout. */
  branches?: { name: string; remote?: string }[];
  path: string;
  kind: "file" | "dir" | "link";
  content?: string;
  mtime: string;
  git?: "A" | "M" | "D" | "U";
  diffLines?: string[];
}

export type MockWorkspace = CoveWorkspace & { position: number };

export interface MockState {
  now: () => number;
  nextSeq: number;
  hubVersion: string;
  hubUnreachable: boolean;
  apiRange: { min: number; max: number };
  /** The modules `_cove/hello` lists; the operations and routes of the others answer `module_disabled`. */
  modules: string[];
  minClient: { desktop: string; ios: string };
  latestClient: LatestClient | undefined;
  setupDone: boolean;
  persistDir?: string;
  persistAuth?: () => void;
  domain: Domain;
  /** One-time pairing codes by code (a used code stays so it answers `code_invalid`). */
  pairingCodes: Map<string, MockPairingCode>;
  /** Failed pairing attempts by source address: the same wait the real hub gives (`api.md` §5.1). */
  pairFailures: Map<string, { failures: number; last_failure_ms: number; blocked_until_ms: number }>;
  credentials: Map<string, MockCredential>;
  devices: Map<string, Device>;
  deviceHardwareIds: Map<string, string>;
  workspaces: Map<string, MockWorkspace>;
  sessions: Map<string, MockSessionRecord>;
  providers: Map<string, Provider>;
  removedServices: Set<string>;
  models: Map<string, ProviderModel>;
  topics: Map<string, MockTopic>;
  inbox: Map<string, MockInboxEntry>;
  tasks: Map<string, CoveTask>;
  taskRuns: Map<string, TaskRun[]>;
  plugins: MockPlugins;
  notifyPrefs: NotifyPrefs;
  notifications: Posted[];
  uploads: Map<string, MockUpload>;
  files: Map<string, MockFile>;
  downloads: Map<string, MockDownload>;
  requests: Map<string, MockRequestRecord>;
  fs: Map<string, MockFsEntry>;
  fsUploads: Map<string, { session: string; path: string; chunks: Buffer[]; total: number; offset: number }>;
  fsWatches: Map<string, { watch: string; conn: string; session: string; path: string }>;
  audit: { id: string; at: string; actor: CoveActor; op: string; session?: string; target?: string; outcome: "ok" | "error"; error?: string; request_id?: string }[];
  topicLog: TopicLog;
  scenarios: Set<string>;
}

export const DEFAULT_NOTIFY_PREFS: NotifyPrefs = { pending: true, done: true, error: true, sound: true };

/** How long the mock's node join codes and download links live. */
export const TEN_MINUTES_MS = 10 * 60_000;

/** The session with `sessionId`; every mock handler answers `not_found` for an unknown one. */
export function sessionOf(state: MockState, sessionId: string): MockSessionRecord {
  const rec = state.sessions.get(sessionId);
  if (!rec) throw new MockError("not_found", `session ${sessionId} not found`);
  return rec;
}

function requireNode(state: MockState, deviceId: string) {
  const device = state.devices.get(deviceId);
  if (!device?.node) throw new MockError("not_found", `device ${deviceId} has no node`);
  return { device, node: device.node };
}

function checkOnline(node: NonNullable<Device["node"]>): void {
  if (!node.online) throw new MockError("host_unreachable", "device node is offline");
}

export function requireOnlineNode(state: MockState, deviceId: string): Device {
  const { device, node } = requireNode(state, deviceId);
  checkOnline(node);
  return device;
}

/** Like the hub, check the cached probe before contacting the node. */
export function requireLaunchAgent(state: MockState, deviceId: string, agent: string, externalAuth: boolean) {
  const { device, node } = requireNode(state, deviceId);
  const probe = node.agents.find((entry) => entry.agent === agent);
  const reasons = probe ? agentUnavailableReasons(probe, externalAuth) : ["not_installed"];
  if (!probe || reasons.length) throw new MockError("agent_unavailable", `agent ${agent} unavailable`, { agent, device: device.id, reasons });
  checkOnline(node);
  return { device, agentInfo: probe };
}

/** One session's list entry changed: numbers it and tells every connection watching `sessions`. */
export function broadcastSession(state: MockState, listeners: HubListeners, rec: MockSessionRecord): void {
  if (rec.worktree) {
    const ws = [...state.workspaces.values()].find((ws) => ws.device === rec.device && ws.worktrees.some((wt) => wt.id === rec.worktree?.id));
    const wt = ws?.worktrees.find((wt) => wt.id === rec.worktree?.id);
    if (ws && wt) {
      const live = [...state.sessions.values()].filter((s) => !s.archived_at && s.worktree?.id === wt.id).length;
      if (wt.live_sessions !== live) {
        wt.live_sessions = live;
        listeners.onTopicChange("worktrees", undefined, state.topicLog.append({ upserts: [ws] }, "worktrees"));
      }
    }
  }
  const change = state.topicLog.append({ upserts: [coveSessionView(rec)] }, "sessions");
  listeners.onTopicChange("sessions", undefined, change);
  if (state.modules.includes("inbox")) syncInbox(state, listeners, rec);
  const topic = rec.topic === undefined ? undefined : state.topics.get(rec.topic);
  if (topic && topic.pushed !== countsOf(state, topic)) broadcastTopic(state, listeners, topic);
}

export function topicView(state: MockState, { pushed: _, ...topic }: MockTopic): SessionTopic {
  const inside = [...state.sessions.values()].filter((rec) => rec.topic === topic.id);
  const open = inside.filter((rec) => !rec.archived_at);
  return { ...topic, open: open.length, waiting: open.filter((rec) => rec.session.state.activity === "waiting").length, closed: inside.length - open.length };
}

function countsOf(state: MockState, topic: MockTopic): string {
  const { open, waiting, closed } = topicView(state, topic);
  return `${open} ${waiting} ${closed}`;
}

export function broadcastTopic(state: MockState, listeners: HubListeners, topic: MockTopic): void {
  topic.pushed = countsOf(state, topic);
  listeners.onTopicChange("session_topics", undefined, state.topicLog.append({ upserts: [topicView(state, topic)] }, "session_topics"));
}

/** The topic a session `by` opens joins: its creator's. */
export function topicOf(state: MockState, by: CoveActor): { readonly topic?: string } {
  const topic = by.kind === "agent" ? state.sessions.get(by.session)?.topic : undefined;
  return topic === undefined ? {} : { topic };
}

/** The actor a connection's call is made as. */
export function actorOf(caller: { readonly deviceId: string; readonly clientId: string; readonly agentSession?: string | undefined }): CoveActor {
  if (caller.agentSession) return { kind: "agent", session: caller.agentSession };
  return { kind: "device", device: caller.deviceId, client: caller.clientId };
}

/** Deterministic UUIDv7-shaped id generator (never touches Math.random when called sequentially). */
export function nextId(state: MockState, prefix = "0190a8f0"): string {
  state.nextSeq += 1;
  const n = state.nextSeq.toString(16).padStart(12, "0");
  return `${prefix}-0000-7000-8000-${n}`;
}

export function nowIso(state: MockState): string {
  return isoAt(state.now());
}

/** Derives a caller-scoped `Device` view (`local`, `clients[].current`). */
export function deviceView(device: Device, clientId: string, clientDeviceId: string): Device {
  return {
    ...device,
    ...(device.node ? { node: { ...device.node, agents: agentsInPickerOrder(device.node.agents) } } : {}),
    clients: device.clients.map((c) => ({ ...c, current: c.id === clientId })),
    local: device.id === clientDeviceId,
  };
}

/** Derives the ABP `SessionSummary` from a `MockSessionRecord`. */
export function summaryOf(rec: MockSessionRecord): SessionSummary {
  const s = rec.session;
  const openInteractions = rec.interactions.filter((i) => i.state === "pending" || i.state === "resolving").length;
  const pendingInputs = rec.inputs.filter((i) => i.state === "queued" || i.state === "sending" || i.state === "unknown").length;
  const lastTurn = rec.turns.at(-1);
  let lastTurnPreview: SessionSummary["last_turn"];
  if (lastTurn) {
    const turnItems = rec.items.filter((it) => it.turn === lastTurn.id);
    const firstUser = turnItems.find((it) => it.body.type === "user_message");
    const lastAgent = [...turnItems].reverse().find((it) => it.body.type === "agent_message");
    const prompt = firstUser && firstUser.body.type === "user_message" ? String(firstUser.body.text).slice(0, 280) : undefined;
    const reply = lastAgent && lastAgent.body.type === "agent_message" ? String(lastAgent.body.text).slice(0, 280) : undefined;
    lastTurnPreview = {
      status: lastTurn.status,
      ...(lastTurn.ended_at === undefined ? {} : { ended_at: lastTurn.ended_at }),
      ...(prompt === undefined ? {} : { prompt }),
      ...(reply === undefined ? {} : { reply }),
    };
  }
  const modelOpt = s.config?.find((c) => c.id === "model");
  return {
    id: s.id,
    ...(s.host === undefined ? {} : { host: s.host }),
    agent: s.agent,
    source: s.source,
    ...(s.workspace === undefined ? {} : { workspace: s.workspace }),
    ...(s.title === undefined ? {} : { title: s.title }),
    ...(s.title_source === undefined ? {} : { title_source: s.title_source }),
    state: s.state,
    ...(s.origin === undefined ? {} : { origin: s.origin }),
    ...(s.parent === undefined ? {} : { parent: s.parent }),
    created_at: s.created_at,
    updated_at: s.updated_at,
    last_activity_at: s.last_activity_at,
    ...(s.archived_at === undefined ? {} : { archived_at: s.archived_at }),
    ...(s.ext === undefined ? {} : { ext: s.ext }),
    ...(modelOpt?.value === undefined ? {} : { model: modelOpt.value }),
    pending_interactions: openInteractions,
    pending_inputs: pendingInputs,
    ...(lastTurnPreview === undefined ? {} : { last_turn: lastTurnPreview }),
    read_only: !Object.hasOwn(s.capabilities, "session.prompt@1") && !Object.hasOwn(s.capabilities, "terminal.input@1"),
  };
}

/** Derives a `CoveSession` entry for `_cove/session/list` and `sessions` topic pushes. Every client sees every session. */
export function coveSessionView(rec: MockSessionRecord): CoveSession {
  const background = backgroundSummary(
    rec.session.state,
    rec.interactions.some((card) => card.state === "pending" && card.subagent !== undefined),
  );
  return {
    summary: summaryOf(rec),
    ...(background && { background }),
    device: rec.device,
    created_by: rec.created_by,
    ...(rec.origin === undefined ? {} : { origin: rec.origin }),
    ...(rec.service === undefined ? {} : { service: rec.service }),
    ...(rec.worktree === undefined ? {} : { worktree: rec.worktree }),
    branch_gone: rec.branch_gone,
    opened_at: rec.opened_at,
    ...(rec.archived_at === undefined ? {} : { archived_at: rec.archived_at }),
    ...(rec.seen_at === undefined ? {} : { seen_at: rec.seen_at }),
    ...(rec.pending_switch === undefined ? {} : { pending_switch: rec.pending_switch }),
    ...(rec.home_topic && { home_topic: rec.home_topic, home_name: rec.home_name }),
    ...(rec.topic === undefined ? {} : { topic: rec.topic }),
    ...(rec.replaced_by === undefined ? {} : { replaced_by: rec.replaced_by }),
  };
}

/** Representative installed model catalogues, using each agent's native values. */
const MODELS: Record<string, [string, string][]> = {
  "claude-code": [
    ["opus", "Opus"],
    ["fable", "Fable"],
    ["sonnet", "Sonnet"],
    ["haiku", "Haiku"],
  ],
  codex: [
    ["gpt-6.2-sol", "GPT-6.2 Sol"],
    ["gpt-6.2-sol-mini", "GPT-6.2 Sol mini"],
  ],
  agy: [
    ["gemini-4-neon", "Gemini 4 Neon"],
    ["gemini-4-carbon", "Gemini 4 Carbon"],
  ],
};

/** The launch settings offered by the mock agents. */
export function mockAgentConfig(agent: string): ConfigOption[] {
  const models = MODELS[agent];
  if (!models?.[0]) return [];
  return [
    {
      id: "model",
      category: "model",
      label: "Model",
      value: models[0][0],
      value_source: "reported",
      choices: models.map(([value, label]) => ({ value, label })),
      settable: true,
      applies: "now",
    },
    {
      id: "effort",
      category: "effort",
      label: "Reasoning effort",
      value: "high",
      value_source: "launch",
      choices: [{ value: "low" }, { value: "medium" }, { value: "high" }],
      settable: true,
      applies: "now",
    },
    {
      id: "mode",
      category: "mode",
      label: "Permission Mode",
      value: "ask",
      value_source: "reported",
      choices: [
        { value: "ask", label: "Ask" },
        { value: "edits", label: "Auto-accept edits" },
        { value: "plan", label: "Plan" },
        { value: "bypass", label: "Bypass" },
      ],
      settable: true,
      applies: "now",
    },
  ];
}

export function nodeHost(device: Device): HostInfo["host"] {
  const id = device.node?.host_id;
  if (!id) throw new Error(`mock node on ${device.id} is missing its host id`);
  return { id, name: device.name };
}

export function hostInfoOf(device: Device): HostInfo | undefined {
  if (!device.node) return undefined;
  const agents = device.node.agents.map((a) => {
    const unavailableReasons = agentUnavailableReasons(a);
    const config = mockAgentConfig(a.agent);
    return {
      id: a.agent,
      name: a.name,
      config,
      ...(a.version === undefined ? {} : { version: a.version }),
      support: "supported",
      ...(unavailableReasons.length > 0 ? { unavailable: { reasons: unavailableReasons } } : {}),
    };
  });

  const capabilities: Capabilities = {
    "bridge.sessions@1": {},
    "bridge.lifecycle@1": { agents: toJson(agents) },
    "bridge.hosted_store@1": {},
  };

  return {
    host: nodeHost(device),
    status: device.node.online ? "connected" : "unreachable",
    ...(device.node.last_seen_at === undefined ? {} : { last_seen_at: device.node.last_seen_at }),
    protocol_version: "draft",
    capabilities,
    mirror: true,
    hosted: true,
  };
}

/** Standard capabilities for a mock interactive agent session (or terminal-only session). */
export function sessionCapabilities(terminalOnly: boolean): Capabilities {
  if (terminalOnly) {
    return {
      "session.meta@1": {},
      "terminal.view@1": {},
      "terminal.input@1": {},
    };
  }
  return {
    "session.meta@1": {},
    "session.prompt@1": {},
    "session.queue@1": { recall: "all", joins: "next_turn", interrupt: "return" },
    "session.queue_edit@1": {},
    "session.steering@1": { joins: "immediate" },
    "session.interrupt@1": {},
    "session.rewind@1": { files: true },
    "session.fork@1": { at_turn: true },
    "session.config@1": {},
    "session.commands@1": {},
    "session.actions@1": {},
    "session.status@1": {},
    "stream.delta@1": {},
    "input.attachments@1": {
      images: true,
      files: true,
      image_formats: ["image/png", "image/jpeg", "image/webp", "image/gif"],
      image_max_bytes: 5 * 1024 * 1024,
      max_count: 10,
    },
    "input.mentions@1": {},
    "interaction.permission@1": { accepts_reason: true },
    "interaction.question@1": { multi_select: true, multi_question: true, free_text: true },
    "interaction.plan_approval@1": { accepts_reason: true },
    "interaction.form@1": {},
    "interaction.edit_input@1": {},
    "interaction.release@1": {},
    "item.full_content@1": {},
    "history.fold@1": {},
    "terminal.view@1": {},
    "terminal.input@1": {},
  };
}

/** Extracts text parts joined by newline for display/matching. */
export function partsText(parts: readonly InputPart[]): string {
  return parts
    .map((p) => {
      if (p.type === "text") return p.text;
      if (p.type === "file") return `@${p.path}`;
      return p.name ? `[${p.type}: ${p.name}]` : `[${p.type}]`;
    })
    .join("\n");
}

/**
 * Withdraws every notification of `sessionId` still up: the session was seen (`session/mark_seen`, or a
 * client in front reporting it on screen). The hub withdraws what happened before the time seen; every
 * notification the mock holds is older than the moment it is seen.
 */
export function withdrawSeen(state: MockState, listeners: HubListeners, sessionId: string): void {
  const ids = state.notifications.filter((p) => p.session === sessionId).map((p) => p.id);
  if (ids.length === 0) return;
  state.notifications = state.notifications.filter((p) => p.session !== sessionId);
  listeners.onNotifyWithdrawn(ids);
}

/** Broadcast sink hooks registered by `MockHub` to notify connected sockets when state mutates. */
export interface HubListeners {
  onTopicChange(topic: Topic, key: string | undefined, change: ReturnType<TopicLog["append"]>): void;
  onSessionEvent(sessionId: string, envelope: EventEnvelope): void;
  onSessionStatus(sessionId: string, status: SessionStatus): void;
  onNotification(method: string, params: Record<string, unknown>): void;
  hasNotifyStream(clientId: string): boolean;
  onNotifyPosted(posted: Posted): void;
  onNotifyWithdrawn(ids: string[]): void;
  onCloseConnections(reason: "credential_revoked" | "hub_restarting"): void;
  onCloseClientConnections(clientId: string, reason: "credential_revoked"): void;
}
