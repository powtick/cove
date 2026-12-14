// The change log behind `_cove/watch`: it numbers the changes and replays what a reconnecting client missed
// (api.md §4.1, §4.2). Pure: the boot number and the changes come from outside.
//
// Numbers run per topic and key. There is one user, so there is one run of each stream. After a restart the
// numbers start again, so a cursor from before it cannot be replayed: the client reads the list again (`reset`).

import type { JsonObject } from "@agent-bridge/protocol";

import type { Topic } from "../../ops/index.js";
import { WATCH_REPLAY_MAX } from "../../shared/constants.js";

/** Where a subscription stands: the hub's boot number and the stream's own count. */
export interface Cursor {
  readonly epoch: number;
  readonly seq: number;
}

/** One change of a topic, as `_cove/changed` carries it. */
export interface Change {
  readonly topic: Topic;
  readonly key?: string;
  readonly upserts?: readonly JsonObject[];
  readonly removes?: readonly string[];
  readonly value?: JsonObject;
}

export interface Numbered extends Change {
  readonly cursor: Cursor;
}

export interface Resumed {
  /** Where the stream stands now: the point the client goes on from. */
  readonly cursor: Cursor;
  /** The client's cursor is from another boot, or too old to replay: it reads the list again. */
  readonly reset: boolean;
  /** What it missed, oldest first; empty when it resets or is up to date. */
  readonly changes: readonly Numbered[];
}

export interface ChangeLogOptions {
  /** The hub's boot number: this run's `epoch`. */
  readonly epoch: number;
  readonly limit?: number;
}

/** One stream's key: a topic and its key (none for the whole topic), as the log and the watchers name it. */
export function streamKey(topic: Topic, key: string | undefined): string {
  return `${topic}\u0000${key ?? ""}`;
}

export class ChangeLog {
  readonly #epoch: number;
  readonly #limit: number;
  /** Last number given out, per stream. Never reset while the hub runs. */
  readonly #seqs = new Map<string, number>();
  /** The latest changes, for replay. */
  readonly #recent: Numbered[] = [];

  constructor(options: ChangeLogOptions) {
    this.#epoch = options.epoch;
    this.#limit = options.limit ?? WATCH_REPLAY_MAX;
  }

  get epoch(): number {
    return this.#epoch;
  }

  /** Where a stream stands now: what a list answer carries as the point to subscribe from. */
  cursor(topic: Topic, key?: string): Cursor {
    return { epoch: this.#epoch, seq: this.#seqs.get(streamKey(topic, key)) ?? 0 };
  }

  /**
   * Numbers a change and keeps it for replay. A topic that does not replay (`keep: false`, the resource samples) is
   * numbered too, so every connection sees a continuous run, but takes no room in the replay.
   */
  record(change: Change, keep = true): Numbered {
    const stream = streamKey(change.topic, change.key);
    const seq = (this.#seqs.get(stream) ?? 0) + 1;
    this.#seqs.set(stream, seq);
    const numbered: Numbered = { ...change, cursor: { epoch: this.#epoch, seq } };
    if (!keep) return numbered;
    this.#recent.push(numbered);
    if (this.#recent.length > this.#limit) this.#recent.splice(0, this.#recent.length - this.#limit);
    return numbered;
  }

  /** What a client that last applied `after` has missed, or a reset when it cannot be replayed. */
  resume(topic: Topic, key: string | undefined, after: Cursor | undefined): Resumed {
    const cursor = this.cursor(topic, key);
    if (after === undefined) return { cursor, reset: false, changes: [] };
    if (after.epoch !== this.#epoch || after.seq > cursor.seq) return { cursor, reset: true, changes: [] };
    const missed = this.#recent.filter((change) => change.topic === topic && change.key === key && change.cursor.seq > after.seq);
    // Everything it missed has to still be kept; a gap means it reads the list again.
    if (missed.length !== cursor.seq - after.seq) return { cursor, reset: true, changes: [] };
    return { cursor, reset: false, changes: missed };
  }
}
