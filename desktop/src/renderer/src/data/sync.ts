// Keeping one domain's lists current (docs/architecture/api.md §4.1, §4.2): read a list whole, subscribe from
// the cursor its first page gave, then apply `_cove/changed` strictly in order. On every new link it subscribes
// again from the last cursor it applied, so the hub replays what was missed: nothing twice, nothing lost. When
// the hub cannot replay (`reset`: it restarted, or the gap is too old) the list is read again.

import type { Cursor } from "@agent-bridge/protocol";
import {
  type CoveSession,
  type CoveTask,
  type CoveWorkspace,
  type Device,
  type Domain,
  hasTopic,
  type InboxEntry,
  type Plugin,
  type Provider,
  type Resources,
  type SessionTopic,
} from "@cove/backend/ops";
import { runDetached } from "../../../shared/detached";
import { type ChangedParams, call, PAGE_LIMIT, type Requester, type Watched, watch } from "./cove";
import { CoveError } from "./link";

/** Provider configurations, plugins and their cursors stay in memory. Resource samples are never replayed. */
export const CACHED = ["sessions", "devices", "worktrees", "tasks", "session_topics", "inbox", "domain"] as const;
export type CachedTopic = (typeof CACHED)[number];
export const SYNCED = [...CACHED, "services", "plugins"] as const;
export type Synced = (typeof SYNCED)[number];

export interface DomainData {
  /** Active sessions by id (archived ones are paged on demand, not kept here). */
  readonly sessions: Readonly<Record<string, CoveSession>>;
  readonly devices: Readonly<Record<string, Device>>;
  readonly workspaces: Readonly<Record<string, CoveWorkspace>>;
  readonly providers: Readonly<Record<string, Provider>>;
  readonly tasks: Readonly<Record<string, CoveTask>>;
  readonly plugins: Readonly<Record<string, Plugin>>;
  /** Topics of sessions; which sessions are in one, the sessions say. */
  readonly topics: Readonly<Record<string, SessionTopic>>;
  /** What waits for the person, put off or not. */
  readonly inbox: Readonly<Record<string, InboxEntry>>;
  readonly domain: Domain | undefined;
  /** The latest sample per device; only while connected. */
  readonly resources: Readonly<Record<string, Resources>>;
  /** The last change applied per topic: where to subscribe from next time. */
  readonly cursors: Readonly<Partial<Record<Synced, Cursor>>>;
}

export const EMPTY: DomainData = { sessions: {}, devices: {}, workspaces: {}, providers: {}, tasks: {}, plugins: {}, topics: {}, inbox: {}, domain: undefined, resources: {}, cursors: {} };

/** What changed in one step, for the cache to write: everything of a topic, or these keys. */
export type Change = { readonly topic: Synced; readonly replace: true } | { readonly topic: Synced; readonly upserts: readonly string[]; readonly removes: readonly string[] };

const sessionKey = (s: CoveSession) => s.summary.id;
const providerKey = (p: Provider) => p.id;
const taskKey = (t: CoveTask) => t.id;
const pluginKey = (p: Plugin) => p.id;
const topicKey = (t: SessionTopic) => t.id;
const entryKey = (e: InboxEntry) => e.id;
const deviceKey = (d: Device) => d.id;
const workspaceKey = (w: CoveWorkspace) => w.id;

/** What to do with a change at `next` when the last one applied was at `at`. */
export function admit(at: Cursor | undefined, next: Cursor): "apply" | "duplicate" | "gap" {
  if (!at || next.epoch !== at.epoch) return "gap";
  if (next.seq <= at.seq) return "duplicate";
  return next.seq === at.seq + 1 ? "apply" : "gap";
}

function keyed<T>(items: readonly T[], key: (item: T) => string): Record<string, T> {
  return Object.fromEntries(items.map((item) => [key(item), item]));
}

/** `items` with `upserts` put in and `removes` taken out, and the keys either touched. */
function merged<T>(items: Readonly<Record<string, T>>, key: (item: T) => string, upserts: readonly T[] = [], removes: readonly string[] = []): [Record<string, T>, Change & { upserts: string[] }] {
  const next = { ...items };
  const ids = upserts.map((item) => {
    const id = key(item);
    next[id] = item;
    return id;
  });
  for (const id of removes) delete next[id];
  return [next, { topic: "sessions", upserts: ids, removes }];
}

