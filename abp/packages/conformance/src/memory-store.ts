import type { FileCursor, SeqRange, SessionHead, Store, SummaryPage, SummaryQuery, TurnPage } from "@agent-bridge/bridge";
import type { EventEnvelope, Interaction, Item, RawRecord, SessionSummary, Turn } from "@agent-bridge/protocol";
import type { TermEntry } from "@agent-bridge/raw";

interface Epoch {
  readonly decoder: string;
  readonly events: EventEnvelope[];
  readonly turns: Map<string, Turn>;
  readonly items: Map<string, Item>;
  readonly interactions: Map<string, Interaction>;
}

interface Streams {
  raw: RawRecord[];
  term: TermEntry[];
  cursors: Map<string, FileCursor>;
  epochs: Map<number, Epoch>;
  current: number;
}

/** Deep copy of plain data, byte arrays included. */
function copy<T>(value: T): T {
  if (value instanceof Uint8Array) return value.slice() as T;
  if (Array.isArray(value)) return value.map(copy) as T;
  if (value !== null && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, copy(v)])) as T;
  return value;
}

function within(seq: number, range: SeqRange | undefined): boolean {
  return (range?.from === undefined || seq >= range.from) && (range?.to === undefined || seq <= range.to);
}

/** A page of turns: the latest `limit` below `beforePos`, with the items and interactions of those turns. */
export function pageTurns(turns: readonly Turn[], items: readonly Item[], interactions: readonly Interaction[], beforePos: number | undefined, limit: number): TurnPage {
  const older = turns.filter((t) => beforePos === undefined || t.pos < beforePos).sort((a, b) => a.pos - b.pos);
  const page = older.slice(Math.max(0, older.length - limit));
  const ids = new Set(page.map((t) => t.id));
  return {
    turns: page,
    items: items.filter((i) => ids.has(i.turn)).sort((a, b) => a.pos - b.pos),
    interactions: interactions.filter((i) => ids.has(i.turn)),
    has_more_before: older.length > page.length,
  };
}

/**
 * A {@link Store} kept in memory: the reference the store suite is written
 * against. It keeps every storage rule: verbatim, ordered, append-only raw
 * records and terminal log, events per epoch, the projection overwritten by
 * id, and the summary table.
 */
export class MemoryStore implements Store {
  readonly #sessions = new Map<string, Streams>();
  readonly #summaries = new Map<string, SessionSummary>();
  /** Fail the next `n` appends of a session (for tests). */
  readonly failing = new Map<string, number>();

