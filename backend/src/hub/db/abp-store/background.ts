// Read only the current epoch's projection. All payloads were checked on entry to the hosted store.
import { type EventEnvelope, type Item, SessionStateSchema, type SessionSummary } from "@agent-bridge/protocol";
import type { SqlRunner } from "../../../platform/db.js";
import { IDS, idList, int, text } from "../repos/row.js";

export async function sessionsWaiting(db: SqlRunner, sessions: string[]): Promise<Set<string>> {
  if (!sessions.length) return new Set();
  const { rows } = await db.query(
    `select distinct i.session from abp_interactions i join abp_sessions s using (session,epoch)
     where i.session in ${IDS} and abp_projection(i.interaction)->>'state'='pending' and abp_projection(i.interaction)#>>'{subagent,id}' is not null`,
    [idList(sessions)],
  );
  return new Set(rows.map((r) => text(r, "session")));
}

export async function hostedState(db: SqlRunner, session: string) {
  const { rows } = await db.query("select summary, coalesce(epoch,0) as epoch from abp_summaries left join abp_sessions using (session) where session=$1", [session]);
  const row = rows[0];
  if (!row) return undefined;
  const summary: SessionSummary = JSON.parse(text(row, "summary"));
  return { state: summary.state, epoch: int(row, "epoch") };
}

export async function hostedItem(db: SqlRunner, session: string, epoch: number, id: string): Promise<Item | undefined> {
  const { rows } = await db.query("select item from abp_items where session=$1 and epoch=$2 and id=$3", [session, epoch, id]);
  return rows[0] && JSON.parse(text(rows[0], "item"));
}

export async function monitorItems(db: SqlRunner, { session, task }: { session: string; task: string }, epoch: number, before: readonly number[], limit: number) {
  const { rows } = await db.query(
    `select item, seq_id from abp_items where session=$1 and epoch=$2
     and abp_projection(item)#>>'{body,type}'='background_event' and abp_projection(item)#>>'{body,kind}'='monitor'
     and abp_projection(item)#>>'{body,task}'=$3 and abp_projection(item)#>>'{body,seq}' is not null
     and (pos,seq_id)<($4,$5) order by pos desc,seq_id desc limit $6`,
    [session, epoch, task, before[0] ?? Number.MAX_SAFE_INTEGER, before[1] ?? Number.MAX_SAFE_INTEGER, limit],
  );
  return rows.map((row) => {
    const item: Item = JSON.parse(text(row, "item"));
    return { item, key: [item.pos, int(row, "seq_id")] };
  });
}

/** An interaction does not include the ancestor chain. Recover it at the page boundary, even after a restart.
 * Summaries are coalesced and can be ahead of or behind this occurrence. */
export async function priorBackground(db: SqlRunner, session: string, epoch: number, before: number) {
  const { rows } = await db.query(
    `select
       (select (abp_projection(envelope)#>'{event,patch,state}')::text from abp_events where session=$1 and epoch=$2 and seq<$3
        and abp_projection(envelope)#>'{event,patch,state}' is not null order by seq desc limit 1) as state,
       (select abp_projection(envelope)#>>'{event,patch,capabilities,interaction.permission@1,subagent_source}' from abp_events where session=$1 and epoch=$2 and seq<$3
        and abp_projection(envelope)#>'{event,patch,capabilities}' is not null order by seq desc limit 1) as source`,
    [session, epoch, before],
  );
  const row = rows[0];
  // Unknown event types are retained by ABP, including ones with an unrelated patch.
  const state = row?.state ? SessionStateSchema.safeParse(JSON.parse(text(row, "state"))).data : undefined;
  return { state, screenOnly: row?.source === "screen_only" };
}

/** What a page with cards needs to know from before it. */
export function priorToPage(db: SqlRunner, session: string, epoch: number, events: readonly EventEnvelope[]) {
  const first = events[0]?.seq ?? 1;
  const withCards = events.some((e) => e.event.type === "interaction_opened" || e.event.type === "interaction_updated");
  return withCards && first > 1 ? priorBackground(db, session, epoch, first) : Promise.resolve(undefined);
}
