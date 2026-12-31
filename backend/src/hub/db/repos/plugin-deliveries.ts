// The delivery receipt outlives the source events. Only the lookup links expire with them.
import { isJsonObject, type JsonObject } from "@agent-bridge/protocol";
import { sha256Hex } from "../../../platform/crypto.js";
import type { SqlRunner } from "../../../platform/db.js";
import { EVENT_COLUMNS, eventRow } from "./plugin-events.js";
import { first, flag, IDS, idList, int, iso, json, text, textOrNull } from "./row.js";

export async function deliveryEvents(tx: SqlRunner, ids: string[]) {
  const read = await tx.query(`select ${EVENT_COLUMNS},event_id,inbox_entry from plugin_events where id in ${IDS} order by id for update`, [idList(ids)]);
  return read.rows.map((row) => ({ event: eventRow(row), external: text(row, "event_id"), entry: textOrNull(row, "inbox_entry") }));
}

export async function deliveryEntry(tx: SqlRunner, entry: string, version: number, ids: string[]) {
  const row = first((await tx.query("select version, state from inbox_entries where id=$1 and interaction_kind='plugin_event' for update", [entry])).rows);
  if (!row || int(row, "version") < version || !["open", "later"].includes(text(row, "state"))) return false;
  // A frozen card includes the complete prefix in receipt order. Only newer arrivals may be missing.
  const members = (await tx.query("select id from plugin_events where inbox_entry=$1 order by id limit $2", [entry, ids.length + 1])).rows;
  if ((int(row, "version") === version) !== (members.length === ids.length)) return false;
  const wanted = new Set(ids);
  return members.length >= ids.length && members.slice(0, ids.length).every((member) => wanted.has(text(member, "id")));
}

export async function previousDelivery(tx: SqlRunner, ids: string[]) {
  const row = first(
    (
      await tx.query(
        `select m.session_id,m.input_id from plugin_event_links l join plugin_event_messages m using(input_id)
    where l.event_id in ${IDS} and l.manual limit 1`,
        [idList(ids)],
      )
    ).rows,
  );
  return row && { session: textOrNull(row, "session_id"), input_id: text(row, "input_id") };
}

export interface ManualRoute {
  hash: string;
  marker: string;
  session?: string | undefined;
  resume: boolean;
}

/** The completed receipt outlives both the gateway's request cache and the event body. */
export async function deliveryReceipt(tx: SqlRunner, scope: string, request: string) {
  const [r] = (
    await tx.query(
      `select input_id,session_id,request_hash,marker,target_session,resume,digest,created_at,
       (select s.id from sessions s where s.request_id=m.input_id and 'c:'||(s.created_by->>'client')=m.scope) as opened
    from plugin_event_messages m where scope=$1 and request_id=$2 and request_hash is not null`,
      [scope, request],
    )
  ).rows;
  if (!r) return;
  return {
    input: text(r, "input_id"),
    sent: textOrNull(r, "session_id"),
    opened: textOrNull(r, "opened"),
    digest: text(r, "digest"),
    created: iso(r, "created_at"),
    route: { hash: text(r, "request_hash"), marker: text(r, "marker"), session: textOrNull(r, "target_session") ?? undefined, resume: flag(r, "resume") },
  };
}

/** Verify the actual input identity. A mention of it in another message is not an acknowledgement. */
export async function acceptedInput(db: SqlRunner, session: string, input: string) {
  const { rows } = await db.query(
    `select 1 from abp_events where session=$1 and strpos(envelope,$2)>0
    and abp_projection(envelope)#>>'{event,type}'='input_updated' and abp_projection(envelope)#>>'{event,input,id}'=$2 limit 1`,
    [session, input],
  );
  return rows.length > 0;
}

interface Delivery {
  route?: ManualRoute | undefined;
  id: string;
  request: string;
  scope: string;
  forwarded?: boolean;
  run?: string;
  topic?: string | undefined;
  caption: string;
  body: string;
  cards: JsonObject[];
  ids: string[];
  now: Date;
}

export async function recordMessage(tx: SqlRunner, v: Delivery) {
  await tx.query(
    `insert into plugin_event_messages(input_id,scope,request_id,run_id,digest,caption,cards,created_at,topic_id,request_hash,marker,target_session,resume)
    values($1,$2,$3,$4,$5,$6,$7::text::jsonb,$8,$9,$10,$11,$12,$13)`,
    [
      v.id,
      v.scope,
      v.request,
      v.run ?? null,
      sha256Hex(v.body),
      v.caption,
      JSON.stringify(v.cards),
      v.now.toISOString(),
      v.topic ?? null,
      v.route?.hash ?? null,
      v.route?.marker ?? null,
      v.route?.session ?? null,
      v.route?.resume ?? null,
    ],
  );
  await tx.query(`insert into plugin_event_links(event_id,input_id,manual) select jsonb_array_elements_text($1::text::jsonb),$2,$3`, [idList(v.ids), v.id, !v.run && !v.forwarded]);
}

export async function failedMessage(tx: SqlRunner, input: string) {
  await tx.query("delete from plugin_event_messages where input_id=$1 and session_id is null", [input]);
}

export async function sentMessage(tx: SqlRunner, input: string, session: string, newTopic = false) {
  await tx.query(
    `update plugin_event_messages set session_id=$2,
     topic_id=case when $3 then coalesce(
       (select r.result#>>'{topic,id}' from requests r where r.scope=plugin_event_messages.scope and r.request_id=$1 and r.state='done'),
       (select id from session_topics where main_session=$2)) else topic_id end
     where input_id=$1 and session_id is null`,
    [input, session, newTopic],
  );
}

/** Only the hub may attach these cards. Compare the complete text, even when the id was replayed. */
export async function eventStamp(db: SqlRunner, input: string, scope: string, body: string): Promise<JsonObject | undefined> {
  const row = first((await db.query("select caption,cards from plugin_event_messages where input_id=$1 and scope=$2 and digest=$3", [input, scope, sha256Hex(body)])).rows);
  if (!row) return;
  const cards = json(row, "cards");
  if (!Array.isArray(cards) || !cards.every(isJsonObject)) throw new Error("Invalid event receipt.");
  return { text: text(row, "caption"), cards };
}
