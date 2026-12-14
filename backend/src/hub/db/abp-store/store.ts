// ABP's hosted store on Postgres: the `abp_…` tables of 0001_abp_store.sql behind ABP's `Store` interface
// (docs/architecture/tables.md §2). It has to pass the store suite of `@agent-bridge/conformance`.
//
// Payloads are written as JSON text and read back with `JSON.parse` only: the suite requires records,
// events and the projection to come back exactly as they went in, so nothing in between may drop an
// unknown field or rewrite a number. These rows are written by this store alone — the boundary that is
// checked against a schema is where they enter the hub, not where they are read again.
//
// Writes of one session enter a FIFO before they reserve pool connections, and the transaction still
// locks its `abp_sessions` row first. Sessions do not wait for other sessions; the first of two writes
// with the same `seq` wins on this store.

import { type FileCursor, type SeqRange, type SessionHead, type Store, StoreUnavailableError, type StoreWrite, type SummaryPage, type SummaryQuery, type TurnPage } from "@agent-bridge/bridge";
import type { EventEnvelope, Interaction, Item, RawRecord, SessionSummary, Turn } from "@agent-bridge/protocol";
import type { TermEntry } from "@agent-bridge/raw";

import { isUnreachable, type SqlDatabase, type SqlRunner, type SqlValue } from "../../../platform/db.js";

/** The schema version of the `abp_…` tables this store writes (`abp_meta.schema_version`). */
export const ABP_STORE_SCHEMA = 1;

/** The persisted stream ends returned by head(). */
interface Ends {
  raw: number | undefined;
  term: number | undefined;
  /** The current epoch (0 when none began). */
  epoch: number;
  /** The last event of the current epoch. */
  events: number | undefined;
  /** The decoder the current epoch was decoded with. */
  decoder: string | undefined;
}

type SessionEpoch = Pick<Ends, "epoch">;

type EndsRow = {
  readonly epoch: number;
  readonly raw: string | null;
  readonly term: string | null;
  readonly events: string | null;
  readonly decoder: string | null;
};

/** Open ends of a range: every stored `seq` is a non-negative safe integer. */
const LOWEST = 0;
const HIGHEST = Number.MAX_SAFE_INTEGER;

const ENDS_SQL = `select
  coalesce((select epoch from abp_sessions where session = $1), 0) as epoch,
  (select max(seq) from abp_raw where session = $1) as raw,
  (select max(seq) from abp_term where session = $1) as term,
  (select max(seq) from abp_events where session = $1 and epoch = coalesce((select epoch from abp_sessions where session = $1), 0)) as events,
  (select decoder from abp_epochs where session = $1 and epoch = coalesce((select epoch from abp_sessions where session = $1), 0)) as decoder`;

// Lock an existing row without rewriting it. Two first writers can both miss it: the loser of
// the insert locks the winner's row and returns its actual epoch. Stream tails are read after the lock.
const LOCK_SESSION = `with locked as (
  select epoch from abp_sessions where session = $1 for update
), created as (
  insert into abp_sessions (session, epoch) select $1, 0 where not exists (select from locked)
  on conflict (session) do update set epoch = abp_sessions.epoch returning epoch
) select epoch from locked union all select epoch from created`;

/** The tail check and insert share one statement, after LOCK_SESSION has acquired the row. */
function appendAfterTail(table: string, columns: string, values: string, scope: string): string {
  return `with tail as (select max(seq) as seq from ${table} where ${scope}),
    appended as (insert into ${table} (${columns}) select ${values} from tail where seq is null or seq < $2::bigint)
    select seq from tail where seq >= $2::bigint`;
}

const APPEND_RAW = appendAfterTail("abp_raw", "session, seq, record", "$1, $2, $3", "session = $1");
const APPEND_TERM = appendAfterTail("abp_term", "session, seq, entry, bytes", "$1, $2, $3, $4", "session = $1");
const APPEND_EVENT = appendAfterTail("abp_events", "session, seq, epoch, envelope", "$1, $2, $3, $4", "session = $1 and epoch = $3");

const SESSION_TABLES = ["abp_raw", "abp_term", "abp_events", "abp_epochs", "abp_cursors", "abp_turns", "abp_items", "abp_interactions", "abp_summaries", "abp_sessions"] as const;

/** A payload column, as it was written. */
function decode<T>(text: unknown): T {
  return JSON.parse(String(text));
}

function count(value: string | null): number | undefined {
  return value === null ? undefined : Number(value);
}