/** `data` without what it kept of `topic`, cursor and all: what a `reset` starts from (api.md §4.1). */
export function withoutTopic(data: DomainData, topic: Synced): DomainData {
  const { [topic]: _dropped, ...cursors } = data.cursors;
  switch (topic) {
    case "services":
      return { ...data, providers: {}, cursors };
    case "tasks":
      return { ...data, tasks: {}, cursors };
    case "plugins":
      return { ...data, plugins: {}, cursors };
    case "session_topics":
      return { ...data, topics: {}, cursors };
    case "inbox":
      return { ...data, inbox: {}, cursors };
    case "domain":
      return { ...data, domain: undefined, cursors };
    case "sessions":
      return { ...data, sessions: {}, cursors };
    case "devices":
      return { ...data, devices: {}, resources: {}, cursors };
    case "worktrees":
      return { ...data, workspaces: {}, cursors };
  }
}

/** `data` with `change` applied (its cursor taken as the topic's), and what the cache has to write. */
export function applyChange(data: DomainData, change: ChangedParams & { topic: Synced }): [DomainData, Change] {
  const cursors = { ...data.cursors, [change.topic]: change.cursor };
  switch (change.topic) {
    case "services": {
      // A model edit upserts its provider even when the provider version stays the same.
      const [providers, written] = merged(data.providers, providerKey, change.upserts, change.removes);
      return [
        { ...data, providers, cursors },
        { ...written, topic: "services" },
      ];
    }
    case "tasks": {
      const [tasks, written] = merged(data.tasks, taskKey, change.upserts, change.removes);
      return [
        { ...data, tasks, cursors },
        { ...written, topic: "tasks" },
      ];
    }
    case "plugins": {
      const [plugins, written] = merged(data.plugins, pluginKey, change.upserts, change.removes);
      return [
        { ...data, plugins, cursors },
        { ...written, topic: "plugins" },
      ];
    }
    case "session_topics": {
      const [topics, written] = merged(data.topics, topicKey, change.upserts, change.removes);
      return [
        { ...data, topics, cursors },
        { ...written, topic: "session_topics" },
      ];
    }
    case "inbox": {
      const [inbox, written] = merged(data.inbox, entryKey, change.upserts, change.removes);
      return [
        { ...data, inbox, cursors },
        { ...written, topic: "inbox" },
      ];
    }
    case "domain":
      return [
        { ...data, domain: change.value, cursors },
        { topic: "domain", replace: true },
      ];
    case "sessions": {
      const [sessions, written] = merged(data.sessions, sessionKey, change.upserts, change.removes);
      return [
        { ...data, sessions, cursors },
        { ...written, topic: "sessions" },
      ];
    }
    case "devices": {
      const [devices, written] = merged(data.devices, deviceKey, change.upserts, change.removes);
      // A device that went, a node that went offline, or one that is only a client now has no live sample
      // (api.md §1.6): the next one comes with it.
      const sampled = (d: Device) => (d.node ? d.node.online : d.is_hub);
      const gone = [...(change.removes ?? []), ...(change.upserts ?? []).filter((d) => !sampled(d)).map(deviceKey)];
      const resources = gone.some((id) => id in data.resources) ? Object.fromEntries(Object.entries(data.resources).filter(([id]) => !gone.includes(id))) : data.resources;
      return [
        { ...data, devices, resources, cursors },
        { ...written, topic: "devices" },
      ];
    }
    case "worktrees": {
      const [workspaces, written] = merged(data.workspaces, workspaceKey, change.upserts, change.removes);
      return [
        { ...data, workspaces, cursors },
        { ...written, topic: "worktrees" },
      ];
    }
  }
}

/** The domain's data as the store and the cache keep it. */
export interface SyncHost {
  readonly link: Requester;
  get(): DomainData;
  set(data: DomainData, changes: readonly Change[]): void;
  /**
   * A topic could not be kept (a refused or malformed answer, a hub that keeps resetting): nothing more of it
   * applies on this link. The host lets the link go, so the next one starts over (after the backoff).
   */
  failed(topic: Synced, error: CoveError): void;
  /** A topic's phase changed: `live` means its list is authoritative on this link. */
  phase(topic: Synced, phase: SyncPhase): void;
  /** Items per page when a list is read whole (tests use small pages). */
  readonly pageLimit?: number;
}

