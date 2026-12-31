// Deterministic seed dataset and `--scenario` mutations for the mock hub.
// All names, paths, repos and credentials are fictional development fixtures (never real user data).
import { type Interaction, type Item, type Session, type Turn, utf8Encode } from "@agent-bridge/protocol";
import {
  COVE_API_VERSION,
  type CoveActor,
  type CoveTask,
  DEFAULT_MODULES,
  type Device,
  type Domain,
  type HubModule,
  PAIRING_CODE_TTL_MS,
  type Posted,
  PROVIDER_EXAMPLES,
  type Provider,
  type ProviderModel,
  SETTING_DEFAULTS,
  type TaskRun,
} from "@cove/backend/ops";
import { syncInbox } from "./inbox.js";
import { loadPersistedAuth, savePersistedAuth } from "./persist.js";
import { seedPlugins } from "./plugins.js";
import { isoAt, TopicLog, toJson } from "./protocol.js";
import type { HubListeners, MockFsEntry, MockWorkspace } from "./state.js";
import { DEFAULT_NOTIFY_PREFS, type MockSessionRecord, type MockState, mockAgentConfig, nextId, nodeHost, sessionCapabilities } from "./state.js";
import { runFields } from "./tasks.js";
import { setHomes } from "./topic-homes.js";
import { gather } from "./topics.js";

/** The mock answers the operations of every module but the IM channel. */
export const MOCK_MODULES: readonly HubModule[] = DEFAULT_MODULES;

export const MOCK_DEFAULTS = {
  host: "127.0.0.1",
  port: 47601,
  /** Seeded one-time pairing codes (`POST /auth/pair`), valid for 10 minutes of mock time. */
  pairingCode: "cvt_mock_pair_0001",
  secondPairingCode: "cvt_mock_pair_0002",
  hubId: "0190a8f0-0000-7000-8000-000000000001",
  deviceMiniId: "0190a8f0-0000-7000-8000-000000000020",
  deviceMbpId: "0190a8f0-0000-7000-8000-000000000021",
  deviceBuildId: "0190a8f0-0000-7000-8000-000000000022",
  devicePhoneId: "0190a8f0-0000-7000-8000-000000000023",
  clientDesktopId: "0190a8f0-0000-7000-8000-000000000030",
  clientIosId: "0190a8f0-0000-7000-8000-000000000031",
  defaultToken: "cove-mock-token-desktop",
  baseTimeMs: Date.UTC(2026, 11, 7, 2, 0, 0),
  /** The `comms` scenario: a session whose agent created two peers (one archived) and got a letter back. */
  commsLeadId: "0190a8f3-0000-7000-8000-000000000301",
  commsReviewerId: "0190a8f3-0000-7000-8000-000000000302",
  commsSpikeId: "0190a8f3-0000-7000-8000-000000000303",
  /** The `topics` scenario: the topic those three are in. */
  topicId: "0190a8f3-0000-7000-8000-000000000304",
  fingerprint: "P5ocDl0nuERh8Mmj59JbGEasD5PS51sYxAlvo7HifUI=",
} as const;

export const MOCK_ADDRESS = `${MOCK_DEFAULTS.host}:${MOCK_DEFAULTS.port}`;

export interface SeedOptions {
  readonly now?: () => number;
  readonly addrs?: readonly string[];
  readonly fingerprint?: string;
  readonly minDesktop?: string;
  readonly minIos?: string;
  readonly latestClient?: MockState["latestClient"];
  readonly apiMin?: number;
  readonly apiMax?: number;
  readonly persistDir?: string;
  readonly scenarios?: readonly string[];
}

const SOURCE = { decoder: "mock/terminal", decoder_version: "1.0.0", channel: "transcript" } as const;

function makeSessionRecord(opts: {
  id: string;
  device: Device;
  actor: CoveActor;
  agent: { id: string; name: string; version: string };
  workspace: { id: string; name: string; repoIdentity: string; branch: string; worktreeId: string; path: string; primary?: boolean };
  title: string;
  openedAt: string;
  lastActivityAt: string;
  seenAt?: string;
  archivedAt?: string;
  branchGone?: boolean;
  terminalOnly?: boolean;
  activity: "idle" | "working" | "waiting" | "unknown";
  waitingOn?: "permission" | "question" | "plan_approval" | "form";
  error?: { name: string; message: string };
  turns: Turn[];
  items: Item[];
  interactions?: Interaction[];
  fullContent?: Record<string, string>;
  origin?: { task: string; run: string };
  /** The name given with `cove create --name` (`ext._cove.name`). */
  name?: string;
}): MockSessionRecord {
  const terminalOnly = opts.terminalOnly ?? false;
  const presence = opts.archivedAt ? "exited" : "live";
  const session: Session = {
    id: opts.id,
    host: nodeHost(opts.device),
    agent: { id: opts.agent.id, name: opts.agent.name, version: opts.agent.version, support: "supported" },
    source: "terminal",
    workspace: {
      id: opts.workspace.id,
      name: opts.workspace.name,
      repo: { name: opts.workspace.name, identity: opts.workspace.repoIdentity },
      branch: opts.workspace.branch,
      worktree: { id: opts.workspace.worktreeId, name: opts.workspace.branch, primary: opts.workspace.primary ?? false },
    },
    title: opts.title,
    title_source: "auto",
    origin: { kind: "new" },
    ...(presence === "live" ? { run: { id: `run-${opts.id}`, started_at: opts.openedAt, writable: true } } : {}),
    state: {
      presence,
      activity: presence === "exited" ? "idle" : opts.activity,
      ...(opts.waitingOn ? { waiting_on: opts.waitingOn } : {}),
      // As the bridge keeps it: the running turn, also while it waits on a card.
      ...((opts.activity === "working" || opts.activity === "waiting") && opts.turns.at(-1)?.status === "running" ? { turn: opts.turns.at(-1)?.id } : {}),
      since: opts.lastActivityAt,
      fresh: true,
      evidence: "hook",
      ...(opts.error ? { error: opts.error } : {}),
      record: terminalOnly ? "none" : "following",
    },
    config: terminalOnly ? [] : mockAgentConfig(opts.agent.id),
    commands: terminalOnly
      ? []
      : [
          { name: "compact", description: "Compact the context", source: "builtin" },
          { name: "review", description: "Review pending changes", source: "builtin" },
          { name: "goal", description: "Set a session goal", input_hint: "<goal>", source: "builtin" },
        ],
    actions: terminalOnly
      ? []
      : [
          { id: "compact", kind: "compact", label: "Compact", available: true },
          { id: "set_goal", kind: "set_goal", label: "Set Goal", available: true, params: [{ id: "goal", label: "Goal", type: "text", required: true }] },
        ],
    resumable: true,
    capabilities: sessionCapabilities(terminalOnly),
    created_at: opts.openedAt,
    updated_at: opts.lastActivityAt,
    last_activity_at: opts.lastActivityAt,
    ...(opts.archivedAt ? { archived_at: opts.archivedAt } : {}),
    ext: {
      _cove: toJson({
        created_by: opts.actor,
        ...(opts.name ? { name: opts.name } : {}),
        worktree: opts.workspace.worktreeId,
        ...(opts.origin ? { origin: opts.origin } : {}),
      }),
    },
  };

  const banner = `\x1b[32m${opts.device.name}\x1b[0m:\x1b[34m${opts.workspace.path}\x1b[0m (${opts.workspace.branch})\r\n> `;
  return {
    id: opts.id,
    device: opts.device.id,
    created_by: opts.actor,
    ...(opts.origin ? { origin: opts.origin } : {}),
    worktree: { id: opts.workspace.worktreeId, path: opts.workspace.path, branch: opts.workspace.branch },
    branch_gone: opts.branchGone ?? false,
    opened_at: opts.openedAt,
    ...(opts.archivedAt ? { archived_at: opts.archivedAt } : {}),
    ...(opts.seenAt ? { seen_at: opts.seenAt } : {}),
    session,
    epoch: 1,
    seq: Math.max(1, opts.items.length + opts.turns.length),
    events: [],
    turns: opts.turns,
    items: opts.items,
    interactions: opts.interactions ?? [],
    inputs: [],
    fullContent: new Map(Object.entries(opts.fullContent ?? {})),
    terminal: { cols: 100, rows: 30, scrollback: utf8Encode(banner) },
    previews: new Map(),
  };
}

