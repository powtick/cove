// Node runtime wiring, terminal recovery and shutdown.

import type { Bridge, ShippedStore } from "@agent-bridge/bridge";
import { type Host, uuidV7 } from "@agent-bridge/protocol";
import type { Scheduler, TimerHandle } from "../platform/clock.js";
import { randomBytes } from "../platform/crypto.js";
import type { UnixSocketTransport } from "../platform/socket.js";
import { DEFAULT_AGENT_ADAPTERS } from "../shared/agent-adapters.js";
import { HOOK_HOLD_MAX_MS, NODE_TICK_INTERVAL_MS, PAGE_MAX_LIMIT, TERMINAL_FOREGROUND_INTERVAL_MS } from "../shared/constants.js";
import { runDetached } from "../shared/detached.js";
import { errorCodeForLog, type Logger, noopLogger } from "../shared/log.js";
import type { AgentFileStatus } from "../shared/schemas/device.js";
import { adapterPathFacts } from "./adapter-facts.js";
import type { AgentProber } from "./agents/prober.js";
import type { AgentSetupManager } from "./agents/setup.js";
import { CliSocketServer } from "./cli-socket/server.js";
import { fileBusy } from "./fs/limiter.js";
import type { FsOps } from "./fs/ops.js";
import type { PathPolicy } from "./fs/policy.js";
import { deliverSessionHook } from "./hooks/session.js";
import { TerminalTakeover } from "./hooks/takeover.js";
import type { ControlLink } from "./hub-link/control.js";
import { HubClient } from "./hub-link/hub-client.js";
import { LinkManager } from "./hub-link/links.js";
import type { FileOutbox } from "./hub-link/outbox.js";
import type { ReconcileMode } from "./integrations/plan.js";
import { AttachmentStager } from "./launcher/attachments.js";
import type { NodeLauncher } from "./launcher/launcher.js";
import type { RequestLedger } from "./requests/ledger.js";
import type { ResourceSampler } from "./resources/sampler.js";
import {
  buildAgentProber,
  buildBridge,
  buildControlLink,
  buildLauncher,
  buildOutboxAndStore,
  buildProgramEnv,
  buildSetupManager,
  createTerminalCallbacks,
  fileReconciler,
  type LateRefs,
  loadLocalStores,
  type NodeRuntimeOptions,
  resolvePlatformDeps,
} from "./runtime-builders.js";
import { buildFsOps, buildNodeOps, buildUpdater, buildWorkspaceSubsystems } from "./runtime-ops.js";
import type { IdentityStore } from "./storage/identity.js";
import { createNodePaths, type NodePaths } from "./storage/paths.js";
import { openTerminalSession, sendTerminalFrame } from "./terminal/bridge.js";
import { TerminalRecords } from "./terminal/records.js";
import { exitReason, type ReattachedTerminal, SessionTerminals, sessionExit } from "./terminal/sessions.js";
import { startupDecision } from "./terminal/startup.js";
import { SessionStartupLog } from "./terminal/startup-log.js";
import type { NodeUpdater } from "./update/updater.js";
import type { WorktreeOps } from "./worktrees/ops.js";
import type { RepoRegistry } from "./worktrees/repos.js";
import type { WorktreeScanner } from "./worktrees/scanner.js";

export type { NodeRuntimeOptions } from "./runtime-builders.js";

interface RuntimeDeps {
  readonly adapters: typeof DEFAULT_AGENT_ADAPTERS;
  readonly paths: NodePaths;
  readonly identity: IdentityStore;
  readonly outbox: FileOutbox;
  readonly store: ShippedStore;
  readonly bridge: Bridge;
  readonly links: LinkManager;
  readonly control: ControlLink;
  readonly terminals: SessionTerminals;
  readonly launcher: NodeLauncher;
  readonly attachments: AttachmentStager;
  readonly resources: ResourceSampler;
  readonly agents: AgentProber;
  readonly setup: AgentSetupManager;
  readonly repos: RepoRegistry;
  readonly worktrees: WorktreeScanner;
  readonly worktreeOps: WorktreeOps;
  readonly pathPolicy: PathPolicy;
  readonly fsOps: FsOps;
  readonly updater: NodeUpdater;
  readonly ledger: RequestLedger;
  readonly transport: UnixSocketTransport;
  readonly takeover: TerminalTakeover;
  readonly scheduler: Scheduler;
  readonly reconcileFiles: (mode: ReconcileMode) => Promise<AgentFileStatus[]>;
  readonly log: Logger;
}

