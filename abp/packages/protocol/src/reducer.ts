import type { Cursor } from "./common.js";
import { type Event, type EventEnvelope, type HistoryResult, type KnownEvent, knownEvent, type SessionSnapshot, type TurnResult } from "./event.js";
import { inputFinal } from "./input.js";
import { interactionOpen } from "./interaction.js";
import { applySessionPatch } from "./session.js";

/**
 * Result of {@link applyEnvelope}:
 *
 * - `applied`: the next event; `snapshot` is the new state;
 * - `duplicate`: already applied; nothing changed;
 * - `gap`: events are missing: subscribe again with `after`;
 * - `epoch_changed`: the event belongs to another epoch: subscribe again
 *   without `after`. It is never a duplicate, whatever its `seq`.
 */
export type ApplyResult =
  | { readonly kind: "applied"; readonly snapshot: SessionSnapshot }
  | { readonly kind: "duplicate" }
  | { readonly kind: "gap"; readonly expected: Cursor; readonly got: Cursor }
  | { readonly kind: "epoch_changed"; readonly expected: number; readonly got: number };

/** Compares cursors: negative when `a` is before `b`. */
export function compareCursors(a: Cursor, b: Cursor): number {
  return a.epoch !== b.epoch ? a.epoch - b.epoch : a.seq - b.seq;
}

/**
 * The event as one this version knows (`knownEvent`), when the caller has
 * already parsed it; without it the reducer parses the event itself.
 */
export interface Parsed {
  readonly known: KnownEvent | undefined;
}

/**
 * Applies a numbered event. Compares the epoch first, then the seq.
 * Snapshots are never mutated: a changed snapshot is a new object, and every
 * party applying the same events to the same snapshot ends with the same
 * state. A client applying event after event keeps a {@link SnapshotDraft}
 * instead, which does not copy the timeline for each one.
 */
export function applyEnvelope(snapshot: SessionSnapshot, envelope: EventEnvelope, parsed?: Parsed): ApplyResult {
  const draft = new SnapshotDraft(snapshot);
  const result = draft.apply(envelope, parsed);
  return result.kind === "applied" ? { kind: "applied", snapshot: draft.snapshot() } : result;
}

/**
 * Applies one event regardless of numbering; returns `snapshot` itself when
 * nothing changed. Updates of turns, items and interactions outside the
 * loaded turns are ignored (history pages bring the latest versions), except
 * interactions that still wait for an answer, which a snapshot always holds.
 */
export function reduceEvent(snapshot: SessionSnapshot, event: Event, parsed?: Parsed): SessionSnapshot {
  const draft = new SnapshotDraft(snapshot);
  return draft.reduce(event, parsed) ? draft.snapshot() : snapshot;
}

/** The lists of a snapshot a draft updates in place. */
type ListName = "turns" | "items" | "interactions" | "inputs";

/** A list a draft copied: the entries, where each id is, and whether they are in `pos` order (a bridge's always are). */
interface Owned {
  readonly list: { id: string; pos?: number }[];
  readonly at: Map<string, number>;
  sorted: boolean;
}
type Entry<L extends ListName> = SessionSnapshot[L][number];

/**
 * A snapshot kept up to date event by event, for an engine that applies many
 * events to one session: the lists change in place, found through an index by
 * id, so an event costs the same whatever the length of the timeline (an
 * entry added after the others, the usual case, or one replaced). Until a list
 * changes, the draft uses the snapshot's own; on the first change it takes a
 * copy of that list. `snapshot()` gives an immutable `SessionSnapshot`, made
 * when it is asked for and kept until the next change. The rules are those of
 * {@link applyEnvelope} and {@link reduceEvent}, which use a draft for one
 * event.
 */
export class SnapshotDraft {
  /** Every field but the lists that were copied. */
  #base: SessionSnapshot;
  /** Lists copied on their first change, with an index by id. */
  readonly #lists = new Map<ListName, Owned>();
  /** Indexes by id of the lists not copied yet, built when an entry is looked up. */
  readonly #lookups = new Map<ListName, Map<string, number>>();
  #published: SessionSnapshot | undefined;