/** Creates a complete, schema-valid initial mock hub state and applies any requested scenarios. */
export function createSeedState(options: SeedOptions = {}): MockState {
  const now = options.now ?? (() => MOCK_DEFAULTS.baseTimeMs);
  const t0 = now();
  const ts = (offsetMin: number) => isoAt(t0 + offsetMin * 60_000);
  const addrs = options.addrs ? [...options.addrs] : [MOCK_ADDRESS];
  const fingerprint = options.fingerprint ?? MOCK_DEFAULTS.fingerprint;

  const domain: Domain = {
    hub_id: MOCK_DEFAULTS.hubId,
    name: "Studio",
    hub_version: "0.2.0",
    install: "docker",
    addrs,
    fingerprint,
    settings: {
      backup: {
        value: {
          auto: SETTING_DEFAULTS.backup.auto,
          path: "/var/lib/cove/backups",
          keep_daily: SETTING_DEFAULTS.backup.keep_daily,
          keep_weekly: SETTING_DEFAULTS.backup.keep_weekly,
        },
        version: 1,
      },
      connection: {
        value: {
          attachment_max_bytes: SETTING_DEFAULTS.connection.attachment_max_bytes,
        },
        version: 1,
      },
      automations: { value: { ...SETTING_DEFAULTS.automations }, version: 1 },
    },
    update: {},
    backup: {
      running: false,
      last: { at: ts(-60 * 5), ok: true, size_bytes: 19_293_798 },
    },
    recovery_method: "random",
  };

  const devMini: Device = {
    id: MOCK_DEFAULTS.deviceMiniId,
    name: "Mac mini",
    platform: "macos",
    arch: "arm64",
    os_version: "26.1",
    model: "Mac mini",
    is_hub: true,
    hub: { version: "0.2.0", install: "docker" },
    node: {
      host_id: "0190a8f0-0000-7000-8000-000000000040",
      version: "0.2.0",
      online: true,
      last_seen_at: ts(0),
      agents: [
        {
          agent: "claude-code",
          name: "Claude Code",
          installed: true,
          installable: true,
          version: "2.1.12",
          login: { state: "ok", method: "subscription", account: "alex@example.test" },
          checked_at: ts(-2),
        },
        { agent: "codex", name: "Codex", installed: true, installable: true, version: "0.174.0", login: { state: "ok", method: "subscription", account: "alex@example.test" }, checked_at: ts(-2) },
        { agent: "agy", name: "agy", installed: true, installable: true, version: "1.5.30", login: { state: "required" }, checked_at: ts(-2) },
        { agent: "shell", name: "Shell", installed: true, installable: false, version: "5.9", login: { state: "ok" }, checked_at: ts(-2) },
      ],
    },
    clients: [],
    resources: {
      cpu: { per_core: [22, 31, 18, 25, 19, 28, 15, 20], load: [1.4, 1.2, 1.1] },
      memory: { used_bytes: 12 * 1024 ** 3, total_bytes: 32 * 1024 ** 3 },
      disk: { used_bytes: 210 * 1024 ** 3, total_bytes: 512 * 1024 ** 3, free_bytes: 302 * 1024 ** 3 },
      uptime_s: 86400 * 6,
      sampled_at: ts(0),
    },
    online: true,
    last_seen_at: ts(0),
    local: false,
    version: 1,
  };

  const devMbp: Device = {
    id: MOCK_DEFAULTS.deviceMbpId,
    name: "MacBook Pro",
    platform: "macos",
    arch: "arm64",
    os_version: "26.1",
    model: "MacBook Pro",
    is_hub: false,
    node: {
      host_id: "0190a8f0-0000-7000-8000-000000000041",
      version: "0.2.0",
      online: true,
      last_seen_at: ts(0),
      agents: [
        {
          agent: "claude-code",
          name: "Claude Code",
          installed: true,
          installable: true,
          version: "2.1.12",
          login: { state: "ok", method: "subscription", account: "alex@example.test" },
          checked_at: ts(-1),
        },
        { agent: "codex", name: "Codex", installed: true, installable: true, version: "0.174.0", login: { state: "ok", method: "subscription", account: "alex@example.test" }, checked_at: ts(-1) },
        { agent: "agy", name: "agy", installed: true, installable: true, version: "1.5.30", login: { state: "ok", method: "subscription" }, checked_at: ts(-1) },
        { agent: "shell", name: "Shell", installed: true, installable: false, version: "5.9", login: { state: "ok" }, checked_at: ts(-1) },
      ],
    },
    clients: [
      {
        id: MOCK_DEFAULTS.clientDesktopId,
        kind: "desktop",
        app_version: "0.2.0",
        paired_at: ts(-60 * 24 * 10),
        last_seen_at: ts(0),
        online: true,
        current: true,
      },
    ],
    resources: {
      cpu: { per_core: [45, 72, 30, 58, 41, 33, 29, 36], load: [2.8, 2.3, 2.0] },
      memory: { used_bytes: 26 * 1024 ** 3, total_bytes: 36 * 1024 ** 3 },
      disk: { used_bytes: 420 * 1024 ** 3, total_bytes: 1000 * 1024 ** 3, free_bytes: 580 * 1024 ** 3 },
      uptime_s: 86400 * 2,
      sampled_at: ts(0),
    },
    online: true,
    last_seen_at: ts(0),
    local: true,
    version: 1,
  };

  const devBuild: Device = {
    id: MOCK_DEFAULTS.deviceBuildId,
    name: "build-01",
    platform: "linux",
    arch: "x64",
    os_version: "Ubuntu 24.04",
    is_hub: false,
    node: {
      host_id: "0190a8f0-0000-7000-8000-000000000042",
      version: "0.2.0",
      online: true,
      last_seen_at: ts(0),
      agents: [
        { agent: "claude-code", name: "Claude Code", installed: true, installable: true, version: "2.1.12", login: { state: "ok", method: "key" }, checked_at: ts(-3) },
        { agent: "codex", name: "Codex", installed: false, installable: true, login: { state: "required" }, checked_at: ts(-3) },
        { agent: "shell", name: "Shell", installed: true, installable: false, version: "5.2", login: { state: "ok" }, checked_at: ts(-3) },
      ],
    },
    clients: [],
    resources: {
      cpu: { per_core: [12, 18, 10, 14], load: [0.6, 0.5, 0.4] },
      memory: { used_bytes: 18 * 1024 ** 3, total_bytes: 64 * 1024 ** 3 },
      disk: { used_bytes: 140 * 1024 ** 3, total_bytes: 500 * 1024 ** 3, free_bytes: 360 * 1024 ** 3 },
      uptime_s: 86400 * 19,
      sampled_at: ts(0),
    },
    online: true,
    last_seen_at: ts(0),
    local: false,
    version: 1,
  };

  const devPhone: Device = {
    id: MOCK_DEFAULTS.devicePhoneId,
    name: "iPhone",
    platform: "ios",
    os_version: "26.1",
    model: "iPhone",
    is_hub: false,
    clients: [
      {
        id: MOCK_DEFAULTS.clientIosId,
        kind: "ios",
        app_version: "0.2.0",
        paired_at: ts(-60 * 24 * 5),
        last_seen_at: ts(-15),
        online: false,
        current: false,
      },
    ],
    online: false,
    last_seen_at: ts(-15),
    local: false,
    version: 1,
  };

  for (const device of [devMini, devMbp, devBuild]) {
    for (const agent of device.node?.agents ?? []) {
      if (!agent.installed) continue;
      const choices = mockAgentConfig(agent.agent);
      const effort = choices.find((o) => o.category === "effort");
      agent.models = (choices.find((o) => o.category === "model")?.choices ?? []).map(({ value: name }) => ({
        name,
        efforts: effort?.choices?.map((o) => o.value) ?? [],
        default_effort: effort?.value ?? null,
        image_input: true,
      }));
    }
  }

  const wsHarborMini: MockWorkspace = {
    position: 0,
    id: "0190a8f0-0000-7000-8000-000000000100",
    device: devMini.id,
    kind: "git",
    name: "harbor",
    path: "/home/dev/code/harbor",
    repo: { name: "harbor", identity: "git:harbor" },
    worktrees_dir: "/home/dev/.cove/worktrees/harbor",
    worktrees: [
      { id: "0190a8f0-0000-7000-8000-000000000101", name: "harbor", path: "/home/dev/code/harbor", branch: "main", main: true, live_sessions: 3 },
      { id: "0190a8f0-0000-7000-8000-000000000102", name: "fix-retry-backoff", path: "/home/dev/code/harbor.worktrees/fix-retry-backoff", branch: "fix/retry-backoff", main: false, live_sessions: 1 },
      { id: "0190a8f0-0000-7000-8000-000000000103", name: "feat-export-csv", path: "/home/dev/code/harbor.worktrees/feat-export-csv", branch: "feat/export-csv", main: false, live_sessions: 1 },
      { id: "0190a8f0-0000-7000-8000-000000000104", name: "chore-deps", path: "/home/dev/code/harbor.worktrees/chore-deps", branch: "chore/deps", main: false, uncommitted: 3, live_sessions: 0 },
    ],
  };

  const wsLanternMbp: MockWorkspace = {
    position: 0,
    id: "0190a8f0-0000-7000-8000-000000000110",
    device: devMbp.id,
    kind: "git",
    name: "lantern",
    path: "/home/dev/code/lantern",
    repo: { name: "lantern", identity: "git:lantern" },
    worktrees_dir: "/home/dev/.cove/worktrees/lantern",
    worktrees: [
      { id: "0190a8f0-0000-7000-8000-000000000111", name: "lantern", path: "/home/dev/code/lantern", branch: "main", main: true, live_sessions: 1 },
      { id: "0190a8f0-0000-7000-8000-000000000112", name: "feat-plugin-api", path: "/home/dev/code/lantern.worktrees/feat-plugin-api", branch: "feat/plugin-api", main: false, live_sessions: 1 },
    ],
  };

  const wsFieldBuild: MockWorkspace = {
    position: 0,
    id: "0190a8f0-0000-7000-8000-000000000120",
    device: devBuild.id,
    kind: "git",
    name: "fieldnotes",
    path: "/srv/dev/fieldnotes",
    repo: { name: "fieldnotes", identity: "git:fieldnotes" },
    worktrees_dir: "/srv/dev/.cove/worktrees/fieldnotes",
    worktrees: [{ id: "0190a8f0-0000-7000-8000-000000000121", name: "fieldnotes", path: "/srv/dev/fieldnotes", branch: "main", main: true, live_sessions: 1 }],
  };

  const actorAlex: CoveActor = { kind: "device", device: devMbp.id, client: MOCK_DEFAULTS.clientDesktopId };
  const longOutputLines = Array.from({ length: 45 }, (_, i) => `test/retry.test.ts:${i + 1} PASS jitter bound within [0.5, 1.5]`).join("\n");

  const s01 = makeSessionRecord({
    id: "0190a8f0-0000-7000-8000-000000000201",
    device: devMini,
    actor: actorAlex,
    agent: { id: "claude-code", name: "Claude Code", version: "2.1.12" },
    workspace: {
      id: wsHarborMini.id,
      name: "harbor",
      repoIdentity: "git:harbor",
      branch: "fix/retry-backoff",
      worktreeId: "0190a8f0-0000-7000-8000-000000000102",
      path: "/home/dev/code/harbor.worktrees/fix-retry-backoff",
    },
    title: "Add jitter to retry backoff",
    openedAt: ts(-30),
    lastActivityAt: ts(-6),
    seenAt: ts(-10),
    activity: "waiting",
    waitingOn: "permission",
    turns: [{ id: "t1", pos: 1, initiator: { kind: "user" }, status: "running", started_at: ts(-30) }],
    items: [
      {
        id: "i1",
        turn: "t1",
        pos: 2,
        rev: 1,
        actor: { kind: "user" },
        created_at: ts(-30),
        final: true,
        fallback: "Add full jitter to retry backoff and run the test suite.",
        body: { type: "user_message", text: "Add full jitter to retry backoff and run the test suite.", delivery: "prompt", origin: "client" },
        source: SOURCE,
        ext: { _cove: toJson({ from: actorAlex }) },
      },
      {
        id: "i2",
        turn: "t1",
        pos: 3,
        rev: 1,
        actor: { kind: "agent" },
        created_at: ts(-12),
        final: true,
        fallback: "Updated `src/retry.ts` to apply decorrelated jitter. Running `git push` next.",
        body: { type: "agent_message", text: "Updated `src/retry.ts` to apply decorrelated jitter. Ready to push the branch.", phase: "commentary" },
        source: SOURCE,
      },
      {
        id: "i3",
        turn: "t1",
        pos: 4,
        rev: 1,
        actor: { kind: "tool" },
        created_at: ts(-6),
        final: false,
        fallback: "Run git push origin fix/retry-backoff",
        body: {
          type: "tool_call",
          call_id: "call-1",
          name: "Bash",
          kind: "execute",
          title: "Run git push origin fix/retry-backoff",
          status: "pending",
          input: { command: "git push origin fix/retry-backoff" },
          interaction: "int-perm-1",
        },
        source: SOURCE,
      },
    ],
    interactions: [
      {
        id: "int-perm-1",
        occurrence: "occ-1",
        rev: 1,
        turn: "t1",
        kind: "permission",
        title: "Run git push",
        prompt: "Allow running `git push origin fix/retry-backoff`?",
        tool_call: "i3",
        subject: { tool: "Bash", kind: "execute", summary: "git push origin fix/retry-backoff", input: { command: "git push origin fix/retry-backoff" } },
        options: [
          { id: "allow", label: "Allow once", kind: "allow_once" },
          { id: "always", label: "Allow git push in this repo", kind: "allow_always", persists: true },
          { id: "deny", label: "Deny", kind: "deny" },
        ],
        state: "pending",
        answerable: ["client", "terminal"],
        created_at: ts(-6),
        source: SOURCE,
      },
    ],
  });

  const s02 = makeSessionRecord({
    id: "0190a8f0-0000-7000-8000-000000000202",
    device: devMini,
    actor: actorAlex,
    agent: { id: "shell", name: "Shell", version: "5.9" },
    workspace: { id: wsHarborMini.id, name: "harbor", repoIdentity: "git:harbor", branch: "main", worktreeId: "0190a8f0-0000-7000-8000-000000000101", path: "/home/dev/code/harbor", primary: true },
    title: "zsh",
    openedAt: ts(-90),
    lastActivityAt: ts(-40),
    seenAt: ts(-35),
    terminalOnly: true,
    activity: "idle",
    turns: [],
    items: [],
  });

  const s03 = makeSessionRecord({
    id: "0190a8f0-0000-7000-8000-000000000203",
    device: devMini,
    actor: actorAlex,
    agent: { id: "codex", name: "Codex", version: "0.174.0" },
    workspace: { id: wsHarborMini.id, name: "harbor", repoIdentity: "git:harbor", branch: "main", worktreeId: "0190a8f0-0000-7000-8000-000000000101", path: "/home/dev/code/harbor", primary: true },
    title: "Audit webhook signature check",
    openedAt: ts(-25),
    lastActivityAt: ts(-2),
    seenAt: ts(-5),
    activity: "working",
    turns: [{ id: "t1", pos: 1, initiator: { kind: "user" }, status: "running", started_at: ts(-25) }],
    items: [
      {
        id: "i1",
        turn: "t1",
        pos: 2,
        rev: 1,
        actor: { kind: "user" },
        created_at: ts(-25),
        final: true,
        fallback: "Audit the webhook HMAC verification and run tests.",
        body: { type: "user_message", text: "Audit the webhook HMAC verification and run tests.", delivery: "prompt", origin: "client" },
        source: SOURCE,
      },
      {
        id: "i2",
        turn: "t1",
        pos: 3,
        rev: 2,
        actor: { kind: "tool" },
        created_at: ts(-3),
        final: true,
        fallback: "Run bun test",
        body: {
          type: "tool_call",
          call_id: "call-test",
          name: "shell",
          kind: "execute",
          title: "Run bun test",
          status: "completed",
          input: { command: "bun test" },
          content: [
            {
              type: "command",
              command: "bun test",
              exit_code: 0,
              output: { text: longOutputLines.split("\n").slice(0, 20).join("\n"), bytes: utf8Encode(longOutputLines).length, truncated: "bridge" },
            },
          ],
          duration_ms: 842,
        },
        source: SOURCE,
      },
    ],
    fullContent: { "i2:content.0": longOutputLines, "i2:output": longOutputLines },
  });

  const s04 = makeSessionRecord({
    id: "0190a8f0-0000-7000-8000-000000000204",
    device: devMini,
    actor: actorAlex,
    agent: { id: "claude-code", name: "Claude Code", version: "2.1.12" },
    workspace: {
      id: wsHarborMini.id,
      name: "harbor",
      repoIdentity: "git:harbor",
      branch: "feat/export-csv",
      worktreeId: "0190a8f0-0000-7000-8000-000000000103",
      path: "/home/dev/code/harbor.worktrees/feat-export-csv",
    },
    title: "Paginate CSV export",
    openedAt: ts(-20),
    lastActivityAt: ts(-4),
    seenAt: ts(-15),
    activity: "idle",
    turns: [{ id: "t1", pos: 1, initiator: { kind: "user" }, status: "completed", started_at: ts(-20), ended_at: ts(-4) }],
    items: [
      {
        id: "i1",
        turn: "t1",
        pos: 2,
        rev: 1,
        actor: { kind: "user" },
        created_at: ts(-20),
        final: true,
        fallback: "Stream CSV export in 500-row batches.",
        body: { type: "user_message", text: "Stream CSV export in 500-row batches.", delivery: "prompt", origin: "client" },
        source: SOURCE,
      },
      {
        id: "i2",
        turn: "t1",
        pos: 3,
        rev: 1,
        actor: { kind: "agent" },
        created_at: ts(-4),
        final: true,
        fallback: "Implemented cursor-based CSV streaming with 500-row batches and added unit tests.",
        body: { type: "agent_message", text: "Implemented cursor-based CSV streaming with 500-row batches and added unit tests.", phase: "final" },
        source: SOURCE,
      },
    ],
  });

  const s05 = makeSessionRecord({
    id: "0190a8f0-0000-7000-8000-000000000205",
    device: devMbp,
    actor: actorAlex,
    agent: { id: "codex", name: "Codex", version: "0.174.0" },
    workspace: {
      id: wsLanternMbp.id,
      name: "lantern",
      repoIdentity: "git:lantern",
      branch: "feat/plugin-api",
      worktreeId: "0190a8f0-0000-7000-8000-000000000112",
      path: "/home/dev/code/lantern.worktrees/feat-plugin-api",
    },
    title: "Draft plugin interface",
    openedAt: ts(-18),
    lastActivityAt: ts(-3),
    seenAt: ts(-12),
    activity: "waiting",
    waitingOn: "question",
    turns: [{ id: "t1", pos: 1, initiator: { kind: "user" }, status: "running", started_at: ts(-18) }],
    items: [
      {
        id: "i1",
        turn: "t1",
        pos: 2,
        rev: 1,
        actor: { kind: "user" },
        created_at: ts(-18),
        final: true,
        fallback: "Draft the plugin host interface.",
        body: { type: "user_message", text: "Draft the plugin host interface.", delivery: "prompt", origin: "client" },
        source: SOURCE,
      },
    ],
    interactions: [
      {
        id: "int-q-1",
        occurrence: "occ-1",
        rev: 1,
        turn: "t1",
        kind: "question",
        title: "Plugin transport",
        prompt: "Which IPC transport should plugins use?",
        options: [],
        questions: [
          {
            id: "q1",
            header: "Transport",
            text: "Which transport should plugin subprocesses use?",
            mode: "single",
            options: [
              { id: "stdio", label: "stdio JSON-RPC", recommended: true },
              { id: "unix", label: "Unix domain socket" },
            ],
            allow_other: true,
          },
        ],
        state: "pending",
        answerable: ["client", "terminal"],
        created_at: ts(-3),
        source: SOURCE,
      },
    ],
  });

  const s06 = makeSessionRecord({
    id: "0190a8f0-0000-7000-8000-000000000206",
    device: devMini,
    actor: actorAlex,
    agent: { id: "agy", name: "agy", version: "1.5.30" },
    workspace: { id: wsHarborMini.id, name: "harbor", repoIdentity: "git:harbor", branch: "main", worktreeId: "0190a8f0-0000-7000-8000-000000000101", path: "/home/dev/code/harbor", primary: true },
    title: "Run integration suite locally",
    openedAt: ts(-16),
    lastActivityAt: ts(-7),
    seenAt: ts(-16),
    activity: "idle",
    error: { name: "auth", message: "Sign-in expired on Mac mini" },
    turns: [{ id: "t1", pos: 1, initiator: { kind: "user" }, status: "failed", started_at: ts(-16), ended_at: ts(-7), error: { name: "auth", message: "Sign-in expired on Mac mini" } }],
    items: [
      {
        id: "i1",
        turn: "t1",
        pos: 2,
        rev: 1,
        actor: { kind: "user" },
        created_at: ts(-16),
        final: true,
        fallback: "Run the integration suite.",
        body: { type: "user_message", text: "Run the integration suite.", delivery: "prompt", origin: "client" },
        source: SOURCE,
      },
      {
        id: "i2",
        turn: "t1",
        pos: 3,
        rev: 1,
        actor: { kind: "system" },
        created_at: ts(-7),
        final: true,
        fallback: "auth: Sign-in expired on Mac mini",
        body: { type: "error", name: "auth", message: "Sign-in expired on Mac mini", retryable: false },
        source: SOURCE,
      },
    ],
  });

  const s07 = makeSessionRecord({
    id: "0190a8f0-0000-7000-8000-000000000207",
    device: devMbp,
    actor: actorAlex,
    agent: { id: "claude-code", name: "Claude Code", version: "2.1.12" },
    workspace: { id: wsLanternMbp.id, name: "lantern", repoIdentity: "git:lantern", branch: "main", worktreeId: "0190a8f0-0000-7000-8000-000000000111", path: "/home/dev/code/lantern", primary: true },
    title: "Deploy preview environment",
    openedAt: ts(-12),
    lastActivityAt: ts(-2),
    seenAt: ts(-12),
    activity: "waiting",
    waitingOn: "form",
    turns: [{ id: "t1", pos: 1, initiator: { kind: "user" }, status: "running", started_at: ts(-12) }],
    items: [
      {
        id: "i1",
        turn: "t1",
        pos: 2,
        rev: 1,
        actor: { kind: "user" },
        created_at: ts(-12),
        final: true,
        fallback: "Deploy a preview build.",
        body: { type: "user_message", text: "Deploy a preview build.", delivery: "prompt", origin: "client" },
        source: SOURCE,
      },
    ],
    interactions: [
      {
        id: "int-form-1",
        occurrence: "occ-1",
        rev: 1,
        turn: "t1",
        kind: "form",
        title: "Deploy preview environment",
        prompt: "Provide preview deployment parameters.",
        options: [],
        fields: [
          {
            id: "env",
            label: "Environment",
            type: "choice",
            required: true,
            default: "staging",
            choices: [
              { value: "staging", label: "Staging" },
              { value: "canary", label: "Canary" },
            ],
          },
          { id: "replicas", label: "Replicas", type: "integer", required: true, default: 2, min: 1, max: 10 },
          { id: "dry_run", label: "Dry run", type: "boolean", default: false },
          { id: "token", label: "Deploy token", type: "string", secret: true, required: false },
        ],
        state: "pending",
        answerable: ["client", "terminal"],
        created_at: ts(-2),
        source: SOURCE,
      },
    ],
  });

  const s08 = makeSessionRecord({
    id: "0190a8f0-0000-7000-8000-000000000208",
    device: devBuild,
    actor: actorAlex,
    agent: { id: "claude-code", name: "Claude Code", version: "2.1.12" },
    workspace: {
      id: wsFieldBuild.id,
      name: "fieldnotes",
      repoIdentity: "git:fieldnotes",
      branch: "main",
      worktreeId: "0190a8f0-0000-7000-8000-000000000121",
      path: "/srv/dev/fieldnotes",
      primary: true,
    },
    title: "Release getting started guide",
    openedAt: ts(-10),
    lastActivityAt: ts(-1),
    seenAt: ts(-10),
    activity: "waiting",
    waitingOn: "plan_approval",
    turns: [{ id: "t1", pos: 1, initiator: { kind: "user" }, status: "running", started_at: ts(-10) }],
    items: [
      {
        id: "i1",
        turn: "t1",
        pos: 2,
        rev: 1,
        actor: { kind: "user" },
        created_at: ts(-10),
        final: true,
        fallback: "Plan the release steps for the guide.",
        body: { type: "user_message", text: "Plan the release steps for the guide.", delivery: "prompt", origin: "client" },
        source: SOURCE,
      },
      {
        id: "i2",
        turn: "t1",
        pos: 3,
        rev: 1,
        actor: { kind: "agent" },
        created_at: ts(-1),
        final: true,
        fallback: "Plan: 1. Validate links 2. Build static site 3. Tag release",
        body: { type: "plan_document", text: "# Release Plan\n\n1. Validate documentation links\n2. Build static site bundle\n3. Tag and publish release", status: "proposed" },
        source: SOURCE,
      },
    ],
    interactions: [
      {
        id: "int-plan-1",
        occurrence: "occ-1",
        rev: 1,
        turn: "t1",
        kind: "plan_approval",
        title: "Approve release plan",
        prompt: "Approve the release plan to begin executing it.",
        subject: { plan: "# Release Plan\n\n1. Validate documentation links\n2. Build static site bundle\n3. Tag and publish release" },
        options: [
          { id: "approve_edits", label: "Approve and auto-accept edits", kind: "allow_once", next_mode: "edits" },
          { id: "approve_ask", label: "Approve and keep asking", kind: "allow_once", next_mode: "ask" },
          { id: "revise", label: "Request changes", kind: "deny", requires_text: true },
        ],
        state: "pending",
        answerable: ["client", "terminal"],
        created_at: ts(-1),
        source: SOURCE,
      },
    ],
  });

  const a01 = makeSessionRecord({
    id: "0190a8f0-0000-7000-8000-000000000291",
    device: devMini,
    actor: actorAlex,
    agent: { id: "claude-code", name: "Claude Code", version: "2.1.12" },
    workspace: {
      id: wsHarborMini.id,
      name: "harbor",
      repoIdentity: "git:harbor",
      branch: "chore/deps",
      worktreeId: "0190a8f0-0000-7000-8000-000000000104",
      path: "/home/dev/code/harbor.worktrees/chore-deps",
    },
    title: "Upgrade patch dependencies",
    openedAt: ts(-60 * 24),
    lastActivityAt: ts(-60 * 20),
    seenAt: ts(-60 * 20),
    archivedAt: ts(-60 * 20),
    activity: "idle",
    turns: [{ id: "t1", pos: 1, initiator: { kind: "user" }, status: "completed", started_at: ts(-60 * 24), ended_at: ts(-60 * 20) }],
    items: [
      {
        id: "i1",
        turn: "t1",
        pos: 2,
        rev: 1,
        actor: { kind: "user" },
        created_at: ts(-60 * 24),
        final: true,
        fallback: "Update patch dependencies.",
        body: { type: "user_message", text: "Update patch dependencies.", delivery: "prompt", origin: "client" },
        source: SOURCE,
      },
    ],
  });

  const a02 = makeSessionRecord({
    id: "0190a8f0-0000-7000-8000-000000000292",
    device: devMbp,
    actor: actorAlex,
    agent: { id: "codex", name: "Codex", version: "0.174.0" },
    workspace: {
      id: wsLanternMbp.id,
      name: "lantern",
      repoIdentity: "git:lantern",
      branch: "spike/dark-theme",
      worktreeId: "0190a8f0-0000-7000-8000-000000000199",
      path: "/home/dev/code/lantern.worktrees/spike-dark-theme",
    },
    title: "Prototype dark theme tokens",
    openedAt: ts(-60 * 48),
    lastActivityAt: ts(-60 * 44),
    seenAt: ts(-60 * 44),
    archivedAt: ts(-60 * 44),
    branchGone: true,
    activity: "idle",
    turns: [{ id: "t1", pos: 1, initiator: { kind: "user" }, status: "completed", started_at: ts(-60 * 48), ended_at: ts(-60 * 44) }],
    items: [
      {
        id: "i1",
        turn: "t1",
        pos: 2,
        rev: 1,
        actor: { kind: "user" },
        created_at: ts(-60 * 48),
        final: true,
        fallback: "Try dark theme tokens.",
        body: { type: "user_message", text: "Try dark theme tokens.", delivery: "prompt", origin: "client" },
        source: SOURCE,
      },
    ],
  });

  const provider: Provider = {
    id: "0190a8f0-0000-7000-8000-000000000301",
    agent: "claude-code",
    name: "Development gateway",
    config_text: "ANTHROPIC_BASE_URL=https://gateway.example/anthropic",
    key_last4: "4a8f",
    created_at: ts(-60 * 24 * 3),
    version: 1,
  };
  const model: ProviderModel = { ...PROVIDER_EXAMPLES.model, efforts: [...PROVIDER_EXAMPLES.model.efforts], id: "0190a8f0-0000-7000-8000-000000000302", provider: provider.id, version: 1 };

  const task1Run: TaskRun = {
    id: "0190a8f0-0000-7000-8000-000000000411",
    task: "0190a8f0-0000-7000-8000-000000000401",
    planned_at: ts(-60 * 3),
    trigger: "schedule",
    state: "ok",
    session: a01.id,
    summary: "Two dependencies are outdated.",
    started_at: ts(-60 * 3),
    finished_at: ts(-60 * 3 + 4),
  };

  const task1: CoveTask = {
    id: "0190a8f0-0000-7000-8000-000000000401",
    name: "Nightly dependency check",
    triggers: [{ kind: "schedule", rule: { kind: "daily", time: "03:00" }, timezone: "UTC" }],
    paused: false,
    action: {
      kind: "create",
      device: devMini.id,
      agent: "claude-code",
      workspace: wsHarborMini.id,
      worktree: "0190a8f0-0000-7000-8000-000000000101",
      new_worktree: false,
      config: { mode: "bypass" },
      prompt: "Check outdated dependencies and summarize.",
      attachments: [],
    },
    created_at: ts(-60 * 24 * 6),
    updated_at: ts(-60 * 24 * 2),
    created_by: actorAlex,
    updated_by: actorAlex,
    max_running: 1,
    next_at: ts(60 * 21),
    ...runFields([task1Run]),
    unseen_failure: false,
    version: 1,
  };

  const initialNotifications: Posted[] = [
    {
      id: "0190a8f0-0000-7000-8000-000000000501",
      kind: "pending",
      session: s01.id,
      agent: s01.session.agent.id,
      interaction_kind: "permission",
      title: s01.session.title ?? "Session",
      device: devMini.name,
      preview: "Allow running `git push origin fix/retry-backoff`?",
      interaction: "int-perm-1",
      occurrence: "occ-1",
      sound: true,
    },
  ];

  const fsEntries = new Map<string, MockFsEntry>([
    ["/home/dev/notes", { path: "/home/dev/notes", kind: "dir", mtime: ts(-10) }],
    ["/home/dev/code/compass", { path: "/home/dev/code/compass", kind: "dir", mtime: ts(-10), branches: [{ name: "main" }, { name: "origin/upstream", remote: "origin" }] }],
    ["/home/dev/code/harbor", { path: "/home/dev/code/harbor", kind: "dir" as const, mtime: ts(-10) }],
    ["/home/dev/code/harbor/README.md", { path: "/home/dev/code/harbor/README.md", kind: "file" as const, content: "# Harbor\n\nSample repository for mock-hub.\n", mtime: ts(-60) }],
    ["/home/dev/code/harbor/src", { path: "/home/dev/code/harbor/src", kind: "dir" as const, mtime: ts(-10) }],
    [
      "/home/dev/code/harbor/src/retry.ts",
      {
        path: "/home/dev/code/harbor/src/retry.ts",
        kind: "file" as const,
        content: "export function backoffMs(attempt: number): number {\n  return Math.min(30_000, 250 * 2 ** attempt);\n}\n",
        mtime: ts(-10),
        git: "M" as const,
        diffLines: [" export function backoffMs(attempt: number): number {", "-  return 250 * attempt;", "+  return Math.min(30_000, 250 * 2 ** attempt);", " }"],
      },
    ],
    [
      "/home/dev/code/harbor/src/export.ts",
      {
        path: "/home/dev/code/harbor/src/export.ts",
        kind: "file" as const,
        content: "export const CSV_BATCH_SIZE = 500;\n",
        mtime: ts(-4),
        git: "A" as const,
        diffLines: ["+export const CSV_BATCH_SIZE = 500;"],
      },
    ],
  ]);

  const apiMin = options.apiMin ?? COVE_API_VERSION;
  const apiMax = options.apiMax ?? Math.max(apiMin, COVE_API_VERSION);
  if (!Number.isInteger(apiMin) || apiMin < 1 || !Number.isInteger(apiMax) || apiMax < apiMin) {
    throw new Error(`invalid api range: ${apiMin}..${apiMax} (must be integers with 1 <= apiMin <= apiMax)`);
  }

  const state: MockState = {
    now,
    nextSeq: 0x1000,
    hubVersion: "0.2.0",
    hubUnreachable: false,
    apiRange: { min: apiMin, max: apiMax },
    modules: [...MOCK_MODULES],
    latestClient: options.latestClient,
    minClient: { desktop: options.minDesktop ?? "0.1.0", ios: options.minIos ?? "0.1.0" },
    setupDone: true,
    ...(options.persistDir === undefined ? {} : { persistDir: options.persistDir }),
    domain,
    pairingCodes: new Map([
      [MOCK_DEFAULTS.pairingCode, { code: MOCK_DEFAULTS.pairingCode, expiresAtMs: t0 + PAIRING_CODE_TTL_MS, used: false }],
      [MOCK_DEFAULTS.secondPairingCode, { code: MOCK_DEFAULTS.secondPairingCode, expiresAtMs: t0 + PAIRING_CODE_TTL_MS, used: false }],
    ]),
    pairFailures: new Map(),
    credentials: new Map([[MOCK_DEFAULTS.defaultToken, { token: MOCK_DEFAULTS.defaultToken, clientId: MOCK_DEFAULTS.clientDesktopId, deviceId: devMbp.id, revoked: false }]]),
    devices: new Map([
      [devMini.id, devMini],
      [devMbp.id, devMbp],
      [devBuild.id, devBuild],
      [devPhone.id, devPhone],
    ]),
    deviceHardwareIds: new Map([
      ["hw-mini", devMini.id],
      ["hw-mbp", devMbp.id],
      ["hw-build", devBuild.id],
    ]),
    workspaces: new Map([
      [wsHarborMini.id, wsHarborMini],
      [wsLanternMbp.id, wsLanternMbp],
      [wsFieldBuild.id, wsFieldBuild],
    ]),
    sessions: new Map([
      [s01.id, s01],
      [s02.id, s02],
      [s03.id, s03],
      [s04.id, s04],
      [s05.id, s05],
      [s06.id, s06],
      [s07.id, s07],
      [s08.id, s08],
      [a01.id, a01],
      [a02.id, a02],
    ]),
    providers: new Map([[provider.id, provider]]),
    removedServices: new Set(),
    models: new Map([[model.id, model]]),
    topics: new Map(),
    inbox: new Map(),
    tasks: new Map([[task1.id, task1]]),
    plugins: seedPlugins(t0),
    taskRuns: new Map([[task1.id, [task1Run]]]),
    notifyPrefs: { ...DEFAULT_NOTIFY_PREFS },
    notifications: initialNotifications,
    uploads: new Map(),
    files: new Map(),
    downloads: new Map(),
    requests: new Map(),
    fs: fsEntries,
    fsUploads: new Map(),
    fsWatches: new Map(),
    audit: [],
    topicLog: new TopicLog(1),
    scenarios: new Set(),
  };

  if (options.persistDir !== undefined) {
    const dir = options.persistDir;
    loadPersistedAuth(dir, state);
    state.persistAuth = () => savePersistedAuth(dir, state);
  }

  for (const name of options.scenarios ?? []) {
    applyScenario(state, name);
  }
  // The inbox begins with what waits.
  for (const rec of state.sessions.values()) syncInbox(state, undefined, rec, true);
  return state;
}

