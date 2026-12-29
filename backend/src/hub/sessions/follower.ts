// Reads every session's committed events in order, page by page, for one reader. The write of the events and what the
// reader makes of them are separate transactions: a cursor in the session's row closes the window between them, so a
// hub that stopped in it goes on where it was. Each reader has a cursor of its own, and one that fails holds up nobody else.
import type { EventEnvelope } from "@agent-bridge/protocol";

import type { SqlDatabase } from "../../platform/db.js";
import { PAGE_MAX_LIMIT } from "../../shared/constants.js";
import { int, text } from "../db/repos/row.js";

export interface SessionTimeline {
  head(session: string): Promise<{ epoch: number; event_seq: number }>;
  eventPage(session: string, epoch: number, after: number, through: number, limit: number): Promise<EventEnvelope[]>;
}

/** Whose cursor it is: the columns `<reader>_epoch` and `<reader>_seq` of `sessions`. */
export type ReaderName = "notify" | "inbox";

export interface SessionReader {
  readonly name: ReaderName;
  /** Whether it needs the session's title and device, and so waits for its first summary. */
  readonly waitsForSummary: boolean;
  /** Takes one page in, and moves the cursor to `seq` in the same transaction. */
  page(session: string, epoch: number, seq: number, events: EventEnvelope[]): Promise<void>;
}

export class SessionFollower {
  readonly #pending = new Set<string>();
  readonly #unregistered = new Set<string>();
  readonly #failed = new Set<string>();
  #work = Promise.resolve();

  constructor(
    private readonly db: SqlDatabase,
    private readonly timeline: SessionTimeline,
    private readonly reader: SessionReader,
    private readonly onFailure: (session: string) => void,
  ) {}

  /** The session has events to read. */
  written(session: string): void {
    if (this.#pending.has(session)) return;
    this.#pending.add(session);
    this.#work = this.#work
      .then(async () => {
        this.#pending.delete(session);
        await this.#read(session);
        this.#failed.delete(session);
      })
      .catch(() => {
        this.#failed.add(session);
        this.onFailure(session);
      });
  }

  /** These sessions are listed now. */
  available(sessions: readonly string[]): void {
    for (const s of sessions) if (this.#unregistered.delete(s)) this.written(s);
  }

  retry(): void {
    for (const s of this.#failed) this.written(s);
  }

  idle(): Promise<void> {
    return this.#work;
  }

  /** Reads what was written while nobody read, before the hub takes anything new. */
  async recover(): Promise<void> {
    const { name } = this.reader;
    let after = "";
    for (;;) {
      const { rows } = await this.db.query(
        `select s.id from sessions s where s.id>$1 and s.purpose is null and exists
        (select 1 from abp_events e where e.session=s.id and (e.epoch,e.seq)>(s.${name}_epoch,s.${name}_seq)) order by s.id limit $2`,
        [after, PAGE_MAX_LIMIT],
      );
      for (const r of rows) await this.#read(text(r, "id"));
      const last = rows.at(-1);
      if (!last || rows.length < PAGE_MAX_LIMIT) return;
      after = text(last, "id");
    }
  }

  async #read(session: string): Promise<void> {
    const { name, waitsForSummary } = this.reader;
    const { rows } = await this.db.query(`select ${name}_epoch as epoch,${name}_seq as seq,purpose,exists (select 1 from abp_summaries where session=$1) as summarized from sessions where id=$1`, [
      session,
    ]);
    const cursor = rows[0];
    if (!cursor || (waitsForSummary && !cursor.summarized)) {
      this.#unregistered.add(session);
      return;
    }
    if (cursor.purpose !== null) return;
    const head = await this.timeline.head(session);
    let seq = int(cursor, "epoch") === head.epoch ? int(cursor, "seq") : 0;
    while (seq < head.event_seq) {
      const events = await this.timeline.eventPage(session, head.epoch, seq, head.event_seq, PAGE_MAX_LIMIT);
      seq = events.length === PAGE_MAX_LIMIT ? (events.at(-1)?.seq ?? head.event_seq) : head.event_seq;
      await this.reader.page(session, head.epoch, seq, events);
    }
  }
}
