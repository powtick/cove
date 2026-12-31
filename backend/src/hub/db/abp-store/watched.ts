import type { StoreWrite } from "@agent-bridge/bridge";
import { type EventEnvelope, isJsonObject, type SessionSummary } from "@agent-bridge/protocol";
import { ADOPTED_ORIGIN, COVE_EXT } from "../../../ops/types/session.js";
import type { SqlDatabase } from "../../../platform/db.js";
import { missingCreate, recordStarted, type StartDeps } from "../../sessions/started.js";
import { recordWakes } from "../../sessions/wakes.js";
import { insertAdoptedSession } from "../repos/session-writes.js";
import { PostgresAbpStore } from "./store.js";

/** Only committed writes are published. A consumer may read the same page again after a restart. */
export class WatchedStore extends PostgresAbpStore {
  constructor(
    private readonly db: SqlDatabase,
    private readonly summaryChanged: (s: SessionSummary) => void,
    private readonly eventsChanged: (s: string, events: readonly EventEnvelope[]) => void,
    private readonly starts: StartDeps,
    private readonly hostOf: (id: string) => string | undefined,
  ) {
    super(db, (tx, session, writes) => recordWakes(tx, starts, session, writes));
  }

  override async putSummary(summary: SessionSummary) {
    const stamp = summary.ext?.[COVE_EXT];
    if (summary.origin?.kind === "external" && isJsonObject(stamp) && stamp.origin === ADOPTED_ORIGIN) {
      const host = this.hostOf(summary.id);
      if (!host || summary.host?.id !== host) throw new Error("external session host mismatch");
      await this.db.transaction(async (tx) => {
        await insertAdoptedSession(tx, { id: summary.id, host, worktree_id: summary.workspace?.worktree?.id, subdir: summary.workspace?.subdir, at: summary.created_at });
        await this.writeSummary(tx, summary);
      });
    } else {
      const missing = await missingCreate(this.db, this.starts, summary, this.hostOf(summary.id));
      if (missing) {
        await this.db.transaction(async (tx) => {
          await recordStarted(tx, this.starts, missing);
          await this.writeSummary(tx, summary);
        });
        this.starts.launches.remove(missing.stamp.launch);
        if (missing.stamp.delegation?.input) this.starts.wakeJobs?.();
        if (missing.stamp.topic) this.starts.topicStarted?.(missing.stamp.topic);
      } else await super.putSummary(summary);
    }
    this.summaryChanged(summary);
  }
  override async appendEvent(session: string, envelope: EventEnvelope) {
    await super.appendEvent(session, envelope);
    this.eventsChanged(session, [envelope]);
  }
  override async writeBatch(session: string, writes: readonly StoreWrite[]) {
    await super.writeBatch(session, writes);
    const events = writes.flatMap((w) => (w.type === "store_event" ? [w.envelope] : []));
    if (events.length) this.eventsChanged(session, events);
  }
  async eventPage(session: string, epoch: number, after: number, through: number, limit: number): Promise<EventEnvelope[]> {
    const { rows } = await this.db.query<{ envelope: string }>("select envelope from abp_events where session=$1 and epoch=$2 and seq>$3 and seq<=$4 order by seq limit $5", [
      session,
      epoch,
      after,
      through,
      limit,
    ]);
    return rows.map((r) => JSON.parse(r.envelope));
  }
}
