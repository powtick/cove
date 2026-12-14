import type { FileCursor, SeqRange, SessionHead, Store, StoreWrite, SummaryPage, SummaryQuery, TurnPage } from "@agent-bridge/bridge";
import type { EventEnvelope, Interaction, Item, RawRecord, SessionSummary, Turn } from "@agent-bridge/protocol";
import type { TermEntry } from "@agent-bridge/raw";

import { type SqliteDatabase, type SqliteStatement, type SqlValue, transaction } from "./driver.js";
import { migrate } from "./schema.js";

/** Options of a {@link SqliteStore}. */
export interface SqliteStoreOptions {
  /**
   * Set the connection up the way the store works best: write-ahead logging,
   * `synchronous = NORMAL` (every append survives the process; a crash of
   * the machine itself may lose the last ones) and a busy timeout of 5 s.
   * Default true; false keeps the product's own settings.
   */
  readonly pragmas?: boolean;
}

/** Where a session's streams end, as far as this store wrote them. */
interface Ends {
  raw: number | undefined;
  term: number | undefined;
  /** The current epoch (0 when none began). */
  epoch: number;
  /** The last event of the current epoch. */
  events: number | undefined;
}

/** Bounds of an open range end. */
const LOWEST = Number.MIN_SAFE_INTEGER;
const HIGHEST = Number.MAX_SAFE_INTEGER;

/** An integer column (a driver set up to return bigints gives those). */
const int = (value: unknown): number | undefined => (value === null || value === undefined ? undefined : Number(value));

const bytesOf = (value: unknown): Uint8Array => (value instanceof Uint8Array ? value : new Uint8Array(value as ArrayBuffer));

const parse = <T>(text: unknown): T => JSON.parse(String(text)) as T;

/**
 * A {@link Store} on SQLite. The logic is all here (tables, migrations,
 * queries, transactions); the database connection is passed in, so
 * `node:sqlite` and `bun:sqlite` both work:
 *
 * ```ts
 * import { DatabaseSync } from "node:sqlite";
 * const store = new SqliteStore(new DatabaseSync("/path/to/abp.db"));
 * ```
 *
 * The constructor creates or migrates the tables (all named `abp_…`).
 * Values are stored as JSON, read back verbatim; terminal output bytes are
 * stored as blobs. Appends are checked against the streams' ends, which the
 * store reads once per session and then keeps: one store (one process)
 * writes a database at a time.
 */
export class SqliteStore implements Store {
  readonly db: SqliteDatabase;
  readonly #statements = new Map<string, SqliteStatement>();
  readonly #ends = new Map<string, Ends>();
  /** Transactions open now (a batch holds one, the writes in it run inside). */
  #depth = 0;

  constructor(db: SqliteDatabase, options: SqliteStoreOptions = {}) {
    this.db = db;
    if (options.pragmas !== false) db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;");
    migrate(db);
  }

  // ---------------------------------------------------------------- writes

  appendRaw(session: string, record: RawRecord): Promise<void> {
    return this.#write(session, (ends) => this.#appendRaw(session, ends, record));
  }

  appendTerm(session: string, entry: TermEntry): Promise<void> {
    return this.#write(session, (ends) => this.#appendTerm(session, ends, entry));
  }

  appendEvent(session: string, envelope: EventEnvelope): Promise<void> {
    return this.#write(session, (ends) => this.#appendEvent(session, ends, envelope));
  }

  beginEpoch(session: string, epoch: number, decoder: string): Promise<void> {
    return this.#write(session, (ends) => this.#beginEpoch(session, ends, epoch, decoder));
  }

  writeCursor(session: string, path: string, cursor: FileCursor): Promise<void> {
    return this.#write(session, () => this.#writeCursor(session, path, cursor));
  }

  putTurn(session: string, epoch: number, turn: Turn): Promise<void> {
    return this.#write(session, (ends) => this.#putTurn(session, ends, epoch, turn));
  }

  putItem(session: string, epoch: number, item: Item): Promise<void> {
    return this.#write(session, (ends) => this.#putItem(session, ends, epoch, item));
  }

  putInteraction(session: string, epoch: number, interaction: Interaction): Promise<void> {
    return this.#write(session, (ends) => this.#putInteraction(session, ends, epoch, interaction));
  }

