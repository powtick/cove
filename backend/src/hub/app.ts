// The running hub, without its sockets: the gateway in front of the aggregator, the nodes' control connections and
// links, the HTTP routes, and the state they share. The server (`platform/hub-server.ts`) and the contract tests
// both drive this; nothing here opens a socket or reads the real clock.
import { Aggregator, AggregatorEngine } from "@agent-bridge/aggregator";
import { type ContentDecoder, rawContentDecoder } from "@agent-bridge/bridge";
import type { SessionSummary } from "@agent-bridge/protocol";
import { DEFAULT_MODULES, type HubModule } from "../ops/modules.js";
import type { MobilePush } from "../platform/apns.js";
import type { Scheduler, TimerHandle } from "../platform/clock.js";
import { SecretBox } from "../platform/crypto.js";
import type { SqlDatabase } from "../platform/db.js";
import { DEFAULT_AGENT_ADAPTERS } from "../shared/agent-adapters.js";
import type { Clock } from "../shared/clock.js";
import { LIMITER_PRUNE_INTERVAL_MS } from "../shared/constants.js";
import { runDetached } from "../shared/detached.js";
import { errorCodeForLog, type Logger, noopLogger } from "../shared/log.js";
import { AddressLimiter } from "./auth/limiter.js";
import { WatchedStore } from "./db/abp-store/watched.js";
import { forgetInbox } from "./db/repos/inbox.js";
import { nodeHosts } from "./db/repos/nodes.js";
import { recoverPluginNotices } from "./db/repos/plugin-notices.js";
import { orphanUnfinished } from "./db/repos/requests.js";
import { ResourceBoard } from "./devices/resources.js";
import type { FsBlobStore } from "./files/fs-blob-store.js";
import type { AttachmentStore } from "./files/store.js";
import { Uploads } from "./files/uploads.js";
import { AggregatorUpstream } from "./gateway/aggregator.js";
import { Gateway } from "./gateway/gateway.js";
import { HubSelf } from "./gateway/self.js";
import type { Upstream } from "./gateway/transport.js";
import { AgentSetupRegistry } from "./handlers/agent-setup.js";
import type { BackupStarter, Effects, HubIdentity } from "./handlers/context.js";
import { FsDownloadRegistry } from "./handlers/fs-downloads.js";
import { FsWatchHub } from "./handlers/fs-watch.js";
import type { SessionReads } from "./handlers/read.js";
import { onHubStartedUpdates, type UpdateHandlerDeps } from "./handlers/updates.js";
import { HubHttp } from "./http/router.js";
import { beginInbox } from "./modules/inbox/begin.js";
import { concernsInbox } from "./modules/inbox/fold.js";
import { Inbox } from "./modules/inbox/service.js";
import type { PluginMachine, PluginModule } from "./modules/plugins/module.js";
import { wirePlugins } from "./modules/plugins/wire.js";
import { PushCoordinator } from "./modules/push/coordinator.js";
import { pushReader, withdrawAll } from "./modules/push/timeline.js";
import type { NodeIdentity } from "./nodes/authenticate.js";
import { NodeControl } from "./nodes/control.js";
import { type LinkSocket, NodeLinks } from "./nodes/links.js";
import { type ControlSink, NodeRegistry, type OnlineNode } from "./nodes/registry.js";
import { closeSessionsOf, type RetirementPorts, retireNodes } from "./nodes/retire.js";
import { relevant } from "./notices/notice.js";
import { Presence } from "./presence.js";
import type { Schedules } from "./schedules/service.js";
import { wireSchedules } from "./schedules/wire.js";
import { archiveEnded, hasEnded } from "./sessions/archive.js";
import type { SessionDeps } from "./sessions/deps.js";
import { SessionFollower } from "./sessions/follower.js";
import { InFlightLaunches } from "./sessions/launches.js";
import { SwitchCoordinator } from "./sessions/switch-coordinator.js";
import { backfillHomes } from "./topics/home.js";
import { topicEffects } from "./topics/started.js";
import { PeerEvents } from "./watch/peer-events.js";