export class NodeRuntime {
  readonly paths: NodePaths;
  readonly identity: IdentityStore;
  readonly outbox: FileOutbox;
  readonly store: ShippedStore;
  readonly bridge: Bridge;
  readonly links: LinkManager;
  readonly control: ControlLink;
  readonly terminals: SessionTerminals;
  readonly launcher: NodeLauncher;
  readonly attachments: AttachmentStager;
  readonly resources: ResourceSampler;
  readonly agents: AgentProber;
  readonly setup: AgentSetupManager;
  readonly repos: RepoRegistry;
  readonly worktrees: WorktreeScanner;
  readonly worktreeOps: WorktreeOps;
  readonly pathPolicy: PathPolicy;
  readonly fsOps: FsOps;
  readonly updater: NodeUpdater;
  readonly ledger: RequestLedger;
  readonly cliSocket: CliSocketServer;

  readonly #scheduler: Scheduler;
  readonly #reconcileFiles: (mode: ReconcileMode) => Promise<AgentFileStatus[]>;
  readonly #log: Logger;
  readonly #previousSessions: readonly string[];
  readonly #startupClosing = new Map<string, string>();
  readonly #startupLog: SessionStartupLog;
  readonly #takeover: TerminalTakeover;
  #foregroundTimer: TimerHandle | undefined;
  #foregroundCheck: Promise<void> | undefined;
  #tickTimer: TimerHandle | undefined;
  #reattached: ReattachedTerminal[] = [];
  #startupRecovery: Promise<void> | undefined;
  #startupReconciled = false;
  #started = false;
  #stopping: Promise<void> | undefined;
  readonly #removed = Promise.withResolvers<void>();

  /** Resolves after revocation has retired the programs and shut down the runtime. */
  get removed(): Promise<void> {
    return this.#removed.promise;
  }
  /** Set once the hub said this node was removed: ending its programs and dropping what it kept of their sessions. */
  #retiring: Promise<void> | undefined;

