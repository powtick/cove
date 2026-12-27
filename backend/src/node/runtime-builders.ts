// Subsystem wiring builders for `NodeRuntime` (split from `runtime.ts` to keep each file focused).
import { realpath } from "node:fs/promises";
import { join } from "node:path";
import type { AgentDefinition } from "@agent-bridge/adapter";
import { type AgentFs, Bridge, BridgeEngine, ShippedStore } from "@agent-bridge/bridge";
import type { Host } from "@agent-bridge/protocol";

import { readAgentConfig } from "../platform/agent-config.js";
import type { Clock, Scheduler } from "../platform/clock.js";
import { createAgentFs } from "../platform/fs.js";
import { createFetchNodeHttpClient, type NodeHttpClient } from "../platform/http.js";
import { networkHosts } from "../platform/network.js";
import { type CommandRunner, createBunCommandRunner } from "../platform/process.js";
import { createBunUnixTransport, createBunWsDialer, type UnixSocketTransport, type WsDialer } from "../platform/socket.js";
import { createOsSystemStatsReader, type NodeFacts, readNodeFacts, type SystemStatsReader } from "../platform/system.js";
import type { TrashMover } from "../platform/trash.js";
import type { FsWatchFactory } from "../platform/watch.js";
import { AGENT_STARTUP_TIMEOUT_MS, NODE_TERMINAL_REPLAY_BYTES, OUTBOX_CHECKPOINT_EVERY } from "../shared/constants.js";
import { runDetached } from "../shared/detached.js";
import { envValue } from "../shared/env.js";
import { errorCodeForLog, type Logger } from "../shared/log.js";
import type { AgentFileStatus } from "../shared/schemas/device.js";
import { AGENT_CATALOG, type AgentDescriptor } from "./agents/catalog.js";
import { AgentProber } from "./agents/prober.js";
import { ProgramEnv } from "./agents/program-env.js";
import { AgentSetupManager } from "./agents/setup.js";
import { AgentVersions, type FetchText } from "./agents/versions.js";
import type { NodeFsPlatform } from "./fs/policy-rules.js";
import { ControlLink, type OpCallHandler } from "./hub-link/control.js";
import type { LinkManager } from "./hub-link/links.js";
import { FileOutbox, type FileOutboxFs } from "./hub-link/outbox.js";
import type { ReconcileMode } from "./integrations/plan.js";
import { reconcileAgentFiles, reconcilePluginSkillsOf } from "./integrations/reconcile.js";
import { reconcileToolFile } from "./integrations/tool-file.js";
import type { SettingsMerger } from "./launcher/assemble.js";
import { AttachmentStager } from "./launcher/attachments.js";
import { NodeLauncher } from "./launcher/launcher.js";
import { RequestLedger } from "./requests/ledger.js";
import type { ResourceSampler } from "./resources/sampler.js";
import { IdentityStore, MissingNodeIdentity, type NodeIdentity } from "./storage/identity.js";
import type { NodePaths } from "./storage/paths.js";
import { exitReason, type ReattachedTerminal, type SessionTerminals, sessionExit, type TerminalSessionCallbacks } from "./terminal/sessions.js";
import { diagnoseAndReportTerminalHost, recheckOnFirstInventory } from "./terminal-check.js";
import type { TerminalHost, TerminalHostCheck } from "./terminal-hosts/host.js";
import type { ReleaseArch, ReleasePlatform } from "./update/machine.js";
import type { BinaryProbeResult, NodeUpdater } from "./update/updater.js";
import { RepoRegistry } from "./worktrees/repos.js";
import type { WorktreeScanner } from "./worktrees/scanner.js";

