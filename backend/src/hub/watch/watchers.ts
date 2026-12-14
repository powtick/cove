// `_cove/watch` at run time (docs/architecture/api.md §4.1, §4.2): which connection watches what, numbering each
// change in the change log, and delivering it to every connection that watches that stream.
//
// A topic with a list (`initial`) starts from the list's cursor and replays what was missed. A topic that does not
// replay (`device_resources`) gets its current state pushed on subscribing; that push carries the stream's current
// cursor and does not advance it, so other connections see no gap.

import type { JsonObject } from "@agent-bridge/protocol";

import { opMethod, TOPICS, type Topic } from "../../ops/index.js";
import { notifyFrame } from "../gateway/frames.js";
import { type Change, ChangeLog, type Cursor, type Numbered, streamKey } from "./log.js";

/** One connection that may watch topics. */
export interface Watcher {
  readonly id: string;
  /** Queues one frame on the connection, after whatever it sent before. */
  push(frame: Uint8Array): void;
  /** Rewrites a change for this connection (the `devices` topic marks the caller's own device). */
  readonly personalize?: ((change: Numbered) => Numbered) | undefined;
}

export interface Subscription {
  readonly topic: Topic;
  readonly key?: string | undefined;
  readonly after?: Cursor | undefined;
  readonly live?: boolean | undefined;
}

export interface Acknowledged {
  readonly topic: Topic;
  readonly key?: string;
  readonly cursor: Cursor;
  readonly reset: boolean;
}

/** The current state of a topic that is pushed on subscribing; `undefined` when there is nothing to push. */
export type SnapshotSource = (topic: Topic, key: string | undefined) => Promise<Change | undefined>;

export interface WatchersOptions {
  readonly epoch: number;
  readonly limit?: number;
  readonly snapshot: SnapshotSource;
  /** A connection started or stopped watching resources `live` (the sample rate follows). */
  readonly onLive?: (connection: string, live: boolean) => void;
}

interface Watching {
  readonly watcher: Watcher;
  /** By stream (`topic` + key). */
  readonly subscriptions: Map<string, { readonly topic: Topic; readonly key: string | undefined; live: boolean }>;
}

export function changedFrame(change: Numbered): Uint8Array {
  const params: JsonObject = { topic: change.topic, cursor: { epoch: change.cursor.epoch, seq: change.cursor.seq } };
  if (change.key !== undefined) params.key = change.key;
  if (change.upserts !== undefined) params.upserts = [...change.upserts];
  if (change.removes !== undefined) params.removes = [...change.removes];
  if (change.value !== undefined) params.value = change.value;
  return notifyFrame(opMethod("changed"), params);
}

export class Watchers {
  readonly #log: ChangeLog;
  readonly #snapshot: SnapshotSource;
  readonly #onLive: ((connection: string, live: boolean) => void) | undefined;
  readonly #watching = new Map<string, Watching>();

  constructor(options: WatchersOptions) {
    this.#log = new ChangeLog({ epoch: options.epoch, ...(options.limit === undefined ? {} : { limit: options.limit }) });
    this.#snapshot = options.snapshot;
    this.#onLive = options.onLive;
  }

  get epoch(): number {
    return this.#log.epoch;
  }

  /** Where a stream stands: what a list answer carries as the point to subscribe from. */
  cursor(topic: Topic, key?: string): Cursor {
    return this.#log.cursor(topic, key);
  }

  attach(watcher: Watcher): void {
    this.#watching.set(watcher.id, { watcher, subscriptions: new Map() });
  }

  detach(id: string): void {
    const watching = this.#watching.get(id);
    if (watching === undefined) return;
    for (const sub of watching.subscriptions.values()) if (sub.live) this.#onLive?.(id, false);
    this.#watching.delete(id);
  }

  /** Subscribes; returns the acknowledgements and what to push right after the answer, in order. */
  async watch(id: string, subscriptions: readonly Subscription[]): Promise<{ readonly acks: Acknowledged[]; readonly following: Uint8Array[] }> {
    const watching = this.#watching.get(id);
    if (watching === undefined) throw new Error(`connection ${id} is not attached`);
    const acks: Acknowledged[] = [];
    const following: Numbered[] = [];
    for (const sub of subscriptions) {
      this.#subscribe(watching, sub);
      const spec = TOPICS[sub.topic];
      const ack = (cursor: Cursor, reset: boolean): Acknowledged => ({ topic: sub.topic, ...(sub.key === undefined ? {} : { key: sub.key }), cursor, reset });
      if (!("initial" in spec)) {
        const cursor = this.#log.cursor(sub.topic, sub.key);
        const snapshot = await this.#snapshot(sub.topic, sub.key);
        if (snapshot !== undefined) following.push({ ...snapshot, cursor });
        acks.push(ack(cursor, false));
        continue;
      }
      const resumed = this.#log.resume(sub.topic, sub.key, sub.after);
      following.push(...resumed.changes);
      acks.push(ack(resumed.cursor, resumed.reset));
    }
    const personalize = watching.watcher.personalize;
    return { acks, following: following.map((change) => changedFrame(personalize === undefined ? change : personalize(change))) };
  }

  unwatch(id: string, subscriptions: readonly { readonly topic: Topic; readonly key?: string | undefined }[]): void {
    const watching = this.#watching.get(id);
    if (watching === undefined) return;
    for (const sub of subscriptions) {
      const key = streamKey(sub.topic, sub.key);
      if (watching.subscriptions.get(key)?.live === true) this.#onLive?.(id, false);
      watching.subscriptions.delete(key);
    }
  }

  /** One change, delivered to every connection watching its stream. */
  publish(change: Change): void {
    const spec = TOPICS[change.topic];
    this.#deliver(this.#log.record(change, "initial" in spec));
  }

  /** Connections that watch a stream: who would receive a change of it. */
  watching(topic: Topic, key?: string): string[] {
    const stream = streamKey(topic, key);
    return [...this.#watching.keys()].filter((id) => this.#watching.get(id)?.subscriptions.has(stream) === true);
  }

  #subscribe(watching: Watching, sub: Subscription): void {
    const key = streamKey(sub.topic, sub.key);
    const before = watching.subscriptions.get(key);
    const live = sub.live === true;
    if ((before?.live ?? false) !== live) this.#onLive?.(watching.watcher.id, live);
    watching.subscriptions.set(key, { topic: sub.topic, key: sub.key, live });
  }

  #deliver(change: Numbered): void {
    for (const id of this.watching(change.topic, change.key)) {
      const watcher = this.#watching.get(id)?.watcher;
      if (watcher === undefined) continue;
      watcher.push(changedFrame(watcher.personalize === undefined ? change : watcher.personalize(change)));
    }
  }
}