/** Mutates `state` in place to establish a named test scenario (`--scenario` or `_cove/_mock/set`). */
export function applyScenario(state: MockState, scenario: string, listeners?: HubListeners): void {
  const ts = (offsetMin: number) => isoAt(state.now() + offsetMin * 60_000);
  state.scenarios.add(scenario);

  switch (scenario) {
    case "default":
      state.hubUnreachable = false;
      state.setupDone = true;
      state.apiRange = { min: COVE_API_VERSION, max: COVE_API_VERSION };
      return;

    case "single-device": {
      const mini = state.devices.get(MOCK_DEFAULTS.deviceMiniId);
      if (mini) {
        const currentClient = state.devices.get(MOCK_DEFAULTS.deviceMbpId)?.clients[0];
        if (currentClient) mini.clients = [currentClient];
        mini.local = true;
      }
      state.devices.delete(MOCK_DEFAULTS.deviceMbpId);
      state.devices.delete(MOCK_DEFAULTS.deviceBuildId);
      state.devices.delete(MOCK_DEFAULTS.devicePhoneId);
      const cred = state.credentials.get(MOCK_DEFAULTS.defaultToken);
      if (cred) cred.deviceId = MOCK_DEFAULTS.deviceMiniId;
      for (const [id, ws] of state.workspaces) {
        if (ws.device !== MOCK_DEFAULTS.deviceMiniId) state.workspaces.delete(id);
      }
      for (const [id, s] of state.sessions) {
        if (s.device !== MOCK_DEFAULTS.deviceMiniId) state.sessions.delete(id);
      }
      return;
    }

    case "empty": {
      state.sessions.clear();
      state.topics.clear();
      state.tasks.clear();
      state.taskRuns.clear();
      state.notifications.length = 0;
      return;
    }

    case "offline-node": {
      const target = state.devices.get(MOCK_DEFAULTS.deviceBuildId);
      if (target?.node) {
        target.node.online = false;
        target.node.last_seen_at = ts(-60 * 24);
        target.online = false;
        target.last_seen_at = ts(-60 * 24);
        delete target.resources;
        target.version += 1;
      }
      return;
    }

    case "hub-unreachable": {
      state.hubUnreachable = true;
      return;
    }

    case "setup-pending": {
      state.setupDone = false;
      return;
    }

    case "api-newer": {
      state.apiRange = { min: COVE_API_VERSION + 1, max: COVE_API_VERSION + 1 };
      return;
    }

    case "credential-revoked": {
      for (const cred of state.credentials.values()) {
        cred.revoked = true;
      }
      state.persistAuth?.();
      return;
    }

    case "agent-unlogged": {
      const mbp = state.devices.get(MOCK_DEFAULTS.deviceMbpId);
      if (mbp?.node) {
        mbp.node.agents = [
          {
            agent: "claude-code",
            name: "Claude Code",
            installed: true,
            installable: true,
            version: "2.1.12",
            login: { state: "ok", method: "subscription", account: "alex@example.test" },
            checked_at: ts(-1),
          },
          { agent: "codex", name: "Codex", installed: true, installable: true, version: "0.174.0", login: { state: "expired" }, checked_at: ts(-1) },
          { agent: "agy", name: "agy", installed: true, installable: true, version: "1.5.30", login: { state: "required" }, checked_at: ts(-1) },
          { agent: "shell", name: "Shell", installed: true, installable: false, version: "5.9", login: { state: "ok" }, checked_at: ts(-1) },
        ];
        mbp.version += 1;
      }
      const build = state.devices.get(MOCK_DEFAULTS.deviceBuildId);
      if (build?.node) {
        build.node.agents = [
          { agent: "claude-code", name: "Claude Code", installed: true, installable: true, version: "2.1.12", login: { state: "ok", method: "key" }, checked_at: ts(-1) },
          { agent: "codex", name: "Codex", installed: false, installable: true, login: { state: "required" }, checked_at: ts(-1) },
          { agent: "agy", name: "agy", installed: false, installable: true, login: { state: "required" }, checked_at: ts(-1) },
          { agent: "shell", name: "Shell", installed: true, installable: false, version: "5.2", login: { state: "ok" }, checked_at: ts(-1) },
        ];
        build.version += 1;
      }
      return;
    }

    case "high-cpu": {
      // CPU >= 90% only (memory and disk stay < 70%): card CPU bar is red, domain red dot stays OFF.
      const build = state.devices.get(MOCK_DEFAULTS.deviceBuildId);
      if (build) {
        build.resources = {
          cpu: { per_core: [100, 98, 97, 99, 96, 95, 94, 97, 93, 92, 99, 91, 90, 88, 96, 94], load: [14.8, 13.9, 12.6] },
          memory: { used_bytes: 28 * 1024 ** 3, total_bytes: 64 * 1024 ** 3 },
          disk: { used_bytes: 200 * 1024 ** 3, total_bytes: 500 * 1024 ** 3, free_bytes: 300 * 1024 ** 3 },
          uptime_s: 86400 * 12 + 21600,
          sampled_at: ts(0),
        };
        build.version += 1;
      }
      const mbp = state.devices.get(MOCK_DEFAULTS.deviceMbpId);
      if (mbp?.resources) {
        mbp.resources = {
          ...mbp.resources,
          memory: { used_bytes: 18 * 1024 ** 3, total_bytes: 36 * 1024 ** 3 },
          disk: { used_bytes: 400 * 1024 ** 3, total_bytes: 1000 * 1024 ** 3, free_bytes: 600 * 1024 ** 3 },
          sampled_at: ts(0),
        };
        mbp.version += 1;
      }
      return;
    }

    case "resource-critical": {
      // Covers all 3 color tiers (<70 ok, 70-89 warn, >=90 critical) and lights the domain red dot via disk/memory >= 90%.
      const mini = state.devices.get(MOCK_DEFAULTS.deviceMiniId);
      if (mini) {
        mini.resources = {
          cpu: { per_core: [22, 28, 19, 26, 24, 31, 18, 25], load: [1.4, 1.2, 1.1] },
          memory: { used_bytes: 18 * 1024 ** 3, total_bytes: 32 * 1024 ** 3 },
          disk: { used_bytes: 492 * 1024 ** 3, total_bytes: 512 * 1024 ** 3, free_bytes: 20 * 1024 ** 3 },
          uptime_s: 86400 * 21 + 14400,
          sampled_at: ts(0),
        };
        mini.version += 1;
      }
      const mbp = state.devices.get(MOCK_DEFAULTS.deviceMbpId);
      if (mbp) {
        mbp.resources = {
          cpu: { per_core: [92, 84, 76, 72, 68, 64, 58, 78], load: [6.4, 5.9, 5.1] },
          memory: { used_bytes: 28 * 1024 ** 3, total_bytes: 36 * 1024 ** 3 },
          disk: { used_bytes: 620 * 1024 ** 3, total_bytes: 1000 * 1024 ** 3, free_bytes: 380 * 1024 ** 3 },
          uptime_s: 86400 * 2 + 10800,
          sampled_at: ts(0),
        };
        mbp.version += 1;
      }
      const build = state.devices.get(MOCK_DEFAULTS.deviceBuildId);
      if (build) {
        build.resources = {
          cpu: { per_core: [100, 96, 94, 91, 95, 98, 92, 94], load: [7.8, 7.2, 6.9] },
          memory: { used_bytes: 58 * 1024 ** 3, total_bytes: 64 * 1024 ** 3 },
          disk: { used_bytes: 210 * 1024 ** 3, total_bytes: 500 * 1024 ** 3, free_bytes: 290 * 1024 ** 3 },
          uptime_s: 86400 * 12,
          sampled_at: ts(0),
        };
        build.version += 1;
      }
      return;
    }

    case "update-available": {
      state.domain.update = {
        available: { version: "0.3.0", notes_url: "https://example.test/releases/0.3.0" },
      };
      return;
    }

    case "update-running": {
      state.domain.update = {
        available: { version: "0.3.0" },
        round: {
          id: nextId(state, "0190a8f1"),
          version: "0.3.0",
          state: "running",
          hub: "done",
          total: 3,
          done: 2,
          failed: 0,
          started_at: ts(-2),
        },
      };
      const mini = state.devices.get(MOCK_DEFAULTS.deviceMiniId);
      const mbp = state.devices.get(MOCK_DEFAULTS.deviceMbpId);
      const build = state.devices.get(MOCK_DEFAULTS.deviceBuildId);
      if (mini?.node) {
        mini.node.update = "done";
        mini.node.version = "0.3.0";
      }
      if (mbp?.node) {
        mbp.node.update = "done";
        mbp.node.version = "0.3.0";
      }
      if (build?.node) {
        build.node.update = "updating";
      }
      return;
    }

    case "update-failed": {
      state.domain.update = {
        available: { version: "0.3.0" },
        round: {
          id: nextId(state, "0190a8f1"),
          version: "0.3.0",
          state: "failed",
          hub: "done",
          total: 3,
          done: 2,
          failed: 1,
          started_at: ts(-5),
          finished_at: ts(-1),
        },
      };
      const mini = state.devices.get(MOCK_DEFAULTS.deviceMiniId);
      const mbp = state.devices.get(MOCK_DEFAULTS.deviceMbpId);
      const build = state.devices.get(MOCK_DEFAULTS.deviceBuildId);
      if (mini?.node) mini.node.update = "done";
      if (mbp?.node) mbp.node.update = "done";
      if (build?.node) Object.assign(build.node, { update: "failed", update_error: "download_failed" });
      return;
    }

    case "update-hub-failed": {
      state.domain.update = {
        available: { version: "0.3.0" },
        round: {
          id: nextId(state, "0190a8f1"),
          version: "0.3.0",
          state: "failed",
          hub: "failed",
          total: 3,
          done: 0,
          failed: 0,
          started_at: ts(-4),
          finished_at: ts(-1),
        },
      };
      return;
    }

    case "backup-running": {
      state.domain.backup = {
        ...state.domain.backup,
        running: true,
      };
      return;
    }

    case "backup-failed": {
      state.domain.backup = {
        running: false,
        last: { at: ts(-60), ok: false, error: "disk_full" },
      };
      return;
    }

    case "many-sessions": {
      const mini = state.devices.get(MOCK_DEFAULTS.deviceMiniId);
      const ws = state.workspaces.get("0190a8f0-0000-7000-8000-000000000100");
      if (!mini || !ws) return;
      const actor: CoveActor = { kind: "device", device: MOCK_DEFAULTS.deviceMbpId, client: MOCK_DEFAULTS.clientDesktopId };
      for (let i = 1; i <= 60; i++) {
        const id = nextId(state, "0190a8f2");
        const rec = makeSessionRecord({
          id,
          device: mini,
          actor,
          agent: { id: "claude-code", name: "Claude Code", version: "2.1.12" },
          workspace: { id: ws.id, name: ws.name, repoIdentity: "git:harbor", branch: "main", worktreeId: ws.worktrees[0]!.id, path: ws.path, primary: true },
          title: `Batch task session #${i}`,
          openedAt: ts(-200 + i),
          lastActivityAt: ts(-100 + i),
          seenAt: ts(-100 + i),
          activity: i % 5 === 0 ? "working" : "idle",
          turns: [{ id: "t1", pos: 1, initiator: { kind: "user" }, status: i % 5 === 0 ? "running" : "completed", started_at: ts(-200 + i) }],
          items: [
            {
              id: "i1",
              turn: "t1",
              pos: 2,
              rev: 1,
              actor: { kind: "user" },
              created_at: ts(-200 + i),
              final: true,
              fallback: `Prompt for session #${i}`,
              body: { type: "user_message", text: `Prompt for session #${i}`, delivery: "prompt", origin: "client" },
              source: SOURCE,
            },
          ],
        });
        state.sessions.set(rec.id, rec);
      }
      return;
    }

    case "client-outdated": {
      state.minClient = { desktop: "99.0.0", ios: "99.0.0" };
      return;
    }

    case "replay-reset": {
      state.topicLog.bumpEpoch();
      return;
    }

    case "comms":
      addCommsSessions(state, ts);
      return;

    case "topics":
      addCommsSessions(state, ts);
      addTopic(state, ts);
      setHomes(state, listeners);
      return;
    case "topic-home-ready":
      state.scenarios.delete("topic-home-later");
      state.scenarios.delete("topic-node-old");
      setHomes(state, listeners);
      return;
    case "topic-home-later":
    case "topic-legacy":
      setHomes(state, listeners);
      return;
    case "topic-node-old":
    case "topic-copy-failed":
      return;

    default:
      throw new Error(`unknown mock scenario: ${scenario}`);
  }
}