function bytesOf(value: unknown): Uint8Array {
  return value instanceof Uint8Array ? new Uint8Array(value) : new Uint8Array();
}

/** The terminal entry without its bytes, which go in their own column. */
function withoutBytes(entry: TermEntry): Record<string, unknown> {
  const rest: Record<string, unknown> = { ...entry };
  delete rest.bytes;
  return rest;
}

export class PostgresAbpStore implements Store {
  readonly #db: SqlDatabase;
  readonly #writes = new Map<string, Promise<void>>();

  constructor(db: SqlDatabase) {
    this.#db = db;
  }

  // ---------------------------------------------------------------- writes

  appendRaw(session: string, record: RawRecord): Promise<void> {
    return this.#write(session, (tx) => this.#appendRaw(tx, session, record));
  }

  appendTerm(session: string, entry: TermEntry): Promise<void> {
    return this.#write(session, (tx) => this.#appendTerm(tx, session, entry));
  }

  appendEvent(session: string, envelope: EventEnvelope): Promise<void> {
    return this.#write(session, (tx, state) => this.#appendEvent(tx, session, state, envelope));
  }

  beginEpoch(session: string, epoch: number, decoder: string): Promise<void> {
    return this.#write(session, (tx, state) => this.#beginEpoch(tx, session, state, epoch, decoder));
  }

  writeCursor(session: string, path: string, cursor: FileCursor): Promise<void> {
    return this.#write(session, (tx) => this.#writeCursor(tx, session, path, cursor));
  }

  putTurn(session: string, epoch: number, turn: Turn): Promise<void> {
    return this.#write(session, (tx, state) => this.#putTurn(tx, session, state, epoch, turn));
  }

  putItem(session: string, epoch: number, item: Item): Promise<void> {
    return this.#write(session, (tx, state) => this.#putItem(tx, session, state, epoch, item));
  }

  putInteraction(session: string, epoch: number, interaction: Interaction): Promise<void> {
    return this.#write(session, (tx, state) => this.#putInteraction(tx, session, state, epoch, interaction));
  }