  private constructor(deps: RuntimeDeps) {
    this.paths = deps.paths;
    this.identity = deps.identity;
    this.outbox = deps.outbox;
    this.store = deps.store;
    this.bridge = deps.bridge;
    this.links = deps.links;
    this.control = deps.control;
    this.terminals = deps.terminals;
    this.launcher = deps.launcher;
    this.attachments = deps.attachments;
    this.resources = deps.resources;
    this.agents = deps.agents;
    this.setup = deps.setup;
    this.repos = deps.repos;
    this.worktrees = deps.worktrees;
    this.worktreeOps = deps.worktreeOps;
    this.pathPolicy = deps.pathPolicy;
    this.fsOps = deps.fsOps;
    this.updater = deps.updater;
    this.ledger = deps.ledger;
    this.cliSocket = new CliSocketServer({
      socketPath: deps.paths.cliSocketFile,
      adapters: deps.adapters,
      transport: deps.transport,
      control: deps.control,
      sessionAgent: (id) => deps.launcher.liveAgent(id),
      sessionDirectory: (id) => deps.launcher.cwdOf(id),
      cancelTransfer: (batch) => deps.attachments.cancelTransfer(batch),
      uploadFile: (path, transfer) => deps.fsOps.work.run({ op: "attachment/upload", path }, () => deps.attachments.upload(deps.pathPolicy, path, transfer), fileBusy),
      resolveTerminalHook: async (hook) => {
        if (deps.identity.current?.credential === undefined || this.#retiring !== undefined) return;
        return deps.takeover.resolve(hook);
      },
      receiveHook: (session, body) => deliverSessionHook(deps.bridge, deps.control.connected, session, body),
      log: deps.log,
    });
    this.#takeover = deps.takeover;
    this.#scheduler = deps.scheduler;
    this.#reconcileFiles = deps.reconcileFiles;
    this.#log = deps.log;
    this.#startupLog = new SessionStartupLog(deps.log);
    this.#previousSessions = deps.store.sessions();
  }

  get reattachedTerminals(): readonly ReattachedTerminal[] {
    return this.#reattached;
  }

  static async create(options: NodeRuntimeOptions): Promise<NodeRuntime> {
    if (HOOK_HOLD_MAX_MS <= 0) throw new Error("invalid HOOK_HOLD_MAX_MS");
    const paths = createNodePaths(options.nodeDir);
    const log = options.log ?? noopLogger;
    const rand = options.random ?? randomBytes;
    const makeId = () => uuidV7(options.clock.now(), rand(10));
    const { identity, loadedIdentity, ledger, repos } = await loadLocalStores(paths, options, makeId);
    const refs: LateRefs = {};
    const reconcileFiles = fileReconciler(options, refs, log);
    const { outbox, store } = await buildOutboxAndStore(paths, loadedIdentity, options, refs, log);
    const { dialer, transport, httpClient, runner, statsReader, agentFs, catalog } = resolvePlatformDeps(paths, options);
    const hub = new HubClient({ dialer, http: httpClient, identity, clock: options.clock, scheduler: options.scheduler, log });
    const links = new LinkManager({ hub, store, getBridge: () => refs.bridge, onStoreLinked: () => refs.onStoreLinked?.(), log });
    const attachments = new AttachmentStager({ paths, hub, log });
    const records = new TerminalRecords(paths.terminalsFile);
    const callbacks = createTerminalCallbacks(refs, options.terminalHost);
    const terminals = await SessionTerminals.open({ records, host: options.terminalHost, scheduler: options.scheduler, callbacks, log });
    refs.terminals = terminals;
    const programs = buildProgramEnv(options, runner, catalog);
    const agents = buildAgentProber({ runner, programs, options, catalog, refs });
    const setup = buildSetupManager({ terminals, agents, programs, options, catalog, refs, makeId, log });
    refs.setup = setup;
    const launcher = buildLauncher({ paths, terminals, repos, attachments, agents, programs, refs, options, catalog, onEndedAtStart: callbacks.onExited, log });
    refs.launcher = launcher;

    const { worktrees, pathPolicy, worktreeOps, resources } = buildWorkspaceSubsystems({ paths, deviceId: loadedIdentity.device_id, repos, ledger, runner, statsReader, launcher, options, refs, log });
    const updater = buildUpdater({ paths, options, hub, runner, refs, log });
    refs.updater = updater;
    const fsOps = buildFsOps({ pathPolicy, runner, hub, launcher, options, refs, makeId, log });

    await agents.probeNow();
    const adapterFacts = await adapterPathFacts(options, options.adapters ?? DEFAULT_AGENT_ADAPTERS);
    const host: Host = { id: loadedIdentity.host_id };
    const bridge = buildBridge({ options, adapterFacts, defaultAdapters: DEFAULT_AGENT_ADAPTERS, host, store, agentFs, terminals, links, launcher, attachments, agents, refs, makeId });
    refs.bridge = bridge;

    const { onOpCall, onDisconnected } = buildNodeOps({ options, worktreeOps, pathPolicy, fsOps, setup, runner, launcher, agents, refs, reconcileFiles });
    const control = buildControlLink({ options, hub, identity, host, links, ledger, runner, resources, agents, worktrees, outbox, refs, onOpCall, onDisconnected, log });
    refs.control = control;

    const takeover = new TerminalTakeover({
      host: options.terminalHost,
      terminals,
      bridge,
      launcher,
      worktrees,
      repos,
      runner,
      catalog,
      makeId,
      adapters: options.adapters ?? DEFAULT_AGENT_ADAPTERS,
      device: loadedIdentity.device_id,
      home: options.homeDir,
      facts: adapterFacts,
      version: (id) => agents.latest.find((entry) => entry.agent === id)?.version,
      platform: options.platform ?? process.platform,
    });
    const runtime = new NodeRuntime({
      adapters: options.adapters ?? DEFAULT_AGENT_ADAPTERS,
      paths,
      identity,
      outbox,
      store,
      bridge,
      links,
      control,
      terminals,
      launcher,
      attachments,
      resources,
      agents,
      setup,
      repos,
      worktrees,
      worktreeOps,
      pathPolicy,
      fsOps,
      updater,
      ledger,
      transport,
      takeover,
      scheduler: options.scheduler,
      reconcileFiles,
      log,
    });
    runtime.#onLifecycle(refs);
    return runtime;
  }

  #onLifecycle(refs: LateRefs): void {
    refs.stopForUpdate = () => this.stop({ detachTerminals: true });
    // A host that comes up after the node did: open the sessions it could not attach at start.
    refs.onReattached = (terminal) => runDetached("terminal_reopen", this.#retiring === undefined ? this.reopenReattached(terminal) : this.#endReattached(terminal));
    refs.onStartupInventory = refs.onStoreLinked = () => this.#recoverAfterStartup();
    refs.onRemoved = () => {
      if (this.#retiring !== undefined) return;
      this.#retiring = this.#retire();
      runDetached("node_removed", this.#stopRemoved(this.#retiring));
    };
  }

  async #stopRemoved(retiring: Promise<void>): Promise<void> {
    try {
      await retiring;
    } finally {
      try {
        await this.stop();
      } finally {
        this.#removed.resolve();
      }
    }
  }

  /** Reattaches surviving terminals, purges stale temp files, opens CLI socket, and starts hub control link. */
  async start(): Promise<void> {
    if (this.#started) return;
    this.#stopping = undefined;
    this.#started = true;

    await this.updater.cleanupAtStartup();
    await this.#reconcileFiles("install");
    this.#reattached = await this.terminals.reattachAll();
    // Records not attached yet (the host is not up) still own their launch files; clean only the rest.
    await this.launcher.cleanupStale(new Set(this.terminals.recordedSessions()));

    await this.worktrees.scanNow();
    for (const terminal of this.#reattached) {
      await this.#reopenReattachedSession(terminal);
    }

    await this.cliSocket.start();
    this.agents.start(false);
    this.resources.start(false);
    this.control.start();

    this.#foregroundTimer = this.#scheduler.scheduleEvery(() => {
      if (this.#foregroundCheck !== undefined) return;
      this.#foregroundCheck = this.terminals.checkForegrounds().finally(() => {
        this.#foregroundCheck = undefined;
      });
      runDetached("foreground_check", this.#foregroundCheck);
    }, TERMINAL_FOREGROUND_INTERVAL_MS);
    this.#tickTimer = this.#scheduler.scheduleEvery(() => {
      runDetached("bridge_tick", this.bridge.tick());
      this.store.tick();
      if (!this.#startupReconciled) this.#recoverAfterStartup(true);
    }, NODE_TICK_INTERVAL_MS);
  }

