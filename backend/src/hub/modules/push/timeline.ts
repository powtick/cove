import type { EventEnvelope } from "@agent-bridge/protocol";
import type { SqlDatabase } from "../../../platform/db.js";
import { PAGE_MAX_LIMIT } from "../../../shared/constants.js";
import { int, text } from "../../db/repos/row.js";
import { pageNotices } from "./background.js";
import type { PushCoordinator } from "./coordinator.js";

interface Timeline {
  head(session: string): Promise<{ epoch: number; event_seq: number }>;
  eventPage(session: string, epoch: number, after: number, through: number, limit: number): Promise<EventEnvelope[]>;
}

/** The ABP write and the business transaction are independent. A durable cursor closes the crash window between them. */
export class PushTimeline {
  readonly #pending = new Set<string>();
  readonly #unregistered = new Set<string>();
  readonly #failed = new Set<string>();
  #work = Promise.resolve();
  constructor(
    private readonly db: SqlDatabase,
    private readonly timeline: Timeline,
    private readonly push: PushCoordinator | undefined,
    private readonly onFailure: (session: string) => void,
    private readonly domain: string,
  ) {}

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

  available(sessions: readonly string[]): void {
    for (const s of sessions) if (this.#unregistered.delete(s)) this.written(s);
  }

  retry(): void {
    for (const s of this.#failed) this.written(s);
  }
  idle(): Promise<void> {
    return this.#work;
  }

  async recover(now: Date): Promise<void> {
    if (!this.push)
      await this.db.transaction(async (tx) => {
        await tx.query("update notifications set state='withdrawn',withdrawn_at=$1,updated_at=$1 where state='posted'", [now.toISOString()]);
        await tx.query("delete from jobs where kind in ('push_send','push_withdraw','push_escalate','cleanup_notifications')");
      });
    let after = "";
    for (;;) {
      const { rows } = await this.db.query(
        `select s.id from sessions s where s.id>$1 and s.purpose is null and exists
        (select 1 from abp_events e where e.session=s.id and (e.epoch,e.seq)>(s.notify_epoch,s.notify_seq)) order by s.id limit $2`,
        [after, PAGE_MAX_LIMIT],
      );
      for (const r of rows) await this.#read(text(r, "id"));
      const last = rows.at(-1);
      if (!last || rows.length < PAGE_MAX_LIMIT) return;
      after = text(last, "id");
    }
  }

  async #read(session: string): Promise<void> {
    const cursor = (await this.db.query("select notify_epoch,notify_seq,purpose,exists (select 1 from abp_summaries where session=$1) as summarized from sessions where id=$1", [session])).rows[0];
    if (!cursor || (this.push && !cursor.summarized)) {
      this.#unregistered.add(session);
      return;
    }
    if (cursor.purpose !== null) return;
    const head = await this.timeline.head(session);
    let seq = int(cursor, "notify_epoch") === head.epoch ? int(cursor, "notify_seq") : 0;
    if (head.event_seq <= seq) return;
    while (seq < head.event_seq) {
      const events = await this.timeline.eventPage(session, head.epoch, seq, head.event_seq, PAGE_MAX_LIMIT);
      seq = events.length === PAGE_MAX_LIMIT ? (events.at(-1)?.seq ?? head.event_seq) : head.event_seq;
      if (this.push) await this.push.page(session, head.epoch, seq, events);
      else await this.#skip(session, head.epoch, seq, events);
    }
  }

  async #skip(session: string, epoch: number, seq: number, events: EventEnvelope[]) {
    const keys = pageNotices(this.domain, events)
      .filter((n) => !n.closed || n.kind !== "error")
      .map((n) => n.key);
    await this.db.transaction(async (tx) => {
      await tx.query("update sessions set notify_epoch=$2,notify_seq=$3 where id=$1", [session, epoch, seq]);
      if (keys.length)
        await tx.query(
          `insert into notification_receipts(key,session_id) select value,$1 from jsonb_array_elements_text($2::text::jsonb)
         order by value on conflict do nothing`,
          [session, JSON.stringify(keys)],
        );
    });
  }
}