export interface NodeRuntimeOptions {
  readonly nodeDir: string;
  readonly homeDir: string;
  readonly hubDataDir?: string;
  readonly worktreesDir?: string;
  readonly nodeVersion: string;
  readonly selfBin?: string;
  readonly baseEnv?: Readonly<Record<string, string>>;
  readonly releasePublicKeyPem?: string;
  readonly releasePlatform?: ReleasePlatform;
  readonly releaseArch?: ReleaseArch;
  readonly fsPlatform?: NodeFsPlatform;
  /** The OS the node runs on (injected in tests). */
  readonly platform?: NodeJS.Platform;
  readonly trashMover?: TrashMover;
  readonly watchFactory?: FsWatchFactory;
  readonly probeUpdateBinary?: (binPath: string, expectedVersion: string) => Promise<BinaryProbeResult>;
  readonly onRestartForUpdate?: () => Promise<void>;
  readonly install?: "docker" | "direct";
  readonly clock: Clock;
  readonly scheduler: Scheduler;
  readonly terminalHost: TerminalHost;
  /** How to invoke this Cove build for the launch wrapper (`cove exec`). */
  readonly selfCommand?: readonly string[];
  readonly adapters?: readonly AgentDefinition[];
  readonly catalog?: Readonly<Record<string, AgentDescriptor>>;
  readonly settingsMerger?: SettingsMerger;
  readonly agentFs?: AgentFs;
  readonly wsDialer?: WsDialer;
  readonly unixTransport?: UnixSocketTransport;
  readonly httpClient?: NodeHttpClient;
  /** Reads the vendors' newest agent versions; without it the node offers no updates. */
  readonly fetchText?: FetchText;
  readonly commandRunner?: CommandRunner;
  readonly statsReader?: SystemStatsReader;
  readonly outboxFs?: FileOutboxFs;
  readonly checkpointEvery?: number;
  readonly readFacts?: () => Promise<NodeFacts>;
  readonly readNetworkHosts?: () => Promise<string[]>;
  readonly random?: (size: number) => Uint8Array;
  /** Tests: how to check a hook program and script exist (defaults to the host file system). */
  readonly agentProgramExists?: (path: string) => Promise<boolean>;
  readonly log?: Logger;
}

export interface LateRefs {
  agentFiles?: AgentFileStatus[];
  terminalCheck?: Promise<TerminalHostCheck | undefined>;
  control?: ControlLink;
  bridge?: Bridge;
  /** A session attached after the node started (the terminal host came up late). */
  onReattached?: (terminal: ReattachedTerminal) => void;
  onStartupInventory?: () => void;
  onStoreLinked?: () => void;
  /** The hub said this node was removed from the domain. */
  onRemoved?: () => void;
  terminals?: SessionTerminals;
  launcher?: NodeLauncher;
  setup?: AgentSetupManager;
  worktrees?: WorktreeScanner;
  updater?: NodeUpdater;
  stopForUpdate?: () => Promise<void>;
}

export async function loadLocalStores(paths: NodePaths, options: NodeRuntimeOptions, makeId: () => string) {
  const identity = new IdentityStore(paths.identityFile);
  const loadedIdentity = await identity.load();
  if (!loadedIdentity) {
    throw new MissingNodeIdentity(paths.identityFile);
  }
  const ledger = new RequestLedger({ path: paths.requestsFile, clock: options.clock });
  const repos = new RepoRegistry({ path: paths.reposFile, clock: options.clock, generateId: makeId, platform: options.platform ?? process.platform });
  await Promise.all([ledger.load(), repos.load()]);
  return { identity, loadedIdentity, ledger, repos };
}

export function resolvePlatformDeps(paths: NodePaths, options: NodeRuntimeOptions) {
  return {
    dialer: options.wsDialer ?? createBunWsDialer(),
    transport: options.unixTransport ?? createBunUnixTransport(),
    httpClient: options.httpClient ?? createFetchNodeHttpClient(),
    runner: options.commandRunner ?? createBunCommandRunner(),
    statsReader: options.statsReader ?? createOsSystemStatsReader(paths.root),
    agentFs: options.agentFs ?? createAgentFs(),
    catalog: options.catalog ?? AGENT_CATALOG,
  };
}

export async function buildOutboxAndStore(paths: NodePaths, loadedIdentity: NodeIdentity, options: NodeRuntimeOptions, refs: LateRefs, log: Logger) {
  const outbox = new FileOutbox({
    dir: paths.outboxDir,
    ...(options.outboxFs === undefined ? {} : { fs: options.outboxFs }),
    onStateChange: (state) => refs.control?.sendOutboxState(state),
  });
  const store = await ShippedStore.open(outbox, {
    host: loadedIdentity.host_id,
    clock: options.clock,
    checkpointEvery: options.checkpointEvery ?? OUTBOX_CHECKPOINT_EVERY,
    onError: (_message, error) => log.warn("shipped_store_error", { ...error }),
  });
  return { outbox, store };
}