export interface HubAppOptions {
  readonly update?: Pick<UpdateHandlerDeps, "releases" | "releasePublicKeyPem" | "availableUpdate" | "releasePull" | "upgradeHub" | "restartHub">;
  readonly deferUpdateHealth?: boolean;
  readonly mobilePush?: MobilePush | undefined;
  readonly wakeJobs?: () => void;
  readonly modules?: readonly HubModule[];
  readonly db: SqlDatabase;
  readonly clock: Clock;
  readonly scheduler: Scheduler;
  readonly newId: () => string;
  readonly randomBytes: (count: number) => Uint8Array;
  readonly masterKey: Uint8Array;
  readonly hub: HubIdentity;
  readonly onHostAddresses?: ((hosts: string[]) => Promise<void>) | undefined;
  /** This run's boot number (the `epoch` of every cursor): different on every start. */
  readonly epoch: number;
  readonly minClient: { readonly desktop: string; readonly ios: string };
  readonly backups: BackupStarter;
  readonly attachmentStore: AttachmentStore;
  readonly fsBlobStore: FsBlobStore;
  readonly dirWritable: (path: string) => Promise<boolean>;
  readonly contentDecoder?: ContentDecoder;
  readonly releaseKey?: string | undefined;
  /** What the module `plugins` runs on; without it the module has nothing to run. */
  readonly plugins?: PluginMachine | undefined;
  readonly log?: Logger;
  /** Wraps the gateway's way into the aggregator (the contract tests trace what the gateway lets through). */
  readonly wrapUpstream?: (upstream: Upstream) => Upstream;
}

function sessionReads(store: WatchedStore): SessionReads {
  return {
    async turns(session, limit, before) {
      const head = await store.head(session);
      if (head.epoch === 0) return undefined;
      return store.readTurns(session, head.epoch, { limit, ...(before === undefined ? {} : { before_pos: before }) });
    },
  };
}

export class HubApp {
  readonly presence = new Presence();
  readonly push: PushCoordinator | undefined;
  readonly inbox: Inbox | undefined;
  readonly plugins: PluginModule | undefined;
  readonly pushTimeline: SessionFollower;
  /** Reads the same events for the inbox, on its own; absent while the module is off. */
  readonly inboxTimeline: SessionFollower | undefined;
  /** Scheduled tasks; absent while the module `automations` is off. */
  readonly schedules: Schedules | undefined;
  readonly gateway: Gateway;
  readonly aggregator: Aggregator;
  readonly registry: NodeRegistry;
  readonly links: NodeLinks;
  readonly resources = new ResourceBoard();
  /** Launches stamped and not yet recorded: session create, resume and fork add them, `launch_params` reads them. */
  readonly launches: InFlightLaunches;
  readonly #secretBox: SecretBox;
  readonly #agentSetups: AgentSetupRegistry;
  readonly #switchCoordinator: SwitchCoordinator;
  /** The hub's own connection to the aggregator. */
  readonly self: HubSelf;
  readonly http: HubHttp;
  readonly uploads: Uploads;
  readonly fsDownloads: FsDownloadRegistry;
  readonly fsWatches: FsWatchHub;
  /** Failed pairing and node join attempts, in memory; entries whose window has passed are forgotten every minute. */
  readonly limiters = { pairing: new AddressLimiter(), join: new AddressLimiter() };
  readonly #options: HubAppOptions;
  readonly #log: Logger;
  readonly #store: WatchedStore;
  readonly #hosts = new Set<string>();
  /** The latest control connection of each node, so a removed node can be cut off. */
  readonly #controls = new Map<string, NodeControl>();
  readonly #updateReady = Promise.withResolvers<void>();
  #summaries: Promise<void> = Promise.resolve();
  #pruning: TimerHandle | undefined;
  #fileCleanup: Promise<void> | undefined;