/** Where a topic stands on the current link (`idle`: no link; `listing`: its list is being read). */
export type SyncPhase = "idle" | "listing" | "catching_up" | "live";

/** How many times a topic is read again in a row when the hub keeps saying `reset` or sending what cannot be read. */
const MAX_RELISTS = 3;

/** How many times in a row a gap at the same cursor is caught up before the topic is read again instead. */
const MAX_CATCH_UPS = 2;

export class DomainSync {
  readonly #host: SyncHost;
  /** Bumped by every link; work begun on an older one stops. */
  #gen = 0;
  readonly #phase: Record<Synced, SyncPhase> = {
    sessions: "idle",
    devices: "idle",
    worktrees: "idle",
    services: "idle",
    tasks: "idle",
    plugins: "idle",
    session_topics: "idle",
    inbox: "idle",
    domain: "idle",
  };
  /** Catch-ups in a row from the same cursor, by topic: a change the hub keeps sending that never applies. */
  readonly #stuck: Partial<Record<Synced, { seq: number; times: number }>> = {};
  /** Reads in a row a topic needed because of changes that could not be read. */
  readonly #unreadable: Partial<Record<Synced, number>> = {};
  /** Bumped by every read or catch-up of a topic: the answer of one a later one took over is dropped. */
  readonly #runs: Record<Synced, number> = { sessions: 0, devices: 0, worktrees: 0, services: 0, tasks: 0, plugins: 0, session_topics: 0, inbox: 0, domain: 0 };
  /** Whether `device_resources` is watched in 5 s live mode (device screen open) or 60 s background mode. */
  #resourcesLive = false;
  #ready = false;

  constructor(host: SyncHost, resourcesLive = false) {
    this.#host = host;
    this.#resourcesLive = resourcesLive;
  }

  /** Switches `device_resources` between 5 s live sampling (`live: true`) and 60 s background sampling (`live: false`). */
  async setResourcesLive(live: boolean): Promise<void> {
    if (this.#resourcesLive === live) return;
    this.#resourcesLive = live;
    if (!this.#ready) return;
    try {
      await watch(this.#host.link, [{ topic: "device_resources", live }]);
    } catch {
      // Link may drop mid-switch; the next `ready()` applies `#resourcesLive`.
    }
  }

  phase(topic: Synced): SyncPhase {
    return this.#phase[topic];
  }

  #setPhase(topic: Synced, phase: SyncPhase): void {
    if (this.#phase[topic] === phase) return;
    this.#phase[topic] = phase;
    this.#host.phase(topic, phase);
  }

  /**
   * Refresh the domain (including its addresses) on every link. Resume the other lists from kept cursors. The hub
   * refuses a whole subscription for one topic it does not have, so only topics of the modules it has on are asked for.
   */
  async ready(modules: readonly string[]): Promise<void> {
    const gen = ++this.#gen;
    this.#ready = true;
    const topics = SYNCED.filter((t) => hasTopic(modules, t));
    this.#drop(SYNCED.filter((t) => !topics.includes(t)));
    const { cursors } = this.#host.get();
    const resume = topics.filter((t) => t !== "domain" && cursors[t] !== undefined);
    for (const t of topics) this.#setPhase(t, resume.includes(t) ? "catching_up" : "listing");
    const runs = Object.fromEntries(resume.map((t) => [t, ++this.#runs[t]])) as Partial<Record<Synced, number>>;
    const fresh = topics.filter((t) => !resume.includes(t)).map((t) => this.#relist(t, gen));
    const resourcesSub = this.#resourcesLive ? { topic: "device_resources" as const, live: true } : { topic: "device_resources" as const };
    try {
      const watched = await watch(this.#host.link, [...resume.map((topic) => ({ topic, after: cursors[topic] })), resourcesSub]);
      await Promise.all(watched.map((w) => (isSyncedTopic(w.topic) ? this.#settled(w, gen, runs[w.topic] ?? -1) : undefined)));
    } catch (error) {
      for (const t of resume) this.#fail(t, gen, error, runs[t]);
    }
    await Promise.all(fresh);
  }

  /** What an earlier link read of a module that is off by now. */
  #drop(topics: readonly Synced[]): void {
    const data = this.#host.get();
    const kept = topics.filter((t) => data.cursors[t] !== undefined);
    if (kept.length > 0)
      this.#host.set(
        kept.reduce(withoutTopic, data),
        kept.map((topic) => ({ topic, replace: true as const })),
      );
  }

  /** The link went: nothing is live until the next one is ready. */
  down(): void {
    this.#gen++;
    this.#ready = false;
    for (const t of SYNCED) {
      this.#setPhase(t, "idle");
      delete this.#stuck[t];
      delete this.#unreadable[t];
    }
    const data = this.#host.get();
    if (Object.keys(data.resources).length > 0) this.#host.set({ ...data, resources: {} }, []);
  }

  /** A `_cove/changed` from the hub. */
  changed(change: ChangedParams): void {
    if (change.topic === "device_resources") {
      const data = this.#host.get();
      return this.#host.set({ ...data, resources: { ...data.resources, ...change.value } }, []);
    }
    if (!isSynced(change)) return;
    const topic = change.topic;
    const phase = this.#phase[topic];
    if (phase === "idle" || phase === "listing") return; // the watch after the list replays it
    const data = this.#host.get();
    const verdict = admit(data.cursors[topic], change.cursor);
    if (verdict === "apply") {
      const [next, written] = applyChange(data, change);
      delete this.#stuck[topic];
      delete this.#unreadable[topic];
      return this.#host.set(next, [written]);
    }
    if (verdict === "gap" && phase === "live") runDetached("sync.catch_up", this.#catchUp(topic, this.#gen));
  }

  /**
   * A `_cove/changed` of a topic this version keeps that does not read as the contract has it: whatever it
   * changed is read again whole (a few times at most; then the topic fails).
   */
  malformed(topic: string): void {
    if (!isSyncedTopic(topic)) return;
    const phase = this.#phase[topic];
    if (phase === "idle" || phase === "listing") return;
    const times = (this.#unreadable[topic] ?? 0) + 1;
    this.#unreadable[topic] = times;
    runDetached("sync.relist", this.#relist(topic, this.#gen, times));
  }

  /** A change came out of order: subscribe again from the last one applied, so the hub fills the gap. */
  async #catchUp(topic: Synced, gen: number): Promise<void> {
    // The same gap again and again: what fills it never applies. Read the topic whole instead.
    const seq = this.#host.get().cursors[topic]?.seq ?? -1;
    const stuck = this.#stuck[topic];
    const times = stuck?.seq === seq ? stuck.times + 1 : 1;
    this.#stuck[topic] = { seq, times };
    if (times > MAX_CATCH_UPS) {
      delete this.#stuck[topic];
      const relists = (this.#unreadable[topic] ?? 0) + 1;
      this.#unreadable[topic] = relists;
      return this.#relist(topic, gen, relists);
    }
    this.#setPhase(topic, "catching_up");
    const run = ++this.#runs[topic];
    try {
      const [watched] = await watch(this.#host.link, [{ topic, after: this.#host.get().cursors[topic] }]);
      if (watched) await this.#settled(watched, gen, run);
    } catch (error) {
      this.#fail(topic, gen, error, run);
    }
  }

  /** Whether work begun on link `gen` as run `run` of `topic` still stands (no later link or run took over). */
  #current(topic: Synced, gen: number, run: number): boolean {
    return gen === this.#gen && run === this.#runs[topic];
  }

  async #settled(watched: Watched, gen: number, run: number, relists = 0): Promise<void> {
    if (!isSyncedTopic(watched.topic) || !this.#current(watched.topic, gen, run)) return;
    if (watched.reset) {
      // The hub cannot replay (it restarted, or the cursor is too old or ahead): what was kept goes first.
      this.#host.set(withoutTopic(this.#host.get(), watched.topic), [{ topic: watched.topic, replace: true }]);
      return this.#relist(watched.topic, gen, relists + 1);
    }
    this.#setPhase(watched.topic, "live");
  }

  /** Reads `topic` whole, replaces what was kept, and subscribes from the cursor of that read. */
  async #relist(topic: Synced, gen: number, relists = 0): Promise<void> {
    const run = ++this.#runs[topic];
    if (relists > MAX_RELISTS) return this.#fail(topic, gen, new CoveError("reset_loop"), run);
    this.#setPhase(topic, "listing");
    try {
      const read = await this.#read(topic);
      if (!this.#current(topic, gen, run)) return;
      const data = this.#host.get();
      const cursors = { ...data.cursors, [topic]: read.cursor };
      this.#host.set({ ...data, ...read.data, cursors }, [{ topic, replace: true }]);
      this.#setPhase(topic, "catching_up");
      const [watched] = await watch(this.#host.link, [{ topic, after: read.cursor }]);
      if (watched) await this.#settled(watched, gen, run, relists);
    } catch (error) {
      this.#fail(topic, gen, error, run);
    }
  }

  async #read(topic: Synced): Promise<{ data: Partial<DomainData>; cursor: Cursor }> {
    const link = this.#host.link;
    switch (topic) {
      case "services": {
        const { items, cursor } = await this.#pages((page) => call(link, "provider/list", page));
        return { data: { providers: keyed(items, providerKey) }, cursor };
      }
      case "tasks": {
        const { items, cursor } = await this.#pages((page) => call(link, "task/list", page));
        return { data: { tasks: keyed(items, taskKey) }, cursor };
      }
      case "plugins": {
        const { items, cursor } = await this.#pages((page) => call(link, "plugin/list", page));
        return { data: { plugins: keyed(items, pluginKey) }, cursor };
      }
      case "session_topics": {
        const { items, cursor } = await this.#pages((page) => call(link, "topic/list", page));
        return { data: { topics: keyed(items, topicKey) }, cursor };
      }
      case "inbox": {
        const { items, cursor } = await this.#pages((page) => call(link, "inbox/list", page));
        return { data: { inbox: keyed(items, entryKey) }, cursor };
      }
      case "domain": {
        const { domain, cursor } = await call(link, "domain/get", {});
        return { data: { domain }, cursor };
      }
      case "sessions": {
        const { items, cursor } = await this.#pages((page) => call(link, "session/list", page));
        return { data: { sessions: keyed(items, sessionKey) }, cursor };
      }
      case "devices": {
        const { items, cursor } = await this.#pages((page) => call(link, "device/list", page));
        return { data: { devices: keyed(items, deviceKey) }, cursor };
      }
      case "worktrees": {
        const { items, cursor } = await this.#pages((page) => call(link, "worktree/list", page));
        return { data: { workspaces: keyed(items, workspaceKey) }, cursor };
      }
    }
  }

  /** A list read page by page; the subscription starts from the first page's cursor (api.md §4.2). */
  async #pages<T>(read: (page: { limit: number; after?: string }) => Promise<{ items: T[]; next?: string | undefined; cursor?: Cursor | undefined }>): Promise<{ items: T[]; cursor: Cursor }> {
    const limit = this.#host.pageLimit ?? PAGE_LIMIT;
    let after: string | undefined;
    let cursor: Cursor | undefined;
    const items: T[] = [];
    do {
      const page = await read(after === undefined ? { limit } : { limit, after });
      cursor ??= page.cursor;
      items.push(...page.items);
      after = page.next;
    } while (after !== undefined);
    if (!cursor) throw new CoveError("bad_response", { issue: "the first page of a list has no cursor" });
    return { items, cursor };
  }

  #fail(topic: Synced, gen: number, error: unknown, run: number | undefined): void {
    if (gen !== this.#gen || (run !== undefined && run !== this.#runs[topic])) return;
    this.#setPhase(topic, "idle");
    delete this.#stuck[topic];
    delete this.#unreadable[topic];
    const lost = error instanceof CoveError && (error.name === "connection_lost" || error.name === "not_connected");
    if (!lost) this.#host.failed(topic, error instanceof CoveError ? error : new CoveError("internal"));
  }
}

function isSyncedTopic(topic: string): topic is Synced {
  return SYNCED.some((t) => t === topic);
}

function isSynced(change: ChangedParams): change is ChangedParams & { topic: Synced } {
  return isSyncedTopic(change.topic);
}
