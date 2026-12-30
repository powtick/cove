import { PushTimingSchema } from "../../../shared/presence";
// Every joined domain as the window keeps it: the main process's list and connection states, an ABP link,
// the subscriptions and the cache of each, gathered in one store the screens read (through view.ts). The
// cache is shown first and with no hub at all; once a link is ready the subscriptions take over from it.

import type { ClientOutput } from "@agent-bridge/client";
import type { JsonValue } from "@agent-bridge/protocol";
import { NOTIFICATIONS } from "@cove/backend/ops";
import type * as z from "zod";
import { createStore, type StoreApi } from "zustand/vanilla";
import type { DomainInfo, DomainView, HubBridge, LinkState } from "../../../shared/bridge";
import { runDetached } from "../../../shared/detached";
import { type CacheBackend, DomainCache } from "./cache";
import { call, changedOf, topicOf } from "./cove";
import { type CoveError, DomainLink, type Hello, type LinkClock, type LinkEvent } from "./link";
import { type Change, type DomainData, DomainSync, EMPTY, type Synced, type SyncPhase } from "./sync";

export interface DomainEntry {
  readonly info: DomainInfo;
  readonly state: LinkState;
  /** `initialize` and `_cove/hello` went through on the current link: requests can go. */
  readonly ready: boolean;
  /** Who this client is on that hub: from the last hello, or the cache until then. */
  readonly hello: Hello | undefined;
  readonly data: DomainData;
  /** The cache was read (or there was none to read). */
  readonly loaded: boolean;
  /** The hub turned this App away at hello (`client_outdated`, `unsupported_version`). */
  readonly refused: { readonly name: string; readonly data: Readonly<Record<string, unknown>> } | undefined;
  /** Topics that could not be read on this link, by error name: shown as cached. */
  readonly failed: Readonly<Partial<Record<Synced, string>>>;
  /** Where each topic stands on this link; `live` means its list is authoritative now (not cached, not being read). */
  readonly synced: Readonly<Partial<Record<Synced, SyncPhase>>>;
}

export interface HubData {
  /** The main process has given its list. */
  readonly started: boolean;
  readonly order: readonly string[];
  readonly domains: Readonly<Record<string, DomainEntry>>;
}

/** No domain yet: the main process has not given its list. */
const NO_DOMAINS: HubData = { started: false, order: [], domains: {} };

/** A store that stays empty: what hooks read in the browser preview, where the window has no hub data. */
export const NO_HUB: StoreApi<HubData> = createStore<HubData>()(() => NO_DOMAINS);

type FilesChanged = (hubId: string, watch: string) => void;
/** A plugin whose events are watched (`_cove/watch` of `plugin_events`) received something. */
type PluginEvents = (hubId: string, plugin: string) => void;
/** A link or a one-time code seen in a sign-in terminal this client started (`_cove/agent/login_hinted`). */
type LoginHinted = (hubId: string, hint: z.infer<(typeof NOTIFICATIONS)["agent/login_hinted"]["params"]>) => void;

export interface HubDataOptions {
  readonly bridge: HubBridge;
  readonly clock: LinkClock & { after(ms: number, fn: () => void): () => void };
  readonly version: string;
  /** The cache of one domain. */
  readonly cache: (hubId: string) => CacheBackend;
  /** A domain's cache was deleted (unpaired, or left): what else is kept of it goes too (drafts). */
  readonly dropped?: (hubId: string) => void;
}

interface DomainOptions extends HubDataOptions {
  readonly filesChanged: FilesChanged;
  readonly pluginEvents: PluginEvents;
  readonly loginHinted: LoginHinted;
}

/** Refusals after which this domain's cache goes too: the credential is dead (api.md §4.3, §5.1). */
const DROPS_CACHE = new Set(["credential_revoked", "invalid_credentials"]);

const entryOf = (view: DomainView): DomainEntry => {
  const { state, ...info } = view;
  return { info, state, ready: false, hello: undefined, data: EMPTY, loaded: false, refused: undefined, failed: {}, synced: {} };
};

/** One domain at run time: its link, subscriptions and cache, writing into its entry of the store. */
class Domain {
  readonly link: DomainLink;
  readonly #sync: DomainSync;
  #cache: DomainCache | undefined;
  /** The link the last `ready` came on. */
  #link = 0;
  /** Whether the cache was deleted (so it is not deleted twice). */
  #dropped = false;
  /** The addresses last passed on to the main process. */
  #addrs: string | undefined;
  /** The entry as last read, for a domain already gone from the store. */
  #last: DomainEntry | undefined;
  readonly #hubId: string;
  readonly #o: DomainOptions;
  readonly #store: StoreApi<HubData>;