  private constructor(options: HubAppOptions) {
    this.#options = options;
    this.#log = options.log ?? noopLogger;
    const { db, clock, scheduler, newId, mobilePush: mobile } = options;
    this.launches = new InFlightLaunches(clock);
    this.#secretBox = new SecretBox(options.masterKey, options.randomBytes);
    this.#agentSetups = new AgentSetupRegistry((conn, params) => this.gateway.loginHint(conn, params));
    this.#switchCoordinator = new SwitchCoordinator(options.scheduler);
    this.uploads = new Uploads({ db, clock, newId: options.newId, store: options.attachmentStore });
    this.registry = new NodeRegistry({ db, clock });
    this.fsDownloads = new FsDownloadRegistry({ clock, newId: options.newId, nodes: this.registry, store: options.fsBlobStore });
    this.fsWatches = new FsWatchHub({ newId: options.newId, nodes: this.registry, notify: (conn, params) => this.gateway.fsChanged(conn, params) });
    const upstream = new AggregatorUpstream(() => this.aggregator, this.#log);
    this.links = new NodeLinks(
      this.registry,
      options.scheduler,
      () => ({
        bytes: (link, bytes) => this.aggregator.onLinkBytes(link, bytes),
        closed: (link, reason) => this.aggregator.onLinkClosed(link, reason),
      }),
      this.#log,
    );
    const modules = options.modules ?? DEFAULT_MODULES;
    const wake = options.wakeJobs ?? (() => undefined);
    this.push = modules.includes("push") ? new PushCoordinator({ db, clock, scheduler, domain: options.hub.id, newId, box: this.#secretBox, wake, mobile, presence: this.presence }) : undefined;
    this.inbox = modules.includes("inbox") ? this.#makeInbox(options) : undefined;
    this.schedules = modules.includes("automations")
      ? wireSchedules({ db, clock, scheduler, newId, push: this.push, inbox: this.inbox, wake, log: this.#log, gateway: () => this.gateway, capabilities: (device) => this.#capabilities(device) })
      : undefined;
    this.plugins = modules.includes("plugins") ? this.#makePlugins(options) : undefined;
    const peerEvents = new PeerEvents(options.epoch);
    const store = this.#watchStore(db, peerEvents);
    this.pushTimeline = new SessionFollower(db, store, pushReader(db, this.push, options.hub.id), (session) => this.#log.error("push_timeline_failed", { session }));
    this.inboxTimeline = this.inbox && new SessionFollower(db, store, this.inbox.reader, (session) => this.#log.error("inbox_timeline_failed", { session }));
    this.#store = store;
    const engine = new AggregatorEngine({ server: { name: "cove-hub", version: options.hub.version }, contentDecoder: options.contentDecoder ?? rawContentDecoder(DEFAULT_AGENT_ADAPTERS) });
    this.aggregator = new Aggregator(engine, { clients: upstream.clients, upstreams: this.links, store, clock: { now: () => clock.now().getTime() } });
    this.self = new HubSelf(upstream, () => this.aggregator.engine, { name: "cove-hub", version: options.hub.version });
    const live = { node: (device: string) => this.registry.live(device), clientOnline: (client: string) => this.gateway.clientOnline(client), resources: this.resources };
    this.gateway = new Gateway({
      deps: {
        modules,
        presence: this.presence,
        push: this.push,
        inbox: this.inbox,
        plugins: this.plugins,
        schedules: this.schedules,
        ...options.update,
        onUpgradeError: (error) => this.#log.error("hub_upgrade_failed", { code: errorCodeForLog(error) }),
        dispatchToNode: (device, frame) => this.registry.get(device)?.send(frame),
        pause: (ms) => new Promise<void>((resolve) => scheduler.scheduleOnce(resolve, ms)),
        nodeProtocol: (device) => this.registry.get(device)?.protocol,
        db,
        clock,
        secretBox: this.#secretBox,
        randomBytes: options.randomBytes,
        agentSetups: this.#agentSetups,
        switchCoordinator: this.#switchCoordinator,
        newId: options.newId,
        live,
        hub: options.hub,
        backups: options.backups,
        dirWritable: options.dirWritable,
        nodes: this.registry,
        abp: this.self,
        peer: this.self,
        peerEvents,
        launches: this.launches,
        fsDownloads: this.fsDownloads,
        fsWatches: this.fsWatches,
        gateway: () => this.gateway,
        reads: sessionReads(store),
        wakeJobs: wake,
      },
      upstream: options.wrapUpstream?.(upstream) ?? upstream,
      cliAbp: this.self,
      epoch: options.epoch,
      minClient: options.minClient,
      log: this.#log,
      onSessions: (ids) => this.#notifyFollowers(ids),
      onResourcesRate: (intervalS) => this.registry.broadcast({ type: "resources_rate", interval_s: intervalS }),
      retireNodes: (devices) => retireNodes(this.#retirement, devices),
    });
    this.http = this.#makeHttp(options);
  }

  #notifyFollowers(ids: readonly string[]) {
    for (const follower of this.#followers) follower.available(ids);
  }

  #makePlugins({ plugins, db, clock, scheduler, newId, attachmentStore: attachments, hub }: HubAppOptions) {
    if (!plugins) return;
    const runtime = { db, clock, scheduler, newId, attachments, hubVersion: hub.version, secretBox: this.#secretBox, log: this.#log };
    return wirePlugins(plugins, { ...runtime, schedules: this.schedules, push: this.push, inbox: this.inbox, gateway: () => this.gateway });
  }

  #makeInbox({ db, clock, newId, hub }: HubAppOptions) {
    return new Inbox({
      db,
      clock,
      newId,
      domain: hub.id,
      presence: this.presence,
      eventChanged: async (ids) => {
        await this.push?.pluginEvents(ids);
      },
      changed: (ids) => this.gateway.publisher.inbox(ids),
    });
  }

  #makeHttp(options: HubAppOptions): HubHttp {
    const { db, clock } = options;
    return new HubHttp({
      db,
      clock,
      newId: options.newId,
      randomBytes: options.randomBytes,
      push: this.push,
      pairLimiter: this.limiters.pairing,
      joinLimiter: this.limiters.join,
      minClient: options.minClient,
      hub: options.hub,
      releaseKey: options.releaseKey,
      releases: options.update?.releases,
      fsDownloads: this.fsDownloads,
      attachments: {
        db,
        uploads: this.uploads,
        store: options.attachmentStore,
        launching: (device, ref) => this.launches.carries(device, ref),
      },
      effects: (effects) => this.gateway.applyEffects(effects),
      closeClients: (clients, reason) => this.gateway.closeClients(clients, reason),
    });
  }

  /**
   * Starts over the database as it is: requests that were in flight when the hub stopped are `unknown` now, and
   * every node in use is put behind the aggregator (connected once it dials in).
   */
  static async start(options: HubAppOptions): Promise<HubApp> {
    await orphanUnfinished(options.db, options.clock.now());
    const app = new HubApp(options);
    await app.uploads.recover();
    if (!app.push) await withdrawAll(options.db, options.clock.now());
    if (app.inbox) await beginInbox(options.db, app.inbox, options.hub.id, options.clock.now());
    else await forgetInbox(options.db);
    if (app.inbox && app.push) await app.push.pluginEvents(await recoverPluginNotices(options.db));
    for (const follower of app.#followers) await follower.recover();
    for (const node of await nodeHosts(options.db)) {
      // A removal the hub stopped in the middle of is finished before the sessions are read again.
      if (node.removed) await closeSessionsOf(app.#retirement, node.device_id);
      await app.#host(node.host_id, node.name);
    }
    await app.schedules?.sweep();
    app.#pruning = options.scheduler.scheduleEvery(() => app.#prune(), LIMITER_PRUNE_INTERVAL_MS);
    if (!options.deferUpdateHealth) await app.confirmUpdateHealth();
    return app;
  }

  async confirmUpdateHealth(): Promise<void> {
    const resumed = await onHubStartedUpdates(this.gateway.deps);
    if (resumed) await this.gateway.applyEffects(resumed.effects);
    this.#updateReady.resolve();
  }

  /** A node's authenticated control connection. */
  nodeControl(node: NodeIdentity, sink: ControlSink): NodeControl {
    const control = new NodeControl(
      {
        db: this.#options.db,
        clock: this.#options.clock,
        hub: this.#options.hub,
        topicsEnabled: this.gateway.deps.modules.includes("topics"),
        onHostAddresses: node.dockerHost ? this.#options.onHostAddresses : undefined,
        registry: this.registry,
        resources: this.resources,
        publisher: this.gateway.publisher,
        launches: this.launches,
        secretBox: this.#secretBox,
        // With the module off there are no plugin skills, and agents lose those they have.
        pluginParams: () => this.plugins?.plugins.launchParams() ?? Promise.resolve({ skills: [] }),
        callCli: (principal, op, params, isOpen, requestId) => this.gateway.callCli(principal, op, params, isOpen, requestId),
        applyEffects: (effects) => this.gateway.applyEffects(effects),
        updateDeps: this.gateway.deps,
        updateReady: this.#updateReady.promise,
        online: (online, name) => this.#online(online, name),
        offline: (offline) => this.#offline(offline),
        agentSetup: {
          hint: (device, hint) => this.#agentSetups.onNodeLoginHint(device, hint),
          disconnected: (device) => {
            this.#agentSetups.onNodeDisconnected(device);
            this.#switchCoordinator.disconnected(device);
          },
        },
        files: {
          changed: (device, watch, paths) => this.fsWatches.onNodeFsChanged(device, watch, paths),
          disconnected: (device) => {
            this.fsWatches.onNodeDisconnected(device);
            this.fsDownloads.onNodeDisconnected(device);
          },
        },
        log: this.#log,
      },
      node,
      sink,
    );
    this.#controls.set(node.device, control);
    return control;
  }

  /** A node dialled a link the hub asked it for; `false` when it did not. */
  acceptLink(node: NodeIdentity, link: string, socket: LinkSocket): boolean {
    return this.links.accept(node.device, link, socket);
  }

  /** Lets time pass for the aggregator: pings, silent links, reconnecting. */
  tick(): Promise<void> {
    this.schedules?.look();
    return this.aggregator.tick();
  }

  /** Resolves once the aggregator and the session list pushes have caught up. */
  async idle(): Promise<void> {
    await this.aggregator.idle();
    await this.#summaries;
    await this.schedules?.idle();
    for (const follower of this.#followers) await follower.idle();
    await this.#fileCleanup;
    await this.gateway.upgraded();
  }

  /** Tells every client the hub is going, then closes the nodes' connections. */
  async close(): Promise<void> {
    this.#pruning?.cancel();
    this.schedules?.close();
    this.#switchCoordinator.close();
    this.plugins?.approvals?.stop();
    await this.plugins?.plugins.stop();
    await this.push?.flushPluginEvents();
    await this.fsDownloads.close().catch(() => this.#log.error("fs_download_close", {}));
    await this.#fileCleanup;
    await this.gateway.closeAll("hub_restarting");
    await this.self.close();
    for (const node of this.registry.all()) {
      await this.links.nodeGone(node.device);
      node.send({ type: "closing", reason: "hub_restarting" });
      node.close("hub_restarting");
    }
    await this.idle();
  }

  get #followers(): SessionFollower[] {
    return [this.pushTimeline, ...(this.inboxTimeline ? [this.inboxTimeline] : [])];
  }

  #prune(): void {
    const now = this.#options.clock.now().getTime();
    for (const follower of this.#followers) follower.retry();
    if (this.schedules) runDetached("task_sweep", this.schedules.sweep(), (task) => this.#log.error(task, {}));
    this.limiters.pairing.prune(now);
    this.limiters.join.prune(now);
    this.#fileCleanup ??= this.fsDownloads
      .sweep()
      .catch(() => this.#log.error("fs_download_cleanup", {}))
      .finally(() => {
        this.#fileCleanup = undefined;
      });
  }

  async #host(host: string, name: string): Promise<void> {
    if (this.#hosts.has(host)) return this.aggregator.retryUpstream(host);
    this.#hosts.add(host);
    await this.aggregator.addUpstream({ host: { id: host, name }, hosted: true });
  }

  /** What retiring a removed node does to the running hub (`nodes/retire.ts`). */
  get #retirement(): RetirementPorts {
    const { db, clock } = this.#options;
    return {
      db,
      clock,
      store: this.#store,
      log: this.#log,
      cut: async (device) => {
        await this.#controls.get(device)?.remove();
        this.#controls.delete(device);
      },
      detach: async (host) => {
        if (!this.#hosts.delete(host)) return;
        await this.aggregator.removeUpstream(host);
        await this.aggregator.idle();
      },
      attach: (host, name) => this.#host(host, name),
    };
  }

  async #online(node: OnlineNode, name: string): Promise<void> {
    await this.gateway.publisher.devices([node.device]);
    if (node.topicHomes && this.gateway.deps.modules.includes("topics"))
      runDetached(
        "topic_homes",
        backfillHomes(this.sessions, node.device).then((ids) => this.gateway.publisher.effects({ topics: ids, homeNames: ids })),
        (task) => this.#log.warn(task, {}),
      );
    // Connecting waits for the node to dial its links back: it runs on its own.
    runDetached("upstream_connect", this.#host(node.host, name), (task, error) => this.#log.warn(task, { error: error instanceof Error ? error.message : String(error) }));
  }

  async #offline(node: OnlineNode): Promise<void> {
    await this.links.nodeGone(node.device);
    await this.gateway.publisher.devices([node.device]);
  }

  /** What the node on this device can do, as its bridge reported it on connecting. */
  #capabilities(device: string) {
    const host = this.registry.get(device)?.host;
    return this.aggregator.engine.hosts().find((info) => info.host.id === host)?.capabilities;
  }

  /** What the hub's own work on sessions needs. */
  get sessions(): SessionDeps {
    const { db, clock, newId } = this.#options;
    return { db, clock, newId, nodes: this.registry, abp: this.self, launches: this.launches };
  }

  #publish(task: string, effects: Effects): void {
    runDetached(task, this.gateway.applyEffects(effects), (event) => this.#log.error(event, {}));
  }

  #watchStore(db: SqlDatabase, peerEvents: PeerEvents) {
    return new WatchedStore(
      db,
      (summary) => this.#summaryChanged(summary),
      (session, events) => {
        peerEvents.timeline(session, events);
        if (events.some(relevant)) this.pushTimeline.written(session);
        if (events.some(concernsInbox)) this.inboxTimeline?.written(session);
        this.schedules?.written(session, events);
      },
      {
        launches: this.launches,
        clock: this.#options.clock,
        newId: this.#options.newId,
        wakeJobs: this.#options.wakeJobs,
        topicStarted: (intent) => this.#publish("topic_started", topicEffects(intent)),
      },
      (id) => this.aggregator.engine.hostOf(id),
    );
  }

  /**
   * A session's summary was written: its list entry is pushed, after the ones before it. A session whose process
   * ended is archived first (its row, then ABP's mark), so the push already shows it archived.
   */
  #summaryChanged(summary: SessionSummary): void {
    const ended = hasEnded(summary);
    if (ended) this.#agentSetups.ended(summary.id);
    if (this.#switchCoordinator.isSwitching(summary.id)) {
      this.#switchCoordinator.observe(summary.id, summary.state.presence);
      return;
    }
    this.#summaries = this.#summaries
      .then(async () => {
        if (this.#switchCoordinator.isSwitching(summary.id)) return;
        const archived = ended ? await archiveEnded(this.sessions, summary.id) : undefined;
        if (archived?.result.archived_at !== undefined) {
          runDetached("fs_watch_archive", this.fsWatches.onSessionArchived(summary.id), (event) => this.#log.error(event, { session: summary.id }));
        }
        await this.gateway.applyEffects(archived?.effects ?? { sessions: [summary.id] });
        this.schedules?.summaryChanged(summary.id);
      })
      .catch((error: unknown) => this.#log.error("session_push_failed", { session: summary.id, error: error instanceof Error ? error.message : String(error) }));
  }
}
