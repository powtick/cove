// Where the inbox begins (docs/architecture/inbox.md §3): with what waits right now. What happened before is history.
import type { EventEnvelope, Interaction, Item } from "@agent-bridge/protocol";

import type { SqlDatabase, SqlRunner } from "../../../platform/db.js";
import { priorBackground } from "../../db/abp-store/background.js";
import { closeSeenEnds } from "../../db/repos/inbox.js";
import { int, text } from "../../db/repos/row.js";
import { noticesInOrder } from "../../notices/page.js";
import { answerTo, type Step, stepsOf } from "./fold.js";
import type { Inbox } from "./service.js";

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
