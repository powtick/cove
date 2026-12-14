// File-panel watches. A path on a node has one upstream watch and any number of client subscriptions.
// Track subscriptions before the node answers so disconnects and revocations also remove pending watches.
import { OPS, type OpParams, type OpResult } from "../../ops/index.js";
import { type Outcome, ok, refuse } from "../outcome.js";
import { type Handled, jsonObject, type NodeDeps } from "./context.js";
import { nodeOutcome } from "./worktrees.js";

interface Subscriber extends FsWatchCaller {
  readonly id: string;
  readonly session: string;
  readonly upstream: UpstreamWatch;
}

interface UpstreamWatch {
  readonly key: string;
  readonly device: string;
  readonly subscribers: Map<string, Subscriber>;
  opening?: Promise<Outcome<void>>;
  nodeWatchId?: string;
}

export type FsChangedSink = (conn: string, params: { readonly watch: string; readonly paths: readonly string[] }) => void;

export interface FsWatchHubDeps extends NodeDeps {
  readonly newId: () => string;
  readonly notify: FsChangedSink;
}

export interface FsWatchCaller {
  readonly conn: string;
}

function keyOn(device: string, idOrPath: string): string {
  return JSON.stringify([device, idOrPath]);
}

function normalizeWatchPath(path: string): string {
  let end = path.length;
  while (end > 1 && path[end - 1] === "/") end -= 1;
  return path.slice(0, end);
}

export class FsWatchHub {
  readonly #deps: FsWatchHubDeps;
  readonly #byKey = new Map<string, UpstreamWatch>();
  readonly #byNodeWatch = new Map<string, UpstreamWatch>();
  readonly #bySubscriber = new Map<string, Subscriber>();

  constructor(deps: FsWatchHubDeps) {
    this.#deps = deps;
  }

  get upstreamCount(): number {
    return this.#byKey.size;
  }

  get subscriberCount(): number {
    return this.#bySubscriber.size;
  }

  /** Subscribes to a path on the authorized session's device, sharing an existing watch if there is one. */
  async watch(device: string, caller: FsWatchCaller, params: OpParams<"fs/watch">): Promise<Outcome<Handled<OpResult<"fs/watch">>>> {
    const path = normalizeWatchPath(params.path);
    const key = keyOn(device, path);
    const upstream = this.#byKey.get(key) ?? this.#start(key, device, path, params.session);
    const sub: Subscriber = { id: this.#deps.newId(), ...caller, session: params.session, upstream };
    upstream.subscribers.set(sub.id, sub);
    this.#bySubscriber.set(sub.id, sub);
    const opened = await upstream.opening;
    if (opened?.ok === false) return opened;
    if (!this.#bySubscriber.has(sub.id)) return refuse("not_found");
    return ok({ result: { watch: sub.id } });
  }

  async unwatch(caller: FsWatchCaller, params: OpParams<"fs/unwatch">): Promise<Outcome<Handled<OpResult<"fs/unwatch">>>> {
    const sub = this.#bySubscriber.get(params.watch);
    if (sub === undefined) return refuse("not_found");
    if (sub.conn !== caller.conn) return refuse("forbidden");
    await this.#remove([sub]);
    return ok({ result: {} });
  }

  onNodeFsChanged(device: string, nodeWatchId: string, paths: readonly string[]): void {
    const upstream = this.#byNodeWatch.get(keyOn(device, nodeWatchId));
    if (upstream === undefined || paths.length === 0) return;
    for (const sub of upstream.subscribers.values()) this.#deps.notify(sub.conn, { watch: sub.id, paths });
  }

  onConnectionClosed(conn: string): Promise<void> {
    return this.#remove([...this.#bySubscriber.values()].filter((s) => s.conn === conn));
  }

  onSessionArchived(session: string): Promise<void> {
    return this.#remove([...this.#bySubscriber.values()].filter((s) => s.session === session));
  }

  onNodeDisconnected(device: string): void {
    for (const upstream of this.#byKey.values()) if (upstream.device === device) this.#forget(upstream);
  }

  #start(key: string, device: string, path: string, session: string): UpstreamWatch {
    const upstream: UpstreamWatch = { key, device, subscribers: new Map() };
    this.#byKey.set(key, upstream);
    upstream.opening = this.#open(upstream, path, session);
    return upstream;
  }

  async #open(upstream: UpstreamWatch, path: string, session: string): Promise<Outcome<void>> {
    const { device, key } = upstream;
    try {
      const checked = nodeOutcome(OPS["fs/watch"].result, await this.#deps.nodes.call(device, "fs/watch", { session, path }));
      if (this.#byKey.get(key) !== upstream) return refuse("host_unreachable");
      if (!checked.ok) {
        this.#forget(upstream);
        return checked;
      }
      upstream.nodeWatchId = checked.value.watch;
      this.#byNodeWatch.set(keyOn(device, upstream.nodeWatchId), upstream);
      await this.#endUnused(upstream);
      return ok(undefined);
    } catch (error) {
      if (this.#byKey.get(key) === upstream) this.#forget(upstream);
      throw error;
    }
  }

  #forget(upstream: UpstreamWatch): void {
    this.#byKey.delete(upstream.key);
    const { nodeWatchId, device } = upstream;
    if (nodeWatchId !== undefined) this.#byNodeWatch.delete(keyOn(device, nodeWatchId));
    for (const id of upstream.subscribers.keys()) this.#bySubscriber.delete(id);
    upstream.subscribers.clear();
  }

  async #remove(list: readonly Subscriber[]): Promise<void> {
    const affected = new Set<UpstreamWatch>();
    for (const sub of list) {
      this.#bySubscriber.delete(sub.id);
      sub.upstream.subscribers.delete(sub.id);
      affected.add(sub.upstream);
    }
    await Promise.all([...affected].map((upstream) => this.#endUnused(upstream)));
  }

  async #endUnused(upstream: UpstreamWatch): Promise<void> {
    const { nodeWatchId, key, device, subscribers } = upstream;
    // If the node has not answered yet, the opening call will do the cleanup.
    if (nodeWatchId === undefined || subscribers.size > 0 || this.#byKey.get(key) !== upstream) return;
    this.#forget(upstream);
    await this.#deps.nodes.call(device, "fs/unwatch", jsonObject({ watch: nodeWatchId }));
  }
}
