// What outlives a session's page (feed.ts): how the sessions closed last were left, and what a confirmed rewind or
// fork says about one that is not open yet, or not any more.

import type { SessionSnapshot } from "@agent-bridge/protocol";
import type { StoreApi } from "zustand/vanilla";
import { useAsyncState } from "./async-replies";
import type { HubData } from "./hub";
import type { DomainLink } from "./link";

const RECENT_SESSIONS = 8;

export interface FeedHost {
  readonly store: StoreApi<HubData>;
  /** A domain's link, ready or not. */
  link(hubId: string): DomainLink | undefined;
  onDropped(listener: (hubId: string) => void): () => void;
}

export interface Rewind {
  readonly epoch: number;
  readonly loaded: number;
  readonly removed: ReadonlySet<string>;
}

interface SavedSession {
  readonly snapshot: SessionSnapshot;
  readonly rewind?: Rewind;
}

/** Leave the engine's replay base intact while the hub prepares the new epoch. */
export function afterRewind(snapshot: SessionSnapshot, removed: ReadonlySet<string>): SessionSnapshot {
  return {
    ...snapshot,
    turns: snapshot.turns.filter((turn) => !removed.has(turn.id)),
    items: snapshot.items.filter((item) => !removed.has(item.turn)),
    interactions: snapshot.interactions.filter((interaction) => !removed.has(interaction.turn)),
    ...(snapshot.folds ? { folds: snapshot.folds.filter((fold) => !removed.has(fold.turn)) } : {}),
  };
}

/** What outlives a session's page: the sessions closed last, as they were, and the size of a fork about to open. */
export class FeedMemory {
  /** Only closed pages. The cursor always travels with its snapshot and all browsed turns. */
  readonly #recent = new Map<string, Map<string, SavedSession>>();
  #fork: { hubId: string; id: string; turns: number } | undefined;

  constructor(host: FeedHost) {
    host.onDropped((hubId) => {
      this.#recent.delete(hubId);
      if (this.#fork?.hubId === hubId) this.#fork = undefined;
      useAsyncState.getState().clearDomain(hubId);
    });
  }

  /** Gives a session back as its page left it. */
  take(hubId: string, id: string): SavedSession | undefined {
    const recent = this.#recent.get(hubId);
    const saved = recent?.get(id);
    recent?.delete(id);
    return saved;
  }

  keep(hubId: string, id: string, saved: SavedSession): void {
    const recent = this.#recent.get(hubId) ?? new Map<string, SavedSession>();
    recent.set(id, saved);
    const oldest = recent.keys().next().value;
    if (recent.size > RECENT_SESSIONS && oldest !== undefined) recent.delete(oldest);
    this.#recent.set(hubId, recent);
  }

  /** A rewind confirmed after its page closed. */
  rewound(hubId: string, id: string, epoch: number, turns: readonly string[]): void {
    const recent = this.#recent.get(hubId);
    const saved = recent?.get(id) && rewoundTo(recent.get(id)?.snapshot, epoch, turns);
    if (saved) recent?.set(id, saved);
  }

  /** The list row may arrive after the fork reply. Only the child takes this initial window. */
  expectFork(hubId: string, id: string, turns: number): void {
    this.#fork = { hubId, id, turns };
  }

  forkTurns(hubId: string, id: string): number {
    return this.#fork?.hubId === hubId && this.#fork.id === id ? this.#fork.turns : 0;
  }

  forkRead(hubId: string, id: string): void {
    if (this.#fork?.hubId === hubId && this.#fork.id === id) this.#fork = undefined;
  }
}

/** The snapshot without the turns a confirmed rewind took back; undefined when it is already of another epoch. */
export function rewoundTo(snapshot: SessionSnapshot | undefined, epoch: number, turns: readonly string[]): Required<SavedSession> | undefined {
  if (!snapshot || epoch !== snapshot.cursor.epoch) return undefined;
  const rewind = { epoch, loaded: snapshot.turns.length, removed: new Set(turns) };
  return { snapshot: afterRewind(snapshot, rewind.removed), rewind };
}
