/**
 * How a subscription catches up with a session's timeline, on a bridge and
 * on an aggregator's mirror alike: a snapshot (at once, or after reading the
 * latest turns from the store) or a replay of what the client missed (from
 * memory, or after reading the events from the store). While a read is under
 * way, live events wait; once it is done, what the subscriber missed follows
 * in order, then live events again (and, after a replay, `session/synced`).
 * The engine does the reads and builds the answers ({@link CatchUpIo}).
 */
import { type Cursor, type EventEnvelope, type KnownEvent, knownEvent, type ResetReason } from "@agent-bridge/protocol";

import { replayEvents } from "./pages.js";
import type { TurnPage } from "./types.js";

/** What a snapshot needs to be read and answered; the engine's own record of it extends this. */
export interface SnapshotPlan {
  /** The cursor the snapshot stands at: live events after it follow it. */
  readonly cursor: Cursor;
  /** Turns in its window. */
  readonly tail: number;
  readonly reset?: ResetReason | undefined;
}

/** What a catch-up reads of the session's timeline, as it is now. */
export interface CatchUpTimeline {
  readonly epoch: number;
  readonly seq: number;
  readonly recent: readonly EventEnvelope[];
  readonly turns: { readonly size: number };
  /** The parsed event of a recent envelope; `undefined` for one this version does not know. */
  known(envelope: EventEnvelope): KnownEvent | undefined;
}

/** What a catch-up does through its engine, for one subscriber. */
export interface CatchUpIo<P extends SnapshotPlan> {
  readonly tl: CatchUpTimeline;
  /** Whether a snapshot whose window holds no turn has older ones (`has_more_before`). */
  readonly olderTurns: boolean;
  /** The subscription filters events: those read back from the store are parsed for it. */
  readonly filtered: boolean;
  /** Whether an event of this epoch after `seq` was lost since (it is not in the store): a replay from it or a snapshot at it is not whole. */
  lost?(seq: number): boolean;
  /** A snapshot planned now: like `like` (an earlier one taken again), or with the default window. */
  plan(reset: ResetReason | undefined, like?: P): P;
  /** Starts reading the latest `plan.tail` turns; returns the request. */
  readTurns(plan: P): string;
  /** Starts reading the stored events `from`..`to` of the current epoch; returns the request. */
  readEvents(from: number, to: number): string;
  /** Answers with a snapshot made of `page` (`emptyBefore`: the page is empty and older turns start below this seq). */
  snapshot(page: TurnPage, plan: P, emptyBefore?: number): void;
  /** Answers with a replay from `after`: the events after it follow. */
  replay(after: Cursor): void;
  /** Sends one event; `known` is its parsed form, when there is one. */
  event(envelope: EventEnvelope, known: KnownEvent | undefined): void;
  /** Sends `session/synced`: the replay is done. */
  synced(): void;
}

/** A store read a catch-up waits for. */
type Read<P> = { readonly kind: "snapshot"; readonly request: string; readonly plan: P } | { readonly kind: "replay"; readonly request: string; readonly after: Cursor; readonly to: number };

/** One subscription's catch-up. */
export class CatchUp<P extends SnapshotPlan> {
  #read: Read<P> | undefined;

  /** A store read is under way: live events wait. */
  get waiting(): boolean {
    return this.#read !== undefined;
  }

  /** Whether `request` is the read it waits for. */
  awaits(request: string): boolean {
    return this.#read?.request === request;
  }

  /** Stops waiting: what a read under way brings is ignored. */
  end(): void {
    this.#read = undefined;
  }

  /** A read failed: stops waiting for it. False when it was not the read it waited for. */
  failed(request: string): boolean {
    if (!this.awaits(request)) return false;
    this.#read = undefined;
    return true;
  }

  /** Answers with a snapshot: at once when its window holds no turn, else once the turns are read. */
  snapshot(io: CatchUpIo<P>, plan: P): void {
    const tl = io.tl;
    if (plan.tail === 0 || tl.turns.size === 0) {
      // No turns in the window: older ones (all of them) start below the latest event.
      this.#read = undefined;
      return this.#snapshotWith(io, plan, { turns: [], items: [], interactions: [], has_more_before: io.olderTurns }, tl.seq + 1);
    }
    this.#read = { kind: "snapshot", request: io.readTurns(plan), plan };
  }

  /** Answers with a replay from `after` (the caller checked it can be replayed): at once from memory, else once the missed events are read. */
  replay(io: CatchUpIo<P>, after: Cursor): void {
    const tl = io.tl;
    const oldest = tl.recent[0]?.seq ?? tl.seq + 1;
    if (after.seq >= oldest - 1) {
      this.#read = undefined;
      io.replay(after);
      for (const envelope of tl.recent) if (envelope.seq > after.seq) io.event(envelope, tl.known(envelope));
      return io.synced();
    }
    // Older than what is in memory: the missed events come from the store; live ones wait.
    this.#read = { kind: "replay", request: io.readEvents(after.seq + 1, oldest - 1), after, to: oldest - 1 };
  }

  /** The turns of a snapshot were read. */
  turnsRead(io: CatchUpIo<P>, request: string, page: TurnPage): void {
    const read = this.#read;
    if (read?.kind !== "snapshot" || read.request !== request) return;
    this.#read = undefined;
    const { plan } = read;
    if (plan.cursor.epoch !== io.tl.epoch) return this.snapshot(io, io.plan("epoch_changed", plan));
    // An event after the snapshot's cursor was lost while it was read: take it again, past the hole.
    if (io.lost?.(plan.cursor.seq)) return this.snapshot(io, io.plan(plan.reset, plan));
    this.#snapshotWith(io, plan, page);
  }

  /** The missed events of a replay were read. */
  eventsRead(io: CatchUpIo<P>, request: string, events: readonly EventEnvelope[]): void {
    const read = this.#read;
    if (read?.kind !== "replay" || read.request !== request) return;
    this.#read = undefined;
    // An event after the client's cursor was lost while this was read: a snapshot instead.
    const tl = io.tl;
    if (read.after.epoch !== tl.epoch) return this.snapshot(io, io.plan("epoch_changed"));
    if (io.lost?.(read.after.seq)) return this.snapshot(io, io.plan("gap"));
    const missed = replayEvents(events, tl.epoch, read.after.seq, read.to);
    // The store did not have them all: a snapshot instead.
    if (missed.at(-1)?.seq !== read.to) return this.snapshot(io, io.plan("cursor_expired"));
    io.replay(read.after);
    // Events read back from the store are parsed here, once, and only for a filter.
    for (const envelope of missed) io.event(envelope, io.filtered ? knownEvent(envelope.event) : undefined);
    for (const envelope of tl.recent) if (envelope.seq > read.to) io.event(envelope, tl.known(envelope));
    io.synced();
  }

  /** Answers with the snapshot, then the live events since its cursor. */
  #snapshotWith(io: CatchUpIo<P>, plan: P, page: TurnPage, emptyBefore?: number): void {
    io.snapshot(page, plan, emptyBefore);
    const tl = io.tl;
    for (const envelope of tl.recent) if (envelope.epoch === plan.cursor.epoch && envelope.seq > plan.cursor.seq) io.event(envelope, tl.known(envelope));
  }
}
