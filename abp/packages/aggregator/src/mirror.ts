/**
 * What a mirror keeps of one session: the bridge's {@link Timeline} (the
 * session object, where its event stream stands, the open interactions and
 * pending inputs) on top of a base, and the events and projection rows in
 * the product's store, unchanged.
 *
 * A mirror rarely gets an epoch's events from the first one: an upstream
 * replays only the last `replay_max` events, and a snapshot otherwise. The
 * snapshot is the mirror's base. It is stored as one record at the
 * snapshot's `seq` (an event type of its own, never sent to a client), and
 * the upstream's events follow it with their own numbers. A mirror replays
 * to a client only events after its base; an older cursor gets a snapshot.
 */
import { Timeline } from "@agent-bridge/bridge";
import {
  type Cursor,
  type EventEnvelope,
  type Interaction,
  isJsonObject,
  type JsonValue,
  type PendingInput,
  type Session,
  type SessionSnapshot,
  type SessionStatus,
  type Turn,
} from "@agent-bridge/protocol";
import type { HostedState } from "./hosted.js";

/** The event type of a mirror's base record. Internal to mirror stores. */
export const MIRROR_BASE = "_mirror_base";

/** What a base record holds: the state at its cursor. */
export interface MirrorBase {
  readonly session: Session;
  readonly inputs: readonly PendingInput[];
  /** The interactions known then, open ones wherever they are. */
  readonly interactions: readonly Interaction[];
  /** The turns known then (a snapshot's window). */
  readonly turns: readonly Turn[];
  /**
   * The base is the first thing stored in its epoch: every projection row of
   * the epoch was written after it, so the copied history below its turns
   * has no hole, and after a restart the mirror copies only what is older.
   */
  readonly first: boolean;
}

/** The base record of a snapshot, at its cursor. */
export function snapshotBase(snapshot: SessionSnapshot, first: boolean): MirrorBase {
  return { session: snapshot.session, inputs: snapshot.inputs, interactions: snapshot.interactions, turns: snapshot.turns, first };
}

/** A base made from what a timeline knows now (after a store failure, when the snapshot's seq was taken already). */
export function timelineBase(tl: Timeline): MirrorBase {
  return { session: tl.session, inputs: tl.openInputs(), interactions: [...tl.interactions.values()], turns: tl.orderedTurns(), first: false };
}

/** The record that stores a base at a cursor. */
export function baseEnvelope(base: MirrorBase, cursor: Cursor): EventEnvelope {
  return {
    session: base.session.id,
    epoch: cursor.epoch,
    seq: cursor.seq,
    event: { type: MIRROR_BASE, session: base.session, inputs: base.inputs, interactions: base.interactions, turns: base.turns, first: base.first } as unknown as EventEnvelope["event"],
  };
}

/** The base a stored envelope holds, if it is a base record. */
export function readBase(envelope: EventEnvelope): MirrorBase | undefined {
  const event = envelope.event as unknown as { type: string } & Record<string, JsonValue>;
  if (event.type !== MIRROR_BASE || !isJsonObject(event.session)) return undefined;
  const list = <T>(value: JsonValue | undefined): T[] => (Array.isArray(value) ? (value as unknown as T[]) : []);
  return { session: event.session as unknown as Session, inputs: list(event.inputs), interactions: list(event.interactions), turns: list(event.turns), first: event.first === true };
}

/** Timeline options of a mirror. */
export interface MirrorTimelineOptions {
  readonly replayMax: number;
}

/** A timeline standing on a base: its state at the base's cursor. */
export function timelineFromBase(base: MirrorBase, cursor: Cursor, options: MirrorTimelineOptions): Timeline {
  const tl = new Timeline(base.session, cursor.epoch, cursor.seq, { maxItemText: Number.MAX_SAFE_INTEGER, replayMax: options.replayMax, inputRetention: 1000 });
  for (const turn of base.turns) tl.turns.set(turn.id, turn);
  for (const interaction of base.interactions) tl.interactions.set(interaction.id, interaction);
  for (const input of base.inputs) tl.inputs.set(input.id, input);
  return tl;
}

/** The phases of a mirrored session. */
export type MirrorPhase =
  /** Known from the list, nothing read or subscribed yet. */
  | "new"
  /** Reading back what the store has. */
  | "loading"
  /** Read back (or nothing stored); not subscribed upstream. */
  | "idle"
  /** Waiting for the upstream's answer to the mirror's subscription. */
  | "subscribing"
  /** Receiving the upstream's replay, until `session/synced`. */
  | "replaying"
  /** Following the upstream's live events. */
  | "live";

/**
 * One session the aggregator serves from its store: a mirrored one (its
 * copy), or a hosted one (`hosted`: its bridge's own store, whose events
 * start at the epoch's first, fed by what the bridge ships).
 */
export class MirrorSession {
  phase: MirrorPhase = "new";
  /** The timeline, once there is a base or stored events. */
  tl: Timeline | undefined;
  /** The `seq` of the base record in the current epoch; events after it are the upstream's own. 0: the epoch's events from the first. */
  base = 0;
  /** The latest epoch begun in the store. */
  epochStored = 0;
  /** The last `seq` stored in that epoch: nothing at or below it is appended again. */
  lastStored = 0;
  /** Store failures stopped mirroring the session (until the aggregator restarts). */
  broken = false;
  /** Store failures in a row (an incident counts once), and when the last one came. */
  failures = 0;
  lastFailureMs = 0;
  /** After a store failure: when to start over from a new snapshot. */
  retryAtMs: number | undefined;
  /** Start over: read the store's head again, then subscribe without a cursor. */
  restart = false;
  /** Reading only the store's head (where its streams end), not the session back. */
  headOnly = false;
  /** The base could not be stored at its seq: store one at the next event. */
  needBase = false;
  /** The current base is the first thing stored in its epoch. */
  baseFirst = false;
  /** The latest transient status. */
  status: SessionStatus | undefined;
  /** History not copied yet: the token of the next older page, or `undefined` when all is copied. */
  backfill: string | undefined;
  /** A history page is being copied. */
  backfilling = false;
  /** All older history was copied by this aggregator (after loading from the store it is not known). */
  copied = false;
  /** Positions of turns, by id, as far as known (snapshots, events, copied history). */
  readonly turnPos = new Map<string, number>();
  /** Waiting for the store: requests to run once loaded. */
  readonly waiting: (() => void)[] = [];
  /** Loading: the events read so far, newest window last. */
  loaded: EventEnvelope[] = [];
  /** Hosted: an event after this seq of the epoch is not in the store (the bridge lost it): replays from before it give a snapshot. */
  lostSeq: number | undefined;

  constructor(
    readonly id: string,
    readonly host: string,
    readonly hosted?: HostedState,
  ) {}

  /** The first `seq` the mirror can replay from (events after it it has all of). */
  get replayFrom(): number {
    return this.base;
  }

  /** Remembers the positions of turns. */
  noteTurns(turns: readonly Turn[]): void {
    for (const turn of turns) this.turnPos.set(turn.id, turn.pos);
  }
}