export function buildAttachments(paths: NodePaths, http: NodeHttpClient, identity: IdentityStore, refs: LateRefs, log: Logger): AttachmentStager {
  return new AttachmentStager({
    paths,
    http,
    getSource: () => {
      const id = identity.current;
      const addr = refs.control?.currentAddr ?? id?.hub.addrs[0];
      return id && addr ? { baseAddr: addr, bearerToken: id.credential, fingerprint: id.hub.fingerprint } : undefined;
    },
    log,
  });
}

export function createTerminalCallbacks(refs: LateRefs, host: TerminalHost): TerminalSessionCallbacks {
  return {
    onOutput: (session, bytes, snapshot) => {
      refs.setup?.onOutput(session, bytes, snapshot.cols);
      const bridge = refs.bridge;
      if (!bridge?.engine.session(session)) {
        // The emulator owns the paint until registration. Never answer its queries later.
        refs.terminals?.takeReplies(session);
        return;
      }
      runDetached(
        "bridge_term_out",
        bridge.onTerminalOutput(session, bytes).then(() => {
          const replies = refs.terminals?.takeReplies(session, bridge.engine.terminalQuirks(session));
          if (replies && replies.length > 0) return refs.terminals?.write(session, replies);
        }),
      );
      runDetached("bridge_screen", bridge.onScreen(session, snapshot));
    },
    onModes: (session, bytes) => {
      if (refs.bridge?.engine.session(session)) runDetached("bridge_term_modes", refs.bridge.onTerminalOutput(session, bytes));
    },
    onResized: (session, cols, rows, snapshot) => {
      if (!refs.bridge?.engine.session(session)) return;
      runDetached("bridge_term_resize", refs.bridge.onTerminalResized(session, cols, rows));
      runDetached("bridge_screen", refs.bridge.onScreen(session, snapshot));
    },
    onSnapshot: (session, snapshot) => {
      if (refs.bridge?.engine.session(session)) runDetached("bridge_screen", refs.bridge.onScreen(session, snapshot));
    },
    onReattached: (terminal) => refs.onReattached?.(terminal),
    onStartupInventory: () => {
      refs.onStartupInventory?.();
      runDetached("terminal_check", recheckOnFirstInventory(host, refs));
    },
    onExited: (session, info) => {
      if (refs.updater) runDetached("session_exit_cleanup", refs.updater.cleanupOldBinaries());
      const reason = exitReason(info);
      const handled = (async () => {
        if (refs.setup?.isSetupSession(session)) {
          await refs.setup.onSessionExited(session, info);
          return;
        }
        // A graceful adapter exit can return to the prompt before the bridge needs launcher.stop.
        if (info.shellSession && refs.bridge?.engine.session(session)?.close) await refs.terminals?.end(info.shellSession);
        // Clean up temporary launch files before reporting `exited` so an immediate
        // `session/resume` (service switch / rollback) never races with old cleanup.
        if (refs.launcher) await refs.launcher.onSessionEnded(session, info.run);
        if (refs.bridge) await refs.bridge.closeSession(session, reason, sessionExit(info));
      })();
      runDetached("session_exited", handled);
      return handled.catch(() => undefined);
    },
  };
}