  /** Several writes of a session in one transaction: all of them, in order, or none. */
  writeBatch(session: string, writes: readonly StoreWrite[]): Promise<void> {
    return this.#write(session, (ends) =>
      this.#transaction(() => {
        for (const write of writes) {
          if (write.session !== session) throw new Error(`a write of session ${write.session} in a batch of ${session}`);
          // The store's own rule for each, thrown synchronously so one failing write rolls back the batch.
          this.#writeOne(session, ends, write);
        }
      }),
    );
  }

  /** One write of a batch, checked as its own method checks it. */
  #writeOne(session: string, ends: Ends, write: StoreWrite): void {
    switch (write.type) {
      case "store_raw":
        return this.#appendRaw(session, ends, write.record);
      case "store_event":
        return this.#appendEvent(session, ends, write.envelope);
      case "store_term":
        return this.#appendTerm(session, ends, write.entry);
      case "begin_epoch":
        return this.#beginEpoch(session, ends, write.epoch, write.decoder);
      case "store_cursor":
        return this.#writeCursor(session, write.path, write.cursor);
      case "store_turn":
        return this.#putTurn(session, ends, write.epoch, write.turn);
      case "store_item":
        return this.#putItem(session, ends, write.epoch, write.item);
      case "store_interaction":
        return this.#putInteraction(session, ends, write.epoch, write.interaction);
    }
  }

  putSummary(summary: SessionSummary): Promise<void> {
    return this.#run(() => {
      this.#q(
        "INSERT INTO abp_summaries (session, host, workspace, archived, last_activity_at, summary) VALUES (?1, ?2, ?3, ?4, ?5, ?6) " +
          "ON CONFLICT (session) DO UPDATE SET host = excluded.host, workspace = excluded.workspace, archived = excluded.archived, last_activity_at = excluded.last_activity_at, summary = excluded.summary",
      ).run(summary.id, summary.host?.id ?? null, summary.workspace?.id ?? null, summary.archived_at === undefined ? 0 : 1, summary.last_activity_at, JSON.stringify(summary));
    });
  }

  #appendRaw(session: string, ends: Ends, record: RawRecord): void {
    if (ends.raw !== undefined && record.seq <= ends.raw) throw new Error(`raw record seq ${record.seq} does not follow ${ends.raw}`);
    this.#q("INSERT INTO abp_raw (session, seq, record) VALUES (?1, ?2, ?3)").run(session, record.seq, JSON.stringify(record));
    ends.raw = record.seq;
  }

  #appendTerm(session: string, ends: Ends, entry: TermEntry): void {
    if (ends.term !== undefined && entry.seq <= ends.term) throw new Error(`terminal entry seq ${entry.seq} does not follow ${ends.term}`);
    const { bytes, ...rest } = entry as TermEntry & { bytes?: Uint8Array };
    this.#q("INSERT INTO abp_term (session, seq, entry, bytes) VALUES (?1, ?2, ?3, ?4)").run(session, entry.seq, JSON.stringify(rest), bytes ?? null);
    ends.term = entry.seq;
  }

  #appendEvent(session: string, ends: Ends, envelope: EventEnvelope): void {
    const { epoch, seq } = envelope;
    if (epoch < ends.epoch) throw new Error(`epoch ${epoch} is older than the current one`);
    const last = epoch === ends.epoch ? ends.events : this.#lastEvent(session, epoch);
    if (last !== undefined && seq <= last) throw new Error(`event seq ${seq} does not follow ${last}`);
    const insert = () => this.#q("INSERT INTO abp_events (session, epoch, seq, envelope) VALUES (?1, ?2, ?3, ?4)").run(session, epoch, seq, JSON.stringify(envelope));
    if (epoch > ends.epoch)
      this.#transaction(() => {
        this.#advance(session, epoch);
        insert();
      });
    else insert();
    ends.epoch = epoch;
    ends.events = seq;
  }

  #beginEpoch(session: string, ends: Ends, epoch: number, decoder: string): void {
    if (epoch <= ends.epoch && this.#lastEvent(session, epoch) !== undefined) throw new Error(`epoch ${epoch} already has events`);
    this.#transaction(() => {
      // The epoch starts empty, and epochs before the previous one may go.
      for (const table of ["abp_events", "abp_turns", "abp_items", "abp_interactions", "abp_epochs"]) {
        this.#q(`DELETE FROM ${table} WHERE session = ?1 AND (epoch = ?2 OR epoch < ?2 - 1)`).run(session, epoch);
      }
      this.#q("INSERT INTO abp_epochs (session, epoch, decoder) VALUES (?1, ?2, ?3)").run(session, epoch, decoder);
      this.#q("UPDATE abp_sessions SET epoch = ?2 WHERE session = ?1").run(session, epoch);
    });
    ends.epoch = epoch;
    ends.events = undefined;
  }

  #writeCursor(session: string, path: string, cursor: FileCursor): void {
    this.#q("INSERT INTO abp_cursors (session, path, cursor) VALUES (?1, ?2, ?3) ON CONFLICT (session, path) DO UPDATE SET cursor = excluded.cursor").run(session, path, JSON.stringify(cursor));
  }

  #putTurn(session: string, ends: Ends, epoch: number, turn: Turn): void {
    this.#put(session, ends, epoch, () =>
      this.#q("INSERT INTO abp_turns (session, epoch, id, pos, turn) VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT (session, epoch, id) DO UPDATE SET pos = excluded.pos, turn = excluded.turn").run(
        session,
        epoch,
        turn.id,
        turn.pos,
        JSON.stringify(turn),
      ),
    );
  }

  #putItem(session: string, ends: Ends, epoch: number, item: Item): void {
    this.#put(session, ends, epoch, () =>
      this.#q(
        "INSERT INTO abp_items (session, epoch, id, turn, pos, item) VALUES (?1, ?2, ?3, ?4, ?5, ?6) ON CONFLICT (session, epoch, id) DO UPDATE SET turn = excluded.turn, pos = excluded.pos, item = excluded.item",
      ).run(session, epoch, item.id, item.turn, item.pos, JSON.stringify(item)),
    );
  }

  #putInteraction(session: string, ends: Ends, epoch: number, interaction: Interaction): void {
    this.#put(session, ends, epoch, () =>
      this.#q(
        "INSERT INTO abp_interactions (session, epoch, id, turn, interaction) VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT (session, epoch, id) DO UPDATE SET turn = excluded.turn, interaction = excluded.interaction",
      ).run(session, epoch, interaction.id, (interaction.turn as string | undefined) ?? null, JSON.stringify(interaction)),
    );
  }

  // ---------------------------------------------------------------- reads

  readRaw(session: string, range?: SeqRange): Promise<RawRecord[]> {
    return this.#run(() =>
      this.#q("SELECT record FROM abp_raw WHERE session = ?1 AND seq BETWEEN ?2 AND ?3 ORDER BY seq")
        .all(session, range?.from ?? LOWEST, range?.to ?? HIGHEST)
        .map((row) => parse<RawRecord>((row as { record: unknown }).record)),
    );
  }

  readEvents(session: string, epoch: number, range?: SeqRange): Promise<EventEnvelope[]> {
    return this.#run(() =>
      this.#q("SELECT envelope FROM abp_events WHERE session = ?1 AND epoch = ?2 AND seq BETWEEN ?3 AND ?4 ORDER BY seq")
        .all(session, epoch, range?.from ?? LOWEST, range?.to ?? HIGHEST)
        .map((row) => parse<EventEnvelope>((row as { envelope: unknown }).envelope)),
    );
  }

  readTerm(session: string, range?: SeqRange): Promise<TermEntry[]> {
    return this.#run(() =>
      this.#q("SELECT entry, bytes FROM abp_term WHERE session = ?1 AND seq BETWEEN ?2 AND ?3 ORDER BY seq")
        .all(session, range?.from ?? LOWEST, range?.to ?? HIGHEST)
        .map((row) => {
          const { entry, bytes } = row as { entry: unknown; bytes: unknown };
          const value = parse<Record<string, unknown>>(entry);
          return (bytes === null || bytes === undefined ? value : { ...value, bytes: bytesOf(bytes) }) as TermEntry;
        }),
    );
  }

  head(session: string): Promise<SessionHead> {
    return this.#run(() => {
      const { epoch, raw, term, events, decoder } = this.#endsRow(session);
      const cursors: Record<string, FileCursor> = {};
      for (const c of this.#q("SELECT path, cursor FROM abp_cursors WHERE session = ?1 ORDER BY path").all(session) as { path: string; cursor: unknown }[]) {
        cursors[c.path] = parse<FileCursor>(c.cursor);
      }
      return {
        raw_seq: raw ?? 0,
        epoch,
        event_seq: events ?? 0,
        term_seq: term ?? 0,
        cursors,
        ...(decoder === undefined ? {} : { decoder }),
      };
    });
  }

  readTurns(session: string, epoch: number, query: { before_pos?: number; limit: number }): Promise<TurnPage> {
    return this.#run(() => {
      const newest = (
        query.before_pos === undefined
          ? this.#q("SELECT turn FROM abp_turns WHERE session = ?1 AND epoch = ?2 ORDER BY pos DESC, rowid DESC LIMIT ?3").all(session, epoch, query.limit + 1)
          : this.#q("SELECT turn FROM abp_turns WHERE session = ?1 AND epoch = ?2 AND pos < ?3 ORDER BY pos DESC, rowid DESC LIMIT ?4").all(session, epoch, query.before_pos, query.limit + 1)
      ).map((row) => parse<Turn>((row as { turn: unknown }).turn));
      const turns = newest.slice(0, query.limit).reverse();
      const ids = JSON.stringify(turns.map((t) => t.id));
      const items = this.#q("SELECT item FROM abp_items WHERE session = ?1 AND epoch = ?2 AND turn IN (SELECT value FROM json_each(?3)) ORDER BY pos, rowid")
        .all(session, epoch, ids)
        .map((row) => parse<Item>((row as { item: unknown }).item));
      const interactions = this.#q("SELECT interaction FROM abp_interactions WHERE session = ?1 AND epoch = ?2 AND turn IN (SELECT value FROM json_each(?3)) ORDER BY rowid")
        .all(session, epoch, ids)
        .map((row) => parse<Interaction>((row as { interaction: unknown }).interaction));
      return { turns, items, interactions, has_more_before: newest.length > turns.length };
    });
  }

  /**
   * Pages the summary table newest `last_activity_at` first. The page token
   * holds the time and id of the last summary on the page, so a session
   * whose activity moves while a client pages is neither skipped twice nor
   * listed twice by the token itself; a token that is a bare session id
   * (another store's) is looked up.
   */
  listSummaries(query: SummaryQuery): Promise<SummaryPage> {
    return this.#run(() => {
      const where: string[] = [];
      const params: SqlValue[] = [];
      const bind = (value: SqlValue): string => {
        params.push(value);
        return `?${params.length}`;
      };
      if (query.host !== undefined) where.push(`host = ${bind(query.host)}`);
      if (query.workspace !== undefined) where.push(`workspace = ${bind(query.workspace)}`);
      if (query.archived !== undefined) where.push(`archived = ${bind(query.archived ? 1 : 0)}`);
      const after = query.before === undefined ? undefined : this.#pageToken(query.before);
      if (after) {
        const at = bind(after.at);
        where.push(`(last_activity_at < ${at} OR (last_activity_at = ${at} AND session < ${bind(after.id)}))`);
      }
      const sql = `SELECT session, last_activity_at, summary FROM abp_summaries${where.length > 0 ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY last_activity_at DESC, session DESC LIMIT ${bind(query.limit + 1)}`;
      const rows = this.#q(sql).all(...params) as { session: string; last_activity_at: string; summary: unknown }[];
      const page = rows.slice(0, query.limit);
      const last = page.at(-1);
      return {
        summaries: page.map((row) => parse<SessionSummary>(row.summary)),
        ...(rows.length > page.length && last ? { next: JSON.stringify([last.last_activity_at, last.session]) } : {}),
      };
    });
  }

  // ---------------------------------------------------------------- for the product

  /** Ids of the sessions with anything stored besides a summary. */
  sessions(): string[] {
    return (this.#q("SELECT session FROM abp_sessions ORDER BY session").all() as { session: string }[]).map((row) => row.session);
  }

  /**
   * Deletes everything stored about a session, summary included (the
   * product's own feature: tell the bridge with `forgetSession`).
   */
  deleteSession(session: string): Promise<void> {
    return this.#run(() => {
      this.#ends.delete(session);
      this.#transaction(() => {
        for (const table of ["abp_raw", "abp_term", "abp_events", "abp_epochs", "abp_cursors", "abp_turns", "abp_items", "abp_interactions", "abp_summaries", "abp_sessions"]) {
          this.#q(`DELETE FROM ${table} WHERE session = ?1`).run(session);
        }
      });
    });
  }

  // ---------------------------------------------------------------- internals

  /** A prepared statement, compiled once. */
  #q(sql: string): SqliteStatement {
    let statement = this.#statements.get(sql);
    if (!statement) {
      statement = this.db.prepare(sql);
      this.#statements.set(sql, statement);
    }
    return statement;
  }

  /** Runs synchronous work as a store call: its value, or a rejection with what it threw. */
  #run<T>(work: () => T): Promise<T> {
    try {
      return Promise.resolve(work());
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
  }

  /** A write of a session's streams. When it fails, what the store keeps in mind about the session is read again next time. */
  #write(session: string, work: (ends: Ends) => void): Promise<void> {
    return this.#run(() => {
      try {
        work(this.#endsOf(session));
      } catch (error) {
        this.#ends.delete(session);
        throw error;
      }
    });
  }

  /** A projection write; a newer epoch becomes the current one. */
  #put(session: string, ends: Ends, epoch: number, upsert: () => void): void {
    if (epoch <= ends.epoch) return upsert();
    this.#transaction(() => {
      this.#advance(session, epoch);
      upsert();
    });
    ends.epoch = epoch;
    ends.events = this.#lastEvent(session, epoch);
  }

  /** A transaction; inside another one (a batch), part of it. */
  #transaction<T>(work: () => T): T {
    if (this.#depth > 0) return work();
    this.#depth++;
    try {
      return transaction(this.db, work);
    } finally {
      this.#depth--;
    }
  }

  /** Makes `epoch` the current one (inside a transaction), without naming its decoder when it has none yet. */
  #advance(session: string, epoch: number): void {
    this.#q("INSERT OR IGNORE INTO abp_epochs (session, epoch, decoder) VALUES (?1, ?2, '')").run(session, epoch);
    this.#q("UPDATE abp_sessions SET epoch = ?2 WHERE session = ?1").run(session, epoch);
  }

  #lastEvent(session: string, epoch: number): number | undefined {
    return int((this.#q("SELECT max(seq) AS seq FROM abp_events WHERE session = ?1 AND epoch = ?2").all(session, epoch)[0] as { seq: unknown } | undefined)?.seq);
  }

  /** Where a session's streams end; the first time, read from the database (and the session noted as stored). */
  #endsOf(session: string): Ends {
    let ends = this.#ends.get(session);
    if (ends) return ends;
    this.#q("INSERT OR IGNORE INTO abp_sessions (session, epoch) VALUES (?1, 0)").run(session);
    const { epoch, raw, term, events } = this.#endsRow(session);
    ends = { raw, term, epoch, events };
    this.#ends.set(session, ends);
    return ends;
  }

  /** Where a session's streams end, read from the database, with the decoder of its current epoch. */
  #endsRow(session: string): { epoch: number; raw: number | undefined; term: number | undefined; events: number | undefined; decoder: string | undefined } {
    const row = this.#q(
      "SELECT s.epoch AS epoch, e.decoder AS decoder, " +
        "(SELECT max(seq) FROM abp_raw WHERE session = ?1) AS raw, " +
        "(SELECT max(seq) FROM abp_term WHERE session = ?1) AS term, " +
        "(SELECT max(seq) FROM abp_events WHERE session = ?1 AND epoch = s.epoch) AS events " +
        "FROM (SELECT ?1 AS session) AS q LEFT JOIN abp_sessions AS s ON s.session = q.session LEFT JOIN abp_epochs AS e ON e.session = s.session AND e.epoch = s.epoch",
    ).all(session)[0] as { epoch: unknown; decoder: unknown; raw: unknown; term: unknown; events: unknown };
    const decoder = typeof row.decoder === "string" && row.decoder !== "" ? row.decoder : undefined;
    return { epoch: int(row.epoch) ?? 0, raw: int(row.raw), term: int(row.term), events: int(row.events), decoder };
  }

  /** The position a page token names: its own, or the current one of the session it names. */
  #pageToken(token: string): { at: string; id: string } | undefined {
    try {
      const value: unknown = JSON.parse(token);
      if (Array.isArray(value) && value.length === 2 && typeof value[0] === "string" && typeof value[1] === "string") return { at: value[0], id: value[1] };
    } catch {
      // Not one of this store's tokens.
    }
    const row = this.#q("SELECT last_activity_at FROM abp_summaries WHERE session = ?1").all(token)[0] as { last_activity_at: string } | undefined;
    return row ? { at: row.last_activity_at, id: token } : undefined;
  }
}