  /** Several writes of one session, in order, in one transaction: all of them or none. */
  writeBatch(session: string, writes: readonly StoreWrite[]): Promise<void> {
    return this.#write(session, async (tx, state) => {
      for (const write of writes) {
        if (write.session !== session) throw new Error(`a write of session ${write.session} in a batch of ${session}`);
        await this.#writeOne(tx, session, state, write);
      }
    });
  }

  /** One write of a batch, under the same rule as its own method. */
  #writeOne(tx: SqlRunner, session: string, state: SessionEpoch, write: StoreWrite): Promise<void> {
    switch (write.type) {
      case "store_raw":
        return this.#appendRaw(tx, session, write.record);
      case "store_event":
        return this.#appendEvent(tx, session, state, write.envelope);
      case "store_term":
        return this.#appendTerm(tx, session, write.entry);
      case "begin_epoch":
        return this.#beginEpoch(tx, session, state, write.epoch, write.decoder);
      case "store_cursor":
        return this.#writeCursor(tx, session, write.path, write.cursor);
      case "store_turn":
        return this.#putTurn(tx, session, state, write.epoch, write.turn);
      case "store_item":
        return this.#putItem(tx, session, state, write.epoch, write.item);
      case "store_interaction":
        return this.#putInteraction(tx, session, state, write.epoch, write.interaction);
    }
  }

  /** Overwrites a session's summary row. Its own statement: the summary table is not part of a stream. */
  async putSummary(summary: SessionSummary): Promise<void> {
    await this.writeSummary(this.#db, summary);
  }

  protected async writeSummary(tx: SqlRunner, summary: SessionSummary): Promise<void> {
    await tx.query(
      `insert into abp_summaries (session, host, workspace, archived, last_activity_at, summary) values ($1, $2, $3, $4, $5, $6)
       on conflict (session) do update set host = excluded.host, workspace = excluded.workspace, archived = excluded.archived,
         last_activity_at = excluded.last_activity_at, summary = excluded.summary`,
      [summary.id, summary.host?.id ?? null, summary.workspace?.id ?? null, summary.archived_at !== undefined, summary.last_activity_at, JSON.stringify(summary)],
    );
  }

  async #appendRaw(tx: SqlRunner, session: string, record: RawRecord): Promise<void> {
    const { rows } = await tx.query<{ seq: string }>(APPEND_RAW, [session, record.seq, JSON.stringify(record)]);
    if (rows[0]) throw new Error(`raw record seq ${record.seq} does not follow ${rows[0].seq}`);
  }

  async #appendTerm(tx: SqlRunner, session: string, entry: TermEntry): Promise<void> {
    const bytes = "bytes" in entry ? entry.bytes : null;
    const { rows } = await tx.query<{ seq: string }>(APPEND_TERM, [session, entry.seq, JSON.stringify(withoutBytes(entry)), bytes]);
    if (rows[0]) throw new Error(`terminal entry seq ${entry.seq} does not follow ${rows[0].seq}`);
  }

  async #appendEvent(tx: SqlRunner, session: string, state: SessionEpoch, envelope: EventEnvelope): Promise<void> {
    const { epoch, seq } = envelope;
    if (epoch < state.epoch) throw new Error(`epoch ${epoch} is older than the current one`);
    if (epoch > state.epoch) await this.#advance(tx, session, epoch);
    const { rows } = await tx.query<{ seq: string }>(APPEND_EVENT, [session, seq, epoch, JSON.stringify(envelope)]);
    if (rows[0]) throw new Error(`event seq ${seq} does not follow ${rows[0].seq}`);
    state.epoch = epoch;
  }

  async #beginEpoch(tx: SqlRunner, session: string, state: SessionEpoch, epoch: number, decoder: string): Promise<void> {
    if (epoch <= state.epoch && (await this.#lastEvent(tx, session, epoch)) !== undefined) throw new Error(`epoch ${epoch} already has events`);
    // The epoch starts empty, and epochs before the previous one may go.
    for (const table of ["abp_events", "abp_turns", "abp_items", "abp_interactions", "abp_epochs"]) {
      await tx.query(`delete from ${table} where session = $1 and (epoch = $2 or epoch < $2 - 1)`, [session, epoch]);
    }
    await tx.query("insert into abp_epochs (session, epoch, decoder) values ($1, $2, $3)", [session, epoch, decoder]);
    await tx.query("update abp_sessions set epoch = $2 where session = $1", [session, epoch]);
    state.epoch = epoch;
  }

  async #writeCursor(tx: SqlRunner, session: string, path: string, cursor: FileCursor): Promise<void> {
    await tx.query("insert into abp_cursors (session, path, cursor) values ($1, $2, $3) on conflict (session, path) do update set cursor = excluded.cursor", [session, path, JSON.stringify(cursor)]);
  }

  #putTurn(tx: SqlRunner, session: string, state: SessionEpoch, epoch: number, turn: Turn): Promise<void> {
    return this.#put(tx, session, state, epoch, () =>
      tx.query(
        `insert into abp_turns (session, epoch, id, pos, turn) values ($1, $2, $3, $4, $5)
         on conflict (session, epoch, id) do update set pos = excluded.pos, turn = excluded.turn`,
        [session, epoch, turn.id, turn.pos, JSON.stringify(turn)],
      ),
    );
  }

  #putItem(tx: SqlRunner, session: string, state: SessionEpoch, epoch: number, item: Item): Promise<void> {
    return this.#put(tx, session, state, epoch, () =>
      tx.query(
        `insert into abp_items (session, epoch, id, turn, pos, item) values ($1, $2, $3, $4, $5, $6)
         on conflict (session, epoch, id) do update set turn = excluded.turn, pos = excluded.pos, item = excluded.item`,
        [session, epoch, item.id, item.turn, item.pos, JSON.stringify(item)],
      ),
    );
  }

  #putInteraction(tx: SqlRunner, session: string, state: SessionEpoch, epoch: number, interaction: Interaction): Promise<void> {
    return this.#put(tx, session, state, epoch, () =>
      tx.query(
        `insert into abp_interactions (session, epoch, id, turn, interaction) values ($1, $2, $3, $4, $5)
         on conflict (session, epoch, id) do update set turn = excluded.turn, interaction = excluded.interaction`,
        [session, epoch, interaction.id, interaction.turn ?? null, JSON.stringify(interaction)],
      ),
    );
  }

  // ---------------------------------------------------------------- reads

  readRaw(session: string, range?: SeqRange): Promise<RawRecord[]> {
    return this.#read(async () => {
      const rows = await this.#db.query<{ readonly record: string }>("select record from abp_raw where session = $1 and seq between $2 and $3 order by seq", [
        session,
        range?.from ?? LOWEST,
        range?.to ?? HIGHEST,
      ]);
      return rows.rows.map((row) => decode<RawRecord>(row.record));
    });
  }

  readEvents(session: string, epoch: number, range?: SeqRange): Promise<EventEnvelope[]> {
    return this.#read(async () => {
      const rows = await this.#db.query<{ readonly envelope: string }>("select envelope from abp_events where session = $1 and epoch = $2 and seq between $3 and $4 order by seq", [
        session,
        epoch,
        range?.from ?? LOWEST,
        range?.to ?? HIGHEST,
      ]);
      return rows.rows.map((row) => decode<EventEnvelope>(row.envelope));
    });
  }

  readTerm(session: string, range?: SeqRange): Promise<TermEntry[]> {
    return this.#read(async () => {
      const rows = await this.#db.query<{ readonly entry: string; readonly bytes: unknown }>("select entry, bytes from abp_term where session = $1 and seq between $2 and $3 order by seq", [
        session,
        range?.from ?? LOWEST,
        range?.to ?? HIGHEST,
      ]);
      return rows.rows.map((row) => {
        const entry = decode<TermEntry>(row.entry);
        if (entry.kind !== "output" || row.bytes == null) return entry;
        return { ...entry, bytes: bytesOf(row.bytes) };
      });
    });
  }

  head(session: string): Promise<SessionHead> {
    return this.#read(async () => {
      const ends = await this.#ends(this.#db, session);
      const cursors: Record<string, FileCursor> = {};
      const rows = await this.#db.query<{ readonly path: string; readonly cursor: string }>("select path, cursor from abp_cursors where session = $1 order by path", [session]);
      for (const row of rows.rows) cursors[row.path] = decode<FileCursor>(row.cursor);
      return {
        raw_seq: ends.raw ?? 0,
        epoch: ends.epoch,
        event_seq: ends.events ?? 0,
        term_seq: ends.term ?? 0,
        cursors,
        ...(ends.decoder === undefined ? {} : { decoder: ends.decoder }),
      };
    });
  }

  readTurns(session: string, epoch: number, query: { before_pos?: number; limit: number }): Promise<TurnPage> {
    return this.#read(async () => {
      const newest = await this.#db.query<{ readonly turn: string }>(
        `select turn from abp_turns where session = $1 and epoch = $2 and ($3::bigint is null or pos < $3::bigint) order by pos desc, seq_id desc limit $4`,
        [session, epoch, query.before_pos ?? null, query.limit + 1],
      );
      const turns = newest.rows
        .slice(0, query.limit)
        .map((row) => decode<Turn>(row.turn))
        .reverse();
      const ids = turns.map((turn) => turn.id);
      const items = await this.#db.query<{ readonly item: string }>("select item from abp_items where session = $1 and epoch = $2 and turn = any($3) order by pos, seq_id", [session, epoch, ids]);
      const interactions = await this.#db.query<{ readonly interaction: string }>("select interaction from abp_interactions where session = $1 and epoch = $2 and turn = any($3) order by seq_id", [
        session,
        epoch,
        ids,
      ]);
      return {
        turns,
        items: items.rows.map((row) => decode<Item>(row.item)),
        interactions: interactions.rows.map((row) => decode<Interaction>(row.interaction)),
        has_more_before: newest.rows.length > turns.length,
      };
    });
  }

  /**
   * Pages the summary table newest `last_activity_at` first. The page token holds the time and id of the
   * last summary on the page, so a session whose activity moves while a client pages is not listed twice
   * by the token itself; a token that is a bare session id (another store's) is looked up.
   */
  listSummaries(query: SummaryQuery): Promise<SummaryPage> {
    return this.#read(async () => {
      const where: string[] = [];
      const params: SqlValue[] = [];
      const bind = (value: SqlValue): string => {
        params.push(value);
        return `$${params.length}`;
      };
      if (query.host !== undefined) where.push(`host = ${bind(query.host)}`);
      if (query.workspace !== undefined) where.push(`workspace = ${bind(query.workspace)}`);
      if (query.archived !== undefined) where.push(`archived = ${bind(query.archived)}`);
      const after = query.before === undefined ? undefined : await this.#pageToken(query.before);
      if (after !== undefined) {
        const at = bind(after.at);
        where.push(`(last_activity_at < ${at} or (last_activity_at = ${at} and session < ${bind(after.id)}))`);
      }
      const text = `select session, last_activity_at, summary from abp_summaries${where.length > 0 ? ` where ${where.join(" and ")}` : ""} order by last_activity_at desc, session desc limit ${bind(query.limit + 1)}`;
      const rows = await this.#db.query<{ readonly session: string; readonly last_activity_at: string; readonly summary: string }>(text, params);
      const page = rows.rows.slice(0, query.limit);
      const last = page.at(-1);
      return {
        summaries: page.map((row) => decode<SessionSummary>(row.summary)),
        ...(rows.rows.length > page.length && last !== undefined ? { next: JSON.stringify([last.last_activity_at, last.session]) } : {}),
      };
    });
  }

  // ---------------------------------------------------------------- for the hub

  /** Ids of the sessions with anything stored besides a summary. */
  async sessionIds(): Promise<string[]> {
    const rows = await this.#db.query<{ readonly session: string }>("select session from abp_sessions order by session");
    return rows.rows.map((row) => row.session);
  }

  /** Deletes everything stored about a session, summary included (what ABP's `forgetSession` leaves to the product). */
  async deleteSession(session: string): Promise<void> {
    await this.#db.transaction(async (tx) => {
      for (const table of SESSION_TABLES) await tx.query(`delete from ${table} where session = $1`, [session]);
    });
  }

  // ---------------------------------------------------------------- internals

  /** Take a place in session order before the pool can hand a later write a connection first. */
  #write(session: string, work: (tx: SqlRunner, state: SessionEpoch) => Promise<void>): Promise<void> {
    const run = () =>
      this.#db.transaction(async (tx) => {
        const { rows } = await tx.query<{ epoch: number }>(LOCK_SESSION, [session]);
        const state = rows[0];
        if (!state) throw new Error("could not lock the stored session");
        await work(tx, state);
      });
    const previous = this.#writes.get(session);
    const written = previous === undefined ? run() : previous.then(run, run);
    this.#writes.set(session, written);
    return written.finally(() => {
      if (this.#writes.get(session) === written) this.#writes.delete(session);
    });
  }

  /** A read: when the database cannot be reached, ABP's own error, so a loading session waits and tries again. */
  async #read<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (isUnreachable(error)) throw new StoreUnavailableError(error instanceof Error ? error.message : String(error));
      throw error;
    }
  }

  /** A projection write; a newer epoch becomes the current one. */
  async #put(tx: SqlRunner, session: string, state: SessionEpoch, epoch: number, upsert: () => Promise<unknown>): Promise<void> {
    if (epoch > state.epoch) {
      await this.#advance(tx, session, epoch);
      state.epoch = epoch;
    }
    await upsert();
  }

  /** Makes `epoch` the current one, without naming its decoder when it has none yet. */
  async #advance(tx: SqlRunner, session: string, epoch: number): Promise<void> {
    await tx.query("insert into abp_epochs (session, epoch, decoder) values ($1, $2, '') on conflict (session, epoch) do nothing", [session, epoch]);
    await tx.query("update abp_sessions set epoch = $2 where session = $1", [session, epoch]);
  }

  async #lastEvent(runner: SqlRunner, session: string, epoch: number): Promise<number | undefined> {
    const rows = await runner.query<{ readonly seq: string | null }>("select max(seq) as seq from abp_events where session = $1 and epoch = $2", [session, epoch]);
    return count(rows.rows[0]?.seq ?? null);
  }

  /** Where a session's streams end, as the database has them now. */
  async #ends(runner: SqlRunner, session: string): Promise<Ends> {
    const rows = await runner.query<EndsRow>(ENDS_SQL, [session]);
    const row = rows.rows[0];
    if (row === undefined) return { raw: undefined, term: undefined, epoch: 0, events: undefined, decoder: undefined };
    return {
      raw: count(row.raw),
      term: count(row.term),
      epoch: row.epoch,
      events: count(row.events),
      decoder: row.decoder === null || row.decoder === "" ? undefined : row.decoder,
    };
  }

  /** The position a page token names: its own, or the current one of the session it names. */
  async #pageToken(token: string): Promise<{ at: string; id: string } | undefined> {
    const value = parseToken(token);
    if (value !== undefined) return value;
    const rows = await this.#db.query<{ readonly last_activity_at: string }>("select last_activity_at from abp_summaries where session = $1", [token]);
    const row = rows.rows[0];
    return row === undefined ? undefined : { at: row.last_activity_at, id: token };
  }
}

/** This store's own page token: `[last_activity_at, session]`. */
function parseToken(token: string): { at: string; id: string } | undefined {
  let value: unknown;
  try {
    value = JSON.parse(token);
  } catch {
    return undefined;
  }
  if (!Array.isArray(value) || value.length !== 2) return undefined;
  const [at, id] = value;
  return typeof at === "string" && typeof id === "string" ? { at, id } : undefined;
}