  #streams(session: string): Streams {
    let s = this.#sessions.get(session);
    if (!s) {
      s = { raw: [], term: [], cursors: new Map(), epochs: new Map(), current: 0 };
      this.#sessions.set(session, s);
    }
    return s;
  }

  #epoch(session: string, epoch: number): Epoch {
    const s = this.#streams(session);
    let e = s.epochs.get(epoch);
    if (!e) {
      e = { decoder: "", events: [], turns: new Map(), items: new Map(), interactions: new Map() };
      s.epochs.set(epoch, e);
      s.current = Math.max(s.current, epoch);
    }
    return e;
  }

  #fail(session: string): Error | undefined {
    const n = this.failing.get(session) ?? 0;
    if (n <= 0) return undefined;
    this.failing.set(session, n - 1);
    return new Error("disk full");
  }

  #append<T extends { seq: number }>(session: string, list: T[], value: T, what: string): Promise<void> {
    const failure = this.#fail(session);
    if (failure) return Promise.reject(failure);
    const last = list.at(-1)?.seq;
    if (last !== undefined && value.seq <= last) return Promise.reject(new Error(`${what} seq ${value.seq} does not follow ${last}`));
    list.push(copy(value));
    return Promise.resolve();
  }

  appendRaw(session: string, record: RawRecord): Promise<void> {
    return this.#append(session, this.#streams(session).raw, record, "raw record");
  }

  appendEvent(session: string, envelope: EventEnvelope): Promise<void> {
    if (envelope.epoch < this.#streams(session).current) return Promise.reject(new Error(`epoch ${envelope.epoch} is older than the current one`));
    return this.#append(session, this.#epoch(session, envelope.epoch).events, envelope, "event");
  }

  appendTerm(session: string, entry: TermEntry): Promise<void> {
    return this.#append(session, this.#streams(session).term, entry, "terminal entry");
  }

  beginEpoch(session: string, epoch: number, decoder: string): Promise<void> {
    const s = this.#streams(session);
    if (epoch <= s.current && s.epochs.get(epoch)?.events.length) return Promise.reject(new Error(`epoch ${epoch} already has events`));
    s.epochs.set(epoch, { decoder, events: [], turns: new Map(), items: new Map(), interactions: new Map() });
    s.current = epoch;
    // Older epochs may go.
    for (const old of [...s.epochs.keys()]) if (old < epoch - 1) s.epochs.delete(old);
    return Promise.resolve();
  }

  readRaw(session: string, range?: SeqRange): Promise<RawRecord[]> {
    return Promise.resolve(copy((this.#sessions.get(session)?.raw ?? []).filter((r) => within(r.seq, range))));
  }

  readEvents(session: string, epoch: number, range?: SeqRange): Promise<EventEnvelope[]> {
    return Promise.resolve(copy((this.#sessions.get(session)?.epochs.get(epoch)?.events ?? []).filter((e) => within(e.seq, range))));
  }

  readTerm(session: string, range?: SeqRange): Promise<TermEntry[]> {
    return Promise.resolve(copy((this.#sessions.get(session)?.term ?? []).filter((e) => within(e.seq, range))));
  }

  head(session: string): Promise<SessionHead> {
    const s = this.#sessions.get(session);
    const epoch = s?.current ?? 0;
    const e = s?.epochs.get(epoch);
    return Promise.resolve({
      raw_seq: s?.raw.at(-1)?.seq ?? 0,
      epoch,
      event_seq: e?.events.at(-1)?.seq ?? 0,
      term_seq: s?.term.at(-1)?.seq ?? 0,
      cursors: Object.fromEntries([...(s?.cursors ?? new Map())].map(([k, v]) => [k, copy(v)])),
      ...(e && e.decoder !== "" ? { decoder: e.decoder } : {}),
    });
  }

  writeCursor(session: string, path: string, cursor: FileCursor): Promise<void> {
    this.#streams(session).cursors.set(path, copy(cursor));
    return Promise.resolve();
  }

  putSummary(summary: SessionSummary): Promise<void> {
    this.#summaries.set(summary.id, copy(summary));
    return Promise.resolve();
  }

  listSummaries(query: SummaryQuery): Promise<SummaryPage> {
    const all = [...this.#summaries.values()]
      .filter((s) => (query.host === undefined || s.host?.id === query.host) && (query.workspace === undefined || s.workspace?.id === query.workspace))
      .filter((s) => query.archived === undefined || (s.archived_at !== undefined) === query.archived)
      .sort((a, b) => (a.last_activity_at === b.last_activity_at ? (a.id < b.id ? 1 : -1) : a.last_activity_at < b.last_activity_at ? 1 : -1));
    const start = query.before === undefined ? 0 : Math.max(0, all.findIndex((s) => s.id === query.before) + 1);
    const page = all.slice(start, start + query.limit);
    const next = start + query.limit < all.length ? page.at(-1)?.id : undefined;
    return Promise.resolve({ summaries: copy(page), ...(next === undefined ? {} : { next }) });
  }

  #put<T>(session: string, epoch: number, pick: (e: Epoch) => Map<string, T>, id: string, value: T): Promise<void> {
    const failure = this.#fail(session);
    if (failure) return Promise.reject(failure);
    pick(this.#epoch(session, epoch)).set(id, copy(value));
    return Promise.resolve();
  }

  putTurn(session: string, epoch: number, turn: Turn): Promise<void> {
    return this.#put(session, epoch, (e) => e.turns, turn.id, turn);
  }

  putItem(session: string, epoch: number, item: Item): Promise<void> {
    return this.#put(session, epoch, (e) => e.items, item.id, item);
  }

  putInteraction(session: string, epoch: number, interaction: Interaction): Promise<void> {
    return this.#put(session, epoch, (e) => e.interactions, interaction.id, interaction);
  }

  readTurns(session: string, epoch: number, query: { before_pos?: number; limit: number }): Promise<TurnPage> {
    const e = this.#sessions.get(session)?.epochs.get(epoch);
    return Promise.resolve(copy(pageTurns([...(e?.turns.values() ?? [])], [...(e?.items.values() ?? [])], [...(e?.interactions.values() ?? [])], query.before_pos, query.limit)));
  }

  /** Ids of sessions with anything stored. */
  sessions(): string[] {
    return [...this.#sessions.keys()];
  }

  /** Every stored summary. */
  summaries(): SessionSummary[] {
    return [...this.#summaries.values()].map(copy);
  }

  /** Deletes everything stored of a session, as a product that deletes a session does (then it tells the bridge, `forget_session`). */
  delete(session: string): void {
    this.#sessions.delete(session);
    this.#summaries.delete(session);
  }
}