/**
 * The `comms` scenario (docs/architecture/agent-comms.md): in harbor on the Mac mini, `lead`'s agent ran
 * `cove create` twice — `reviewer`, still open, and `spike`, archived since — and `reviewer` wrote back with
 * `cove send`. Each peer's first message is its creator's letter, as the hub delivers it: the text in the
 * `<cove>` envelope, the sender in `ext._cove.from`.
 */
function addCommsSessions(state: MockState, ts: (offsetMin: number) => string): void {
  const mini = state.devices.get(MOCK_DEFAULTS.deviceMiniId);
  const ws = state.workspaces.get("0190a8f0-0000-7000-8000-000000000100");
  const main = ws?.worktrees.find((w) => w.main);
  if (!mini || !ws || !main) return;
  const { commsLeadId: lead, commsReviewerId: reviewer, commsSpikeId: spike } = MOCK_DEFAULTS;
  const you: CoveActor = { kind: "device", device: MOCK_DEFAULTS.deviceMbpId, client: MOCK_DEFAULTS.clientDesktopId };
  const workspace = { id: ws.id, name: ws.name, repoIdentity: "git:harbor", branch: "main", worktreeId: main.id, path: main.path, primary: true };
  const claude = { id: "claude-code", name: "Claude Code", version: "2.1.12" };
  const item = (id: string, turn: string, pos: number, at: string, body: Item["body"], ext?: Item["ext"]): Item => ({
    id,
    turn,
    pos,
    rev: 1,
    actor: { kind: body.type === "user_message" ? "user" : body.type === "tool_call" ? "tool" : "agent" },
    created_at: at,
    final: true,
    fallback: "",
    body,
    source: SOURCE,
    ...(ext ? { ext } : {}),
  });
  const letter = (from: string, name: string, text: string): { body: Item["body"]; ext: Item["ext"] } => ({
    body: { type: "user_message", text: `<cove from="${from}" name="${name}">${text}</cove>`, delivery: "prompt", origin: "client" },
    ext: { _cove: toJson({ from: { kind: "agent", session: from } }) },
  });
  const run = (callId: string, command: string): Item["body"] => ({
    type: "tool_call",
    call_id: callId,
    name: "Bash",
    kind: "execute",
    title: `Run ${command}`,
    status: "completed",
    input: { command },
  });
  const done = (id: string, pos: number, from: number, to: number): Turn => ({ id, pos, initiator: { kind: "user" }, status: "completed", started_at: ts(from), ended_at: ts(to) });

  const back = letter(reviewer, "reviewer", "Plan checked. One gap: retries have no upper bound.");
  const leadRec = makeSessionRecord({
    id: lead,
    device: mini,
    actor: you,
    agent: claude,
    workspace,
    title: "Plan the retry rework",
    name: "lead",
    openedAt: ts(-50),
    lastActivityAt: ts(-9),
    seenAt: ts(-9),
    activity: "idle",
    turns: [done("t1", 1, -50, -44), done("t2", 2, -10, -9)],
    items: [
      item("i1", "t1", 2, ts(-50), { type: "user_message", text: "Get two second opinions on the retry plan.", delivery: "prompt", origin: "client" }, { _cove: toJson({ from: you }) }),
      item("i2", "t1", 3, ts(-49), run("call-1", 'cove create "Check docs/retry-plan.md and report gaps." --name reviewer')),
      item("i3", "t1", 4, ts(-46), run("call-2", 'cove create "Try a token bucket for the retries." --name spike')),
      item("i4", "t1", 5, ts(-44), { type: "agent_message", text: "Started reviewer and spike.", phase: "final" }),
      item("i5", "t2", 6, ts(-10), back.body, back.ext),
      item("i6", "t2", 7, ts(-9), { type: "agent_message", text: "Adding a cap of five retries.", phase: "final" }),
    ],
  });
  const task = letter(lead, "lead", "Check docs/retry-plan.md and report gaps.");
  const reviewerRec = makeSessionRecord({
    id: reviewer,
    device: mini,
    actor: { kind: "agent", session: lead },
    agent: claude,
    workspace,
    title: "Check the retry plan",
    name: "reviewer",
    openedAt: ts(-49),
    lastActivityAt: ts(-10),
    seenAt: ts(-10),
    activity: "idle",
    turns: [done("t1", 1, -49, -10)],
    items: [
      item("i1", "t1", 2, ts(-49), task.body, task.ext),
      item("i2", "t1", 3, ts(-11), { type: "agent_message", text: "One gap: retries have no upper bound.", phase: "final" }),
      item("i3", "t1", 4, ts(-10), run("call-1", `cove send lead "Plan checked. One gap: retries have no upper bound."`)),
    ],
  });
  const trial = letter(lead, "lead", "Try a token bucket for the retries.");
  const spikeRec = makeSessionRecord({
    id: spike,
    device: mini,
    actor: { kind: "agent", session: lead },
    agent: claude,
    workspace,
    title: "Token bucket spike",
    openedAt: ts(-46),
    lastActivityAt: ts(-30),
    archivedAt: ts(-30),
    activity: "idle",
    turns: [done("t1", 1, -46, -30)],
    items: [item("i1", "t1", 2, ts(-46), trial.body, trial.ext), item("i2", "t1", 3, ts(-30), { type: "agent_message", text: "A bucket of five works.", phase: "final" })],
  });
  for (const rec of [leadRec, reviewerRec, spikeRec]) state.sessions.set(rec.id, rec);
}

/** The `topics` scenario (docs/architecture/topics.md): `comms`' sessions in one topic, together with one that `reviewer` sent out and that waits for the user. */
function addTopic(state: MockState, ts: (offsetMin: number) => string): void {
  const lead = state.sessions.get(MOCK_DEFAULTS.commsLeadId);
  const waiting = [...state.sessions.values()].find((rec) => rec.session.state.activity === "waiting");
  if (!lead || !waiting) return;
  waiting.created_by = { kind: "agent", session: MOCK_DEFAULTS.commsReviewerId };
  waiting.session = { ...waiting.session, ext: { _cove: toJson({ created_by: waiting.created_by }) } };
  const topic = { id: MOCK_DEFAULTS.topicId, name: "Retry rework", main_session: lead.id, version: 1, created_at: ts(-50), updated_at: ts(-50) };
  state.topics.set(topic.id, topic);
  gather(state, topic.id, lead);
}