export function buildLauncher(deps: {
  readonly paths: NodePaths;
  readonly terminals: SessionTerminals;
  readonly repos: RepoRegistry;
  readonly attachments: AttachmentStager;
  readonly agents: AgentProber;
  readonly programs: ProgramEnv;
  readonly refs: LateRefs;
  readonly options: NodeRuntimeOptions;
  readonly catalog: Readonly<Record<string, AgentDescriptor>>;
  readonly onEndedAtStart: TerminalSessionCallbacks["onExited"];
  readonly log: Logger;
}): NodeLauncher {
  return new NodeLauncher({
    paths: deps.paths,
    terminals: deps.terminals,
    repos: deps.repos,
    attachments: deps.attachments,
    fetchLaunchParams: (params) => (deps.refs.control ? deps.refs.control.requestLaunchParams(params) : Promise.reject(new Error("control link not initialized"))),
    isHubConnected: () => deps.refs.control?.connected === true,
    defaultCwd: deps.options.homeDir,
    baseEnv: () => deps.programs.current,
    catalog: deps.catalog,
    lookupSessionWorkspace: (session) => {
      const workspace = deps.refs.bridge?.engine.session(session)?.workspace;
      return workspace?.worktree?.id ?? workspace?.id;
    },
    resolveWorktreePath: (id) => deps.refs.worktrees?.findWorktree(id)?.worktree.path ?? deps.repos.getById(id)?.path,
    ...(deps.options.settingsMerger === undefined ? {} : { settingsMerger: deps.options.settingsMerger }),
    ...(deps.options.selfCommand === undefined ? {} : { selfCommand: deps.options.selfCommand }),
    addToolServer: async (file, server) => {
      const { homeDir, clock, platform = process.platform } = deps.options;
      const failed = (error: unknown) => ({ state: "error", reason: errorCodeForLog(error, "io_error") });
      const done = await reconcileToolFile({ path: join(homeDir, file), server, mode: "add", clock, platform }).catch(failed);
      if (done?.reason !== undefined) deps.log.warn("agent_file_failed", { kind: "tools", state: done.state, reason: done.reason });
    },
    syncSkills: async (agent, skills) => {
      const { homeDir, baseEnv, platform = process.platform } = deps.options;
      const codexHome = baseEnv === undefined ? undefined : envValue(baseEnv, "CODEX_HOME", platform);
      const done = await reconcilePluginSkillsOf(agent, skills, { homeDir, codexHome, platform });
      if (done?.reason !== undefined) deps.log.warn("agent_file_failed", { kind: "skill", state: done.state, reason: done.reason });
    },
    platform: deps.options.platform ?? process.platform,
    ...(deps.onEndedAtStart && { onEndedAtStart: deps.onEndedAtStart }),
    onLaunched: (session, id, subdir) => {
      const { bridge, worktrees } = deps.refs;
      const tree = worktrees?.findWorktree(id);
      const project = tree?.workspace ?? worktrees?.latest.find((ws) => ws.id === id);
      if (bridge && project) {
        const workspace = {
          id: project.id,
          name: project.name,
          repo: project.repo,
          branch: tree?.worktree.branch,
          subdir,
          ...(tree && { worktree: { id: tree.worktree.id, name: tree.worktree.name, primary: tree.worktree.main } }),
        };
        runDetached("session_workspace", bridge.sessionFacts(session, { workspace }));
      }
    },
    onLiveSessionsChanged: () => deps.refs.worktrees?.refreshCounts(),
    beforeLaunch: async () => {
      await deps.agents.probeNow();
    },
    log: deps.log,
  });
}

/** The environment agents run with, shared by probes, setups and launches, so that all three find the same programs. */
export function buildProgramEnv(options: NodeRuntimeOptions, runner: CommandRunner, catalog: Readonly<Record<string, AgentDescriptor>>): ProgramEnv {
  return new ProgramEnv({ env: options.baseEnv, homeDir: options.homeDir, platform: options.platform ?? process.platform, runner, agents: Object.values(catalog) });
}

function buildAgentVersions(options: NodeRuntimeOptions, catalog: Readonly<Record<string, AgentDescriptor>>): AgentVersions | undefined {
  const { fetchText, clock, scheduler } = options;
  if (fetchText === undefined) return undefined;
  const readConfig = (path: string, format: "toml" | "json") => readAgentConfig(join(options.homeDir, path), format);
  return new AgentVersions({ agents: Object.values(catalog), fetchText, readConfig, clock, scheduler, platform: options.platform ?? process.platform, arch: process.arch });
}

