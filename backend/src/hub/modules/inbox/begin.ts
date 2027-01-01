// Where the inbox begins (docs/architecture/inbox.md §3): with what waits right now. What happened before is history.
import type { EventEnvelope, Interaction, Item } from "@agent-bridge/protocol";

import type { SqlDatabase, SqlRunner } from "../../../platform/db.js";
import { priorBackground } from "../../db/abp-store/background.js";
import { closeSeenEnds } from "../../db/repos/inbox.js";
import { int, iso, text } from "../../db/repos/row.js";
import { noticesInOrder } from "../../notices/page.js";
import { answerTo, type Step, stepsOf } from "./fold.js";
import { type Inbox, messageSentAt } from "./service.js";

/** Before the hub takes anything new: fills in the sessions the inbox has not read yet, and puts its cursor at their end. */
export async function beginInbox(db: SqlDatabase, inbox: Inbox, domain: string, now: Date): Promise<void> {
  const { rows } = await db.query(
    "select s.id, a.epoch from sessions s join abp_sessions a on a.session = s.id where s.inbox_epoch is null and s.archived_at is null and s.purpose is null order by s.id",
  );
  for (const row of rows) {
    const [session, epoch] = [text(row, "id"), int(row, "epoch")];
    const steps = await waitingNow(db, domain, session, epoch);
    await db.transaction(async (tx) => {
      await toEnd(tx, now, session);
      await inbox.fill(tx, session, steps);
    });
  }
  await toEnd(db, now);
  // Ends that were looked at before they left the inbox for it.
  await closeSeenEnds(db, now);
  await closeRepliedQuestions(db, now);
}

/** One session, or all that are left. */
async function toEnd(db: SqlRunner, now: Date, session?: string): Promise<void> {
  await db.query(
    `update sessions s set inbox_epoch = coalesce((select a.epoch from abp_sessions a where a.session = s.id), 0), inbox_since = $1,
       inbox_seq = coalesce((select max(e.seq) from abp_events e join abp_sessions a on a.session = e.session and a.epoch = e.epoch where e.session = s.id), 0)
     where s.inbox_epoch is null and ($2::text is null or s.id = $2)`,
    [now.toISOString(), session ?? null],
  );
}

async function waitingNow(db: SqlRunner, domain: string, session: string, epoch: number): Promise<Step[]> {
  const cards = await db.query("select interaction from abp_interactions where session = $1 and epoch = $2 and abp_projection(interaction)->>'state' = 'pending' order by seq_id", [session, epoch]);
  const events = cards.rows.map((row, i): EventEnvelope => {
    const interaction: Interaction = JSON.parse(text(row, "interaction"));
    return { session, epoch, seq: i, event: { type: "interaction_opened", interaction } };
  });
  const prior = events.length === 0 ? undefined : await priorBackground(db, session, epoch, Number.MAX_SAFE_INTEGER);
  const waiting: Step[] = [...noticesInOrder(domain, events, prior)].map(({ notice }) => ({ kind: "notice", notice }));
  return [...waiting, ...(await askedStill(db, session, epoch))];
}

/** Questions the agent did not stop for, and nobody answered. The items are only parsed when their text says async: a long session has thousands. */
async function askedStill(db: SqlRunner, session: string, epoch: number): Promise<Step[]> {
  const { rows } = await db.query(
    `select item from abp_items where session = $1 and epoch = $2 and (strpos(item, '"delivery":"async"') > 0 or strpos(item, '"_cove_async"') > 0) order by pos, seq_id`,
    [session, epoch],
  );
  const items = rows.map((row): Item => JSON.parse(text(row, "item")));
  const answered = new Set(items.map(answerTo));
  return items.flatMap((item) => stepsOf({ session, epoch, seq: 0, event: { type: "item_added", item } })).filter((step) => step.kind === "asked" && !answered.has(step.item));
}

/** A previous hub may have read past a person's reply. Check only sessions with outstanding async questions,
 * including the ones just seeded from history. Use the same authorship test as live event folding. */
async function closeRepliedQuestions(db: SqlRunner, now: Date): Promise<void> {
  const { rows } = await db.query(
    `select i.session, i.item, q.earliest from abp_items i join abp_sessions a on a.session = i.session and a.epoch = i.epoch
     join (select session_id, min(event_at) as earliest from inbox_entries where state in ('open','later') and kind = 'pending' and interaction_kind = 'question' and not waits group by session_id) q
       on q.session_id = i.session where strpos(i.item, '"type":"user_message"') > 0 order by i.session, i.pos desc, i.seq_id desc`,
  );
  const latest = new Map<string, string>();
  for (const row of rows) {
    const session = text(row, "session");
    const item: Item = JSON.parse(text(row, "item"));
    // Work backwards. An earlier delivery cannot have been sent after the latest known send.
    if (item.created_at < iso(row, "earliest") || item.created_at <= (latest.get(session) ?? "")) continue;
    for (const step of stepsOf({ session, epoch: 0, seq: 0, event: { type: "item_added", item } })) {
      if (step.kind !== "moved" || !step.person || step.targeted) continue;
      const sent = await messageSentAt(db, session, step);
      if (sent > (latest.get(session) ?? "")) latest.set(session, sent);
    }
  }
  if (!latest.size) return;
  await db.query(
    `update inbox_entries e set state = 'gone', version = e.version + 1, updated_at = $1
     from jsonb_each_text($2::text::jsonb) m where e.session_id = m.key and e.event_at <= m.value::timestamptz
       and e.state in ('open','later') and e.kind = 'pending' and e.interaction_kind = 'question' and not e.waits`,
    [now.toISOString(), JSON.stringify(Object.fromEntries(latest))],
  );
}