  /** Stops timers, the local socket and the hub link, flushes the outbox, and detaches running terminals. */
  stop(options: { readonly detachTerminals?: boolean } = {}): Promise<void> {
    this.#stopping ??= this.#stop(options);
    return this.#stopping;
  }

  async #stop(options: { readonly detachTerminals?: boolean }): Promise<void> {
    if (!this.#started) return;
    this.#started = false;
    this.#foregroundTimer?.cancel();
    await this.#foregroundCheck;
    this.#tickTimer?.cancel();
    this.#tickTimer = undefined;
    this.resources.stop();
    this.agents.stop();
    this.fsOps.stop();
    this.control.stop();
    await this.cliSocket.stop();
    await this.#startupRecovery;
    await this.store.flush().catch(() => undefined);
    await this.bridge.idle();
    await this.terminals.idle();
    if (this.#retiring !== undefined) {
      // Removed: the retirement finishes first, and what was written since (an observed agent's hooks) is not shipped either.
      await this.#retiring.catch(() => undefined);
      await this.store.discard().catch(() => undefined);
    }
    if (options.detachTerminals !== false) {
      this.terminals.detachAll();
    }
  }

  /**
   * Removed from the domain: every program this node runs is ended, and once their exits closed the sessions, what
   * this machine kept of them goes (records not shipped yet, launch files). The hub has their history and closed
   * them itself; nothing of theirs may reach it should this machine join again.
   */
  async #retire(): Promise<void> {
    await this.terminals.endAll();
    await this.bridge.idle();
    await this.store.discard();
    await this.launcher.cleanupStale(new Set(this.terminals.recordedSessions()));
  }

  /** A terminal the host gave back after the node was removed: its program is ended, its session not opened. */
  async #endReattached(terminal: ReattachedTerminal): Promise<void> {
    if (terminal.alive) await this.terminals.end(terminal.session);
    else await this.launcher.onSessionEnded(terminal.session, terminal.record.run);
  }

  /** Opens a session whose terminal attached after start (the host came up late). */
  reopenReattached(terminal: ReattachedTerminal): Promise<void> {
    return this.#reopenReattachedSession(terminal);
  }

  /** The hosted history can still list a running session whose local terminal record is gone. */
  #recoverAfterStartup(retryInventory = false): void {
    if (!this.#started || this.#startupReconciled || this.#startupRecovery !== undefined) return;
    if (this.terminals.startupInventory === undefined ? !retryInventory : !this.store.linked) return;
    this.#startupRecovery = this.#reconcileStartup()
      .catch((error: unknown) => this.#startupLog.failed(error))
      .finally(() => {
        this.#startupRecovery = undefined;
      });
  }

  async #reconcileStartup(): Promise<void> {
    if (this.terminals.startupInventory === undefined) await this.terminals.retryStartupInventory();
    const inventory = this.terminals.startupInventory;
    if (!this.#started || inventory === undefined || !this.store.linked) return;
    await this.#closeMissingSessions(inventory.live);
    if (this.#started) await inventory.endArchived((sessions) => this.control.archivedSessions(sessions));
    if (this.#started) this.#startupLog.recovered();
    this.#startupReconciled = this.#started && this.#startupClosing.size === 0;
  }

  async #closeMissingSessions(inventory: ReadonlySet<string>): Promise<void> {
    // A partial close can have opened a Bridge session. Keep ownership until the exit is reported so it can be retried.
    for (const [session, agent] of this.#startupClosing) {
      if (!this.#started) return;
      await this.#closeMissingSession(session, agent);
    }
    // Only resume the durable stream from the node's own checkpoint/outbox. Do not create a new stream for an
    // unrelated session or one whose local timeline head is gone.
    const missing = new Set(this.#previousSessions.filter((id) => !inventory.has(id) && !this.#startupClosing.has(id) && this.bridge.engine.session(id) === undefined));
    let before: string | undefined;
    while (this.#started && missing.size > 0) {
      const page = await this.store.listSummaries({ archived: false, limit: PAGE_MAX_LIMIT, ...(before === undefined ? {} : { before }) });
      for (const summary of page.summaries) {
        if (!missing.delete(summary.id) || !this.#started) continue;
        if (startupDecision(summary, inventory, this.bridge.engine.session(summary.id) !== undefined) !== "close") continue;
        this.#startupClosing.set(summary.id, summary.agent.id);
        await this.#closeMissingSession(summary.id, summary.agent.id);
      }
      if (page.next === undefined) return;
      before = page.next;
    }
  }

  async #closeMissingSession(session: string, agent: string): Promise<void> {
    try {
      // Open the existing history cold; closeSession hydrates it so pending interactions are cancelled in order.
      if (this.bridge.engine.session(session) === undefined) await this.bridge.openSession({ id: session, agent, source: "terminal" });
      await this.launcher.onSessionEnded(session);
      await this.bridge.closeSession(session);
      this.#startupClosing.delete(session);
      this.#startupLog.recovered(session);
    } catch (error) {
      this.#startupLog.failed(error, session);
    }
  }

  async #reopenReattachedSession(terminal: ReattachedTerminal): Promise<void> {
    // An exit while the host was unavailable bypasses the live terminal callback.
    if (!terminal.alive) runDetached("session_exit_cleanup", this.updater.cleanupOldBinaries());
    if (terminal.record.setup !== undefined) {
      await this.setup.reattach(terminal);
      return;
    }
    const agent = terminal.record.agent ?? "shell";
    const run = terminal.record.run ?? `${terminal.session}.1`;
    const trackedCwd = terminal.record.cwd ?? (terminal.record.workspace_id !== undefined ? this.repos.getById(terminal.record.workspace_id)?.path : undefined);
    try {
      if (trackedCwd !== undefined) {
        // Late host inventories can deliver several reattachments together. Keep the saved cwd if the queue is full.
        const cwd = await this.fsOps.work.run({ op: "terminal/reattach", path: trackedCwd, session: terminal.session }, () => this.worktrees.physicalPath(trackedCwd), trackedCwd);
        this.launcher.trackSessionCwd(terminal.session, cwd, terminal.record.workspace_id, terminal.record.subdir, run);
      }
      if (terminal.record.foreground_pid !== undefined && terminal.alive) {
        await this.#takeover.open(terminal, true);
        return;
      }
      await openTerminalSession(this.bridge, this.terminals, {
        id: terminal.session,
        agent,
        source: "terminal",
        ...(terminal.record.native_id === undefined ? {} : { native_id: terminal.record.native_id }),
        reattach: { run },
        terminal: { writable: terminal.alive, cols: terminal.cols, rows: terminal.rows, screen: true },
      });
      await this.bridge.onTerminalResized(terminal.session, terminal.cols, terminal.rows);
      // The paint may have been fed while the session was being opened; take the screen after it settled.
      await this.terminals.settled(terminal.session);
      await sendTerminalFrame(this.bridge, this.terminals, terminal);
      if (!terminal.alive) {
        const reason = exitReason(terminal);
        await this.launcher.onSessionEnded(terminal.session, run);
        await this.bridge.closeSession(terminal.session, reason, sessionExit(terminal));
      }
    } catch (error) {
      // If adapter is absent or session was never opened in this configuration, keep the terminal on its own.
      this.#log.warn("terminal_reopen_failed", { session: terminal.session, agent, code: errorCodeForLog(error, "terminal_reopen_failed") });
    }
  }
}