export function buildAgentProber(deps: {
  readonly runner: CommandRunner;
  readonly programs: ProgramEnv;
  readonly options: NodeRuntimeOptions;
  readonly catalog: Readonly<Record<string, AgentDescriptor>>;
  readonly refs: LateRefs;
}): AgentProber {
  return new AgentProber({
    runner: deps.runner,
    clock: deps.options.clock,
    scheduler: deps.options.scheduler,
    catalog: deps.catalog,
    platform: deps.options.platform ?? process.platform,
    programs: deps.programs,
    versions: buildAgentVersions(deps.options, deps.catalog),
    readConfig: (path, format) => readAgentConfig(join(deps.options.homeDir, path), format),
    onChanged: (list) => deps.refs.control?.sendAgentsProbed(list),
    onLifecycleChanged: async (next) => {
      if (!deps.refs.bridge) return;
      await deps.refs.bridge.updateCapabilities({ lifecycle: { agents: next } });
    },
    getSetups: (agent) => deps.refs.setup?.setupsOf(agent) ?? {},
    isUpdating: (agentId) => deps.refs.setup?.isUpdating(agentId) === true,
  });
}

export function buildSetupManager(deps: {
  readonly terminals: SessionTerminals;
  readonly agents: AgentProber;
  readonly programs: ProgramEnv;
  readonly options: NodeRuntimeOptions;
  readonly catalog: Readonly<Record<string, AgentDescriptor>>;
  readonly refs: LateRefs;
  readonly makeId: () => string;
  readonly log: Logger;
}): AgentSetupManager {
  return new AgentSetupManager({
    terminals: deps.terminals,
    prober: deps.agents,
    getBridge: () => deps.refs.bridge,
    generateId: deps.makeId,
    homeDir: deps.options.homeDir,
    programs: deps.programs,
    platform: deps.options.platform ?? process.platform,
    onLoginHint: (hint) => {
      deps.refs.control?.sendLoginHint(hint);
    },
    catalog: deps.catalog,
    log: deps.log,
  });
}

/** Codex reports physical rollout paths, including when CODEX_HOME is reached through a symlink. */
export async function adapterPathFacts(options: NodeRuntimeOptions): Promise<Record<string, string>> {
  const configured = options.baseEnv === undefined ? undefined : envValue(options.baseEnv, "CODEX_HOME", options.platform ?? process.platform);
  const dir = configured || join(options.homeDir, ".codex");
  return { codex_home: await realpath(dir).catch(() => dir) };
}

export function buildBridge(deps: {
  readonly adapterFacts: Record<string, string>;
  readonly options: NodeRuntimeOptions;
  readonly defaultAdapters: readonly AgentDefinition[];
  readonly host: Host;
  readonly store: ShippedStore;
  readonly agentFs: AgentFs;
  readonly terminals: SessionTerminals;
  readonly links: LinkManager;
  readonly launcher: NodeLauncher;
  readonly attachments: AttachmentStager;
  readonly agents: AgentProber;
  readonly refs: LateRefs;
  readonly makeId: () => string;
}): Bridge {
  const lifecycleAgents = deps.agents.lifecycleAgents();
  const engine = new BridgeEngine({
    server: { name: "cove-node", version: deps.options.nodeVersion },
    host: deps.host,
    home: deps.options.homeDir,
    adapterFacts: deps.adapterFacts,
    external_sessions: "ignore",
    terminal_takeover: !!deps.options.terminalHost.inspect,
    allow_untested_writes: true,
    resize_policy: "controller",
    terminal_replay_bytes: NODE_TERMINAL_REPLAY_BYTES,
    // Every redraw of a terminal would become a row on the hub, and nothing reads them back.
    terminal_log: false,
    startup_timeout_ms: AGENT_STARTUP_TIMEOUT_MS,
    // Each terminal's emulator draws the picture a client gets.
    drawTerminal: (session) => deps.terminals.picture(session),
    terminalPicture: "replay",
    lifecycle: { agents: lifecycleAgents },
    adapters: deps.options.adapters ?? deps.defaultAdapters,
    ids: { session: deps.makeId },
  });
  const bridge = new Bridge(engine, {
    store: deps.store,
    fs: deps.agentFs,
    terminals: deps.terminals,
    clients: deps.links.bridgeClients(),
    launcher: deps.launcher,
    attachments: deps.attachments,
    clock: deps.options.clock,
  });
  return bridge;
}