  constructor(snapshot: SessionSnapshot) {
    this.#base = snapshot;
    this.#published = snapshot;
  }

  /** Where the draft stands. */
  get cursor(): Cursor {
    return this.#base.cursor;
  }

  /** A pending input, by id. */
  input(id: string): Entry<"inputs"> | undefined {
    const i = this.#indexOf("inputs", id);
    return i === undefined ? undefined : this.#list("inputs")[i];
  }

  /** An item of the loaded timeline, by id. */
  item(id: string): Entry<"items"> | undefined {
    const i = this.#indexOf("items", id);
    return i === undefined ? undefined : this.#list("items")[i];
  }

  /** The draft as an immutable snapshot: the same object until the next change. */
  snapshot(): SessionSnapshot {
    if (this.#published) return this.#published;
    const out: SessionSnapshot = { ...this.#base };
    for (const [name, { list }] of this.#lists) (out as unknown as Record<ListName, unknown>)[name] = list.slice();
    this.#published = out;
    return out;
  }

  /** Applies a numbered event as {@link applyEnvelope} does; on `applied` the draft has changed. */
  apply(envelope: EventEnvelope, parsed?: Parsed): { readonly kind: "applied" } | Exclude<ApplyResult, { kind: "applied" }> {
    const { epoch, seq } = this.#base.cursor;
    if (envelope.epoch !== epoch) return { kind: "epoch_changed", expected: epoch, got: envelope.epoch };
    if (envelope.seq <= seq) return { kind: "duplicate" };
    if (envelope.seq > seq + 1) return { kind: "gap", expected: { epoch, seq: seq + 1 }, got: { epoch, seq: envelope.seq } };
    this.reduce(envelope.event, parsed);
    this.#set({ cursor: { epoch, seq: envelope.seq } });
    return { kind: "applied" };
  }

  /** Applies one event regardless of numbering, as {@link reduceEvent} does; returns whether anything changed. */
  reduce(event: Event, parsed?: Parsed): boolean {
    const e = parsed === undefined ? knownEvent(event) : parsed.known;
    if (!e) return false;
    switch (e.type) {
      case "session_updated":
        if (Object.keys(e.patch).length === 0) return false;
        this.#set({ session: applySessionPatch(this.#base.session, e.patch) });
        return true;
      case "turn_started":
        this.#upsertByPos("turns", e.turn);
        return true;
      case "turn_updated": {
        const i = this.#indexOf("turns", e.turn.id);
        if (i === undefined) return false;
        this.#replace("turns", i, e.turn);
        return true;
      }
      case "item_added":
      case "item_updated": {
        const i = this.#indexOf("items", e.item.id);
        if (i !== undefined) {
          if (e.item.rev <= this.#list("items")[i]!.rev) return false;
        } else if (this.#indexOf("turns", e.item.turn) === undefined) return false;
        this.#upsertByPos("items", e.item);
        return true;
      }
      case "interaction_opened":
      case "interaction_updated": {
        const i = this.#indexOf("interactions", e.interaction.id);
        if (i !== undefined) {
          if (e.interaction.rev <= this.#list("interactions")[i]!.rev) return false;
          this.#replace("interactions", i, e.interaction);
          return true;
        }
        if (this.#indexOf("turns", e.interaction.turn) === undefined && !interactionOpen(e.interaction.state)) return false;
        this.#push("interactions", e.interaction);
        return true;
      }
      case "input_updated": {
        const i = this.#indexOf("inputs", e.input.id);
        if (i !== undefined && e.input.rev <= this.#list("inputs")[i]!.rev) return false;
        if (inputFinal(e.input.state, e.input.retryable)) {
          if (i === undefined) return false;
          this.#remove("inputs", i);
          return true;
        }
        if (i === undefined) this.#push("inputs", e.input);
        else this.#replace("inputs", i, e.input);
        return true;
      }
      case "filtered":
        return false;
    }
  }

  #set(fields: Partial<SessionSnapshot>): void {
    this.#base = { ...this.#base, ...fields };
    this.#published = undefined;
  }

  #list<L extends ListName>(name: L): readonly Entry<L>[] {
    return (this.#lists.get(name)?.list ?? this.#base[name]) as readonly Entry<L>[];
  }

  /** Where an entry is: through the index once the list was copied, or one built for looking before that. */
  #indexOf(name: ListName, id: string): number | undefined {
    const owned = this.#lists.get(name);
    if (owned) return owned.at.get(id);
    let lookup = this.#lookups.get(name);
    if (!lookup) {
      lookup = new Map((this.#base[name] as readonly { id: string }[]).map((x, i) => [x.id, i]));
      this.#lookups.set(name, lookup);
    }
    return lookup.get(id);
  }

  /** The list to change, copied and indexed the first time. */
  #own(name: ListName): Owned {
    let owned = this.#lists.get(name);
    if (!owned) {
      this.#lookups.delete(name);
      const list = (this.#base[name] as readonly { id: string; pos?: number }[]).slice();
      // Upserting by pos keeps a list in order; then the next entry alone says whether one stays in place.
      const sorted = list.every((x, i) => i === 0 || (list[i - 1]!.pos ?? 0) <= (x.pos ?? 0));
      owned = { list, at: new Map(list.map((x, i) => [x.id, i])), sorted };
      this.#lists.set(name, owned);
    }
    this.#published = undefined;
    return owned;
  }

  #replace(name: ListName, i: number, value: { id: string; pos?: number }): void {
    const owned = this.#own(name);
    const { list } = owned;
    list[i] = value;
    // A replaced turn keeps its place, whatever its pos: the list may no longer be in order.
    if (owned.sorted && value.pos !== undefined && ((i > 0 && list[i - 1]!.pos! > value.pos) || (i + 1 < list.length && list[i + 1]!.pos! < value.pos))) owned.sorted = false;
  }

  #push(name: ListName, value: { id: string }): void {
    const { list, at } = this.#own(name);
    at.set(value.id, list.length);
    list.push(value);
  }

  #remove(name: ListName, i: number): void {
    const { list, at } = this.#own(name);
    at.delete(list[i]!.id);
    list.splice(i, 1);
    for (let k = i; k < list.length; k++) at.set(list[k]!.id, k);
  }

  /**
   * Upserts by `pos` as {@link upsertByPos}: after the entries whose `pos` is
   * not greater, replacing an entry with the same id; in place when it would
   * stay where it is.
   */
  #upsertByPos(name: "turns" | "items", value: { id: string; pos: number }): void {
    const { list, at, sorted } = this.#own(name);
    const pos = (k: number) => list[k]!.pos!;
    const i = at.get(value.id);
    if (i !== undefined) {
      let stays = i === 0 || pos(i - 1) <= value.pos;
      // Every entry after it must have a greater pos; in a list in order the next one says it.
      for (let k = i + 1; stays && k < (sorted ? Math.min(list.length, i + 2) : list.length); k++) if (pos(k) <= value.pos) stays = false;
      if (stays) {
        list[i] = value;
        return;
      }
      this.#remove(name, i);
    }
    let k = list.length;
    while (k > 0 && pos(k - 1) > value.pos) k--;
    list.splice(k, 0, value);
    for (let n = k; n < list.length; n++) at.set(list[n]!.id, n);
  }
}

/**
 * Adds an older history page in front of the loaded turns. Items and
 * interactions already present keep whichever version has the higher `rev`.
 */
export function mergeHistory(snapshot: SessionSnapshot, page: HistoryResult): SessionSnapshot {
  // Turns already loaded are kept as they are.
  const turns = mergeByPos(snapshot.turns, page.turns, () => false);
  const items = mergeByPos(snapshot.items, page.items, (incoming, current) => incoming.rev > current.rev);
  const interactions = mergeById(snapshot.interactions, page.interactions, (incoming, current) => incoming.rev > current.rev);
  const out: SessionSnapshot = { ...snapshot, turns, items, interactions, has_more_before: page.has_more_before };
  out.before = page.before;
  if (page.folds && page.folds.length > 0) out.folds = [...(snapshot.folds ?? []), ...page.folds];
  return out;
}

/** Replaces a folded turn with the full turn from `session/turn`. */
export function expandTurn(snapshot: SessionSnapshot, result: TurnResult): SessionSnapshot {
  const merged = mergeHistory(snapshot, {
    turns: [result.turn],
    items: result.items,
    interactions: result.interactions,
    has_more_before: snapshot.has_more_before,
    before: snapshot.before,
  });
  const folds = (snapshot.folds ?? []).filter((f) => f.turn !== result.turn.id);
  const out: SessionSnapshot = { ...merged };
  if (folds.length > 0) out.folds = folds;
  else delete out.folds;
  return out;
}

/** Adds a page of entries by id, in one pass: the ones not there yet, and those `replaces` says replace one. */
function mergeById<T extends { id: string; rev: number }>(list: readonly T[], page: readonly T[], replaces: (incoming: T, current: T) => boolean): T[] {
  if (page.length === 0) return list as T[];
  const at = new Map<string, number>();
  list.forEach((x, i) => {
    if (!at.has(x.id)) at.set(x.id, i);
  });
  const out = list.slice();
  for (const value of page) {
    const i = at.get(value.id);
    if (i === undefined) {
      at.set(value.id, out.length);
      out.push(value);
    } else if (replaces(value, out[i]!)) out[i] = value;
  }
  return out;
}

/**
 * Adds a page of entries to a list kept by `pos`, in one pass: what is not
 * there yet, and what `replaces` an entry with the same id. The result is
 * what upserting the page's entries one by one gives (each after the
 * entries whose `pos` is not greater than its own), without its cost, which
 * grows with the list for every entry.
 */
function mergeByPos<T extends { id: string; pos: number }>(list: readonly T[], page: readonly T[], replaces: (incoming: T, current: T) => boolean): T[] {
  if (page.length === 0) return list as T[];
  // One pass over the list: the entries the page names, whether it is in order, and which ids go.
  const named = new Set(page.map((x) => x.id));
  const current = new Map<string, T>();
  let ordered = true;
  for (let i = 0; i < list.length; i++) {
    const x = list[i]!;
    if (named.has(x.id) && !current.has(x.id)) current.set(x.id, x);
    if (i > 0 && list[i - 1]!.pos > x.pos) ordered = false;
  }
  // What goes in, in the order it would have been upserted (an entry upserted again moves to the end).
  const incoming = new Map<string, T>();
  for (const value of page) {
    const known = incoming.get(value.id) ?? current.get(value.id);
    if (known !== undefined && !replaces(value, known)) continue;
    incoming.delete(value.id);
    incoming.set(value.id, value);
  }
  if (incoming.size === 0) return list as T[];
  if (!ordered) {
    // Not ordered by pos (never the case for a bridge's lists): one by one.
    let out = list as T[];
    for (const value of incoming.values()) out = upsertByPos(out, value);
    return out;
  }
  // The kept entries and the page's, merged by pos in one pass.
  const added = [...incoming.values()].map((value, order) => ({ value, order })).sort((a, b) => a.value.pos - b.value.pos || a.order - b.order);
  const out: T[] = [];
  let next = 0;
  for (const x of list) {
    if (incoming.has(x.id)) continue;
    // An entry of the page goes after the kept entries whose pos is not greater (the rule of `upsertByPos`).
    while (next < added.length && added[next]!.value.pos < x.pos) out.push(added[next++]!.value);
    out.push(x);
  }
  while (next < added.length) out.push(added[next++]!.value);
  return out;
}

/** Inserts by `pos` (stable for equal positions), replacing an entry with the same id. */
function upsertByPos<T extends { id: string; pos: number }>(list: readonly T[], value: T): T[] {
  const out = list.filter((x) => x.id !== value.id);
  let at = out.length;
  while (at > 0 && out[at - 1]!.pos > value.pos) at--;
  out.splice(at, 0, value);
  return out;
}