  readonly #engine: (hubId: string, output: ClientOutput) => void;

  constructor(hubId: string, options: DomainOptions, store: StoreApi<HubData>, engine: (hubId: string, output: ClientOutput) => void, resourcesLive = false) {
    this.#engine = engine;
    this.#hubId = hubId;
    this.#o = options;
    this.#store = store;
    const bridge = options.bridge;
    this.link = new DomainLink({
      transport: {
        send: (link, bytes) => bridge.send(hubId, link, bytes),
        closing: (link, reason) => bridge.closing(hubId, link, reason),
        drop: (link) => bridge.drop(hubId, link),
      },
      clock: options.clock,
      version: options.version,
      emit: (event) => this.#event(event),
    });
    this.#sync = new DomainSync(
      {
        link: this.link,
        get: () => this.#entry().data,
        set: (data, changes) => this.#setData(data, changes),
        failed: (topic, error) => {
          this.#patch((e) => ({ failed: { ...e.failed, [topic]: error.name } }));
          // What is shown of that topic would go stale with nothing applied: start over on a new link.
          this.link.restart();
        },
        phase: (topic, phase) => this.#patch((e) => ({ synced: { ...e.synced, [topic]: phase } })),
      },
      resourcesLive,
    );
  }

  setResourcesLive(live: boolean): Promise<void> {
    return this.#sync.setResourcesLive(live);
  }

  /** Refresh the card on opening. A read has no cursor: leave the cached list to the watch, and never
   * replace a device or live sample that advanced while the reply was in flight. */
  async refreshDevice(id: string): Promise<void> {
    const engine = this.link.engine;
    const before = this.#entry().data;
    if (!engine || !before.devices[id]) return;
    try {
      const { device } = await call(this.link, "device/get", { device: id });
      const data = this.#entry().data;
      if (device.id !== id || engine !== this.link.engine || data.devices[id] !== before.devices[id]) return;
      const resources = device.resources && data.resources[id] === before.resources[id] ? { ...data.resources, [id]: device.resources } : data.resources;
      this.#patch(() => ({ data: { ...data, devices: { ...data.devices, [id]: device }, resources } }));
    } catch {
      // A missing or unreachable device keeps its last known row until the watch reconciles it.
    }
  }

  /** Reads the domain's cache, then connects. */
  async start(): Promise<void> {
    const { state } = this.#entry();
    // Unpaired for good (while the window was away): never shown.
    if (state.kind === "signed_out" && DROPS_CACHE.has(state.reason)) await this.#dropCache();
    else await this.#openCache();
    this.#patch(() => ({ loaded: true }));
    // A connection already up (the window reloaded): its handshake starts now, not at the next state.
    this.link.onState(this.#entry().state);
    this.#o.bridge.open(this.#hubId);
  }

  /** A state of the connection from the main process. */
  onState(state: LinkState): void {
    this.link.onState(state);
    // A 401 on reconnecting says the same as `closing` would have, had the App been connected (api.md §4.3).
    if (state.kind === "signed_out" && DROPS_CACHE.has(state.reason)) runDetached("domain.drop_cache", this.#dropCache());
  }

  /** The window is going: the link stops, and so does the cache's pending write. */
  stop(): void {
    this.link.dispose();
    this.#cache?.stop();
  }

  /** The domain was left: its link stops and its cache and drafts go (boundary.md “What clients cache”). */
  async forget(): Promise<void> {
    this.link.dispose();
    await this.#dropCache();
  }

  #entry(): DomainEntry {
    // A domain on its way out (left, or gone from the main process's list) reads as it was last.
    const entry = this.#store.getState().domains[this.#hubId] ?? this.#last;
    if (!entry) throw new Error("domain not in the store");
    this.#last = entry;
    return entry;
  }

  #patch(change: (entry: DomainEntry) => Partial<DomainEntry>): void {
    this.#store.setState((s) => {
      const entry = s.domains[this.#hubId];
      return entry ? { domains: { ...s.domains, [this.#hubId]: { ...entry, ...change(entry) } } } : s;
    });
  }

  #setData(data: DomainData, changes: readonly Change[]): void {
    this.#patch(() => ({ data }));
    this.#cache?.note(changes);
    // The hub moved (api.md §4.3): the main process keeps the new addresses for the next connection, once.
    if (!changes.some((change) => change.topic === "domain")) return;
    const key = (d: Pick<DomainInfo, "addrs" | "relay_addr">) => JSON.stringify([d.relay_addr, d.addrs]);
    if (data.domain?.addrs.length && key(data.domain) !== (this.#addrs ?? key(this.#entry().info))) {
      this.#addrs = key(data.domain);
      this.#o.bridge.setAddrs(this.#hubId, [...data.domain.addrs], data.domain.relay_addr);
    }
  }

  async #openCache(): Promise<void> {
    if (this.#cache) return;
    this.#dropped = false;
    const cache = new DomainCache(this.#o.cache(this.#hubId), this.#o.clock.after, () => ({ data: this.#entry().data, hello: this.#entry().hello }));
    this.#cache = cache;
    const cached = await cache.load().catch(() => null);
    // Still this cache (not dropped, nobody else signed in meanwhile): what it kept is shown.
    if (cached && this.#cache === cache) this.#patch((e) => ({ data: e.ready ? e.data : cached.data, hello: e.hello ?? cached.hello }));
  }

  #event(event: LinkEvent): void {
    switch (event.kind) {
      case "ready":
        return runDetached("domain.ready", this.#ready(event.link, event.hello));
      case "down":
        this.#patch(() => ({ ready: false }));
        return this.#sync.down();
      case "refused":
        return this.#refused(event.error, event.waits);
      case "closing":
        // Passed on to the main process, which signs out for the reasons that end the cache (onState).
        return;
      case "notification":
        return this.#notification(event.method, event.params);
      case "engine":
        return this.#engine(this.#hubId, event.output);
    }
  }

  async #ready(link: number, hello: Hello): Promise<void> {
    this.#link = link;
    if (!this.#cache) {
      await this.#openCache();
      if (this.#link !== link || !this.link.ready) return; // that link went while the cache was read
    }
    this.#patch(() => ({ ready: true, hello, refused: undefined, failed: {} }));
    // Only the window reads the hello: the main process keeps the domain's /notify while the hub has push on.
    this.#o.bridge.setPush(this.#hubId, hello.modules.includes("push"), PushTimingSchema.parse(hello.constants));
    this.#cache?.note([], true);
    await this.#sync.ready(hello.modules);
  }

  #refused(error: CoveError, waits: boolean): void {
    this.#patch(() => ({ refused: { name: error.name, data: error.data } }));
    // This App would only be turned away again: stay closed until it is updated. A hub that is behind is
    // tried again (the link already went, with backoff) until it is updated.
    if (!waits) this.#o.bridge.close(this.#hubId);
  }

  /** Deletes this domain's cache and drafts. Once: a second reason for it changes nothing. */
  async #dropCache(): Promise<void> {
    const cache = this.#cache;
    cache?.stop();
    this.#cache = undefined;
    this.#patch(() => ({ data: EMPTY, hello: undefined, synced: {} }));
    this.#o.dropped?.(this.#hubId);
    if (this.#dropped) return;
    this.#dropped = true;
    // Even a cache that could not be read is deleted.
    await (cache ?? this.#o.cache(this.#hubId)).drop();
  }

  #notification(method: string, params: JsonValue | undefined): void {
    if (method === "_cove/fs/changed") {
      const change = NOTIFICATIONS["fs/changed"].params.safeParse(params);
      if (change.success) this.#o.filesChanged(this.#hubId, change.data.watch);
      return;
    }
    if (method === "_cove/agent/login_hinted") {
      const hint = NOTIFICATIONS["agent/login_hinted"].params.safeParse(params);
      if (hint.success) this.#o.loginHinted(this.#hubId, hint.data);
      return;
    }
    if (method !== "_cove/changed") return;
    const change = changedOf(params);
    if (change?.topic === "plugin_events" && change.key !== undefined) return this.#o.pluginEvents(this.#hubId, change.key);
    if (change) return this.#sync.changed(change);
    // A topic this version keeps, in a shape it cannot read: read it again rather than skip it.
    const topic = topicOf(params);
    if (topic) this.#sync.malformed(topic);
  }
}

export interface HubDataRuntime {
  readonly store: StoreApi<HubData>;
  /** A domain's link, ready or not. */
  link(hubId: string): DomainLink | undefined;
  refreshDevice(hubId: string, id: string): Promise<void>;
  onFilesChanged(listener: FilesChanged): () => void;
  onPluginEvents(listener: PluginEvents): () => void;
  onLoginHint(listener: LoginHinted): () => void;
  /** Session outputs of every domain's engine (the session page's feed). */
  onEngine(listener: (hubId: string, output: ClientOutput) => void): () => void;
  /** Reads the main process's list again (after joining or leaving) and starts the domains new to it. */
  refresh(): Promise<void>;
  /** The domain was left: drop its cache. */
  forget(hubId: string): Promise<void>;
  /** Switches `device_resources` live sampling (5 s vs 60 s) across all joined domains. */
  setResourcesLive(live: boolean): Promise<void>;
  /** Calls `listener` when a domain's cache is dropped, so what the window keeps of it goes too (drafts); returns the unsubscribe. */
  onDropped(listener: (hubId: string) => void): () => void;
  stop(): void;
}

/** Starts the data of every joined domain: the cache first, then the connection. */
export function startHubData(options: HubDataOptions): HubDataRuntime {
  const store = createStore<HubData>()(() => NO_DOMAINS);
  const runtime = new Map<string, Domain>();
  let resourcesLive = false;
  const engineListeners = new Set<(hubId: string, output: ClientOutput) => void>();
  const engine = (hubId: string, output: ClientOutput) => {
    for (const listener of engineListeners) listener(hubId, output);
  };
  const { bridge } = options;
  const filesListeners = new Set<FilesChanged>();
  const eventListeners = new Set<PluginEvents>();
  const hintListeners = new Set<LoginHinted>();
  const droppedListeners = new Set<(hubId: string) => void>();
  const domainOptions: DomainOptions = {
    ...options,
    filesChanged: (hub, watch) => {
      for (const listener of filesListeners) listener(hub, watch);
    },
    pluginEvents: (hub, plugin) => {
      for (const listener of eventListeners) listener(hub, plugin);
    },
    loginHinted: (hub, hint) => {
      for (const listener of hintListeners) listener(hub, hint);
    },
    dropped: (hubId) => {
      options.dropped?.(hubId);
      for (const listener of droppedListeners) listener(hubId);
    },
  };

  const offState = bridge.onState((hubId, state) => {
    store.setState((s) => {
      const entry = s.domains[hubId];
      return entry ? { domains: { ...s.domains, [hubId]: { ...entry, state } } } : s;
    });
    runtime.get(hubId)?.onState(state);
    // The main process forgot the domain along with the dead credential: the list has to follow (first
    // launch again when none is left).
    if (state.kind === "signed_out" && DROPS_CACHE.has(state.reason)) runDetached("domain.refresh", refresh());
  });
  const offFrame = bridge.onFrame((hubId, link, bytes) => runtime.get(hubId)?.link.onFrame(link, bytes));

  const refresh = async () => {
    const views = await bridge.list();
    const fresh: Domain[] = [];
    // A domain gone from the main process's list was left: it stops and its cache goes while its entry is still there.
    const gone = [...runtime].filter(([hubId]) => !views.some((v) => v.hub_id === hubId));
    for (const [hubId] of gone) runtime.delete(hubId);
    const forgotten = Promise.all(gone.map(([, domain]) => domain.forget()));
    store.setState((s) => {
      const domains: Record<string, DomainEntry> = {};
      for (const view of views) {
        const old = s.domains[view.hub_id];
        const { state, ...info } = view;
        domains[view.hub_id] = old ? { ...old, info, state } : entryOf(view);
      }
      return { started: true, order: views.map((v) => v.hub_id), domains };
    });
    for (const view of views) {
      if (runtime.has(view.hub_id)) continue;
      const domain = new Domain(view.hub_id, domainOptions, store, engine, resourcesLive);
      runtime.set(view.hub_id, domain);
      fresh.push(domain);
    }
    await Promise.all([forgotten, ...fresh.map((d) => d.start())]);
  };

  return {
    store,
    link: (hubId) => runtime.get(hubId)?.link,
    refreshDevice: async (hubId, id) => runtime.get(hubId)?.refreshDevice(id),
    onFilesChanged: (listener) => {
      filesListeners.add(listener);
      return () => filesListeners.delete(listener);
    },
    onPluginEvents: (listener) => {
      eventListeners.add(listener);
      return () => eventListeners.delete(listener);
    },
    onLoginHint: (listener) => {
      hintListeners.add(listener);
      return () => hintListeners.delete(listener);
    },
    onEngine: (listener) => {
      engineListeners.add(listener);
      return () => engineListeners.delete(listener);
    },
    refresh,
    forget: async (hubId) => {
      const domain = runtime.get(hubId);
      runtime.delete(hubId);
      await domain?.forget();
      await refresh();
    },
    setResourcesLive: async (live) => {
      resourcesLive = live;
      await Promise.all([...runtime.values()].map((d) => d.setResourcesLive(live)));
    },
    onDropped: (listener) => {
      droppedListeners.add(listener);
      return () => droppedListeners.delete(listener);
    },
    stop: () => {
      offState();
      offFrame();
      for (const d of runtime.values()) d.stop();
    },
  };
}