export function buildControlLink(deps: {
  readonly host: Host;
  readonly options: NodeRuntimeOptions;
  readonly dialer: WsDialer;
  readonly identity: IdentityStore;
  readonly links: LinkManager;
  readonly ledger: RequestLedger;
  readonly runner: CommandRunner;
  readonly resources: ResourceSampler;
  readonly agents: AgentProber;
  readonly worktrees: WorktreeScanner;
  readonly outbox: FileOutbox;
  readonly refs: LateRefs;
  readonly onOpCall: OpCallHandler;
  readonly onDisconnected: () => void;
  readonly log: Logger;
}): ControlLink {
  const readFacts = deps.options.readFacts ?? (() => readNodeFacts({ nodeVersion: deps.options.nodeVersion, install: deps.options.install ?? "direct" }));
  const control = new ControlLink({
    dialer: deps.dialer,
    scheduler: deps.options.scheduler,
    identity: deps.identity,
    links: deps.links,
    ledger: deps.ledger,
    readFacts,
    readNetworkHosts: deps.options.readNetworkHosts ?? (() => networkHosts(deps.runner)),
    onOpCall: deps.onOpCall,
    callbacks: {
      onDisconnected: deps.onDisconnected,
      onConnected: (welcome) => {
        deps.host.name = welcome.device_name;
        runDetached("terminal_check", diagnoseAndReportTerminalHost(deps.options.terminalHost, deps.refs));
        if (deps.refs.agentFiles) control.sendAgentFiles(deps.refs.agentFiles);
        deps.resources.setIntervalSeconds(welcome.resources_interval_s);
        if (deps.agents.latest.length > 0) control.sendAgentsProbed([...deps.agents.latest]);
        // An empty registry also replaces the hub's cache after a reconnect.
        control.sendWorktrees([...deps.worktrees.latest]);
        if (deps.outbox.lastError !== undefined || deps.outbox.pendingBytes > 0) {
          control.sendOutboxState({
            pending_bytes: deps.outbox.pendingBytes,
            ...(deps.outbox.lastError === undefined ? {} : { error: deps.outbox.lastError }),
          });
        }
        if (deps.refs.updater) {
          runDetached("update_reconcile", deps.refs.updater.reconcileOnConnect());
        }
      },
      onResourcesRate: (intervalSeconds) => deps.resources.setIntervalSeconds(intervalSeconds),
      onUpdateRequested: (info) => {
        if (deps.refs.updater) runDetached("node_update", deps.refs.updater.applyUpdate(info));
      },
      onOutdated: (minVersion) => {
        if (deps.refs.updater) runDetached("node_outdated_update", deps.refs.updater.applyUpdate({ version: minVersion }));
      },
      onRemoved: () => deps.refs.onRemoved?.(),
    },
    log: deps.log,
  });
  return control;
}

export function fileReconciler(options: NodeRuntimeOptions, refs: LateRefs, log: Logger): (mode: ReconcileMode) => Promise<AgentFileStatus[]> {
  const reconcile = async (mode: ReconcileMode) => {
    const platform = options.platform ?? process.platform;
    const files = await reconcileAgentFiles(
      {
        homeDir: options.homeDir,
        bin: options.selfCommand?.[0] ?? options.selfBin,
        args: options.selfCommand?.slice(1),
        nodeDir: options.nodeDir,
        codexHome: options.baseEnv === undefined ? undefined : envValue(options.baseEnv, "CODEX_HOME", platform),
        platform,
        ...(options.agentProgramExists === undefined ? {} : { programExists: options.agentProgramExists }),
        clock: options.clock,
      },
      mode,
    );
    for (const file of files) if (file.state === "error" || file.state === "corrupt") log.warn("agent_file_failed", { agent: file.agent, kind: file.kind, state: file.state, reason: file.reason });
    refs.agentFiles = files;
    refs.control?.sendAgentFiles(files);
    return files;
  };
  // Startup and doctor requests can target the same hook files. Preserve the order of checks and repairs.
  let previous: Promise<unknown> = Promise.resolve();
  return (mode) => {
    const next = previous.then(() => reconcile(mode));
    previous = next.catch(() => undefined);
    return next;
  };
}
