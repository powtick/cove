import type { Posted } from "../../../ops/index.js";
import type { SqlRow, SqlRunner } from "../../../platform/db.js";
import { NOTIFY_PREVIEW_MAX_CHARS } from "../../../shared/constants.js";
import { PushBodySchema, PushKindSchema } from "../../../shared/schemas/push.js";
import { type Notice, occurrenceReceipt } from "./notification-model.js";
import { flag, IDS, idList, int, iso, json, text, textOrNull } from "./row.js";

export interface Recipient {
  client: string;
  mobile: boolean;
  previous: string | null;
  attempted: string | null;
  sound: boolean;
}
export interface NoticeDelivery {
  notice: Notice;
  clients: Recipient[];
  desktop?: string | undefined;
  superseded?: string | undefined;
}
export interface SessionInfo {
  title: string;
  device: string;
  agent: string;
  seenAt?: string | undefined;
}

export async function notificationSession(db: SqlRunner, session: string): Promise<SessionInfo | undefined> {
  const r = (
    await db.query(
      `select s.seen_at,d.name as device,coalesce(abp_projection(su.summary)->>'title', s.name, s.id) as title,
    abp_projection(su.summary)->'agent'->>'id' as agent
    from sessions s join devices d on d.id=s.node_device_id join abp_summaries su on su.session=s.id where s.id=$1 and s.purpose is null`,
      [session],
    )
  ).rows[0];
  return (
    r && {
      device: text(r, "device"),
      title: text(r, "title"),
      agent: text(r, "agent"),
      seenAt: r.seen_at ? iso(r, "seen_at") : undefined,
    }
  );
}

/** Fetch just the visible answer for each completed turn on the committed page. */
export async function turnReplies(db: SqlRunner, session: string, epoch: number, turns: string[]) {
  if (!turns.length) return new Map<string, string>();
  const { rows } = await db.query(
    `select distinct on (turn) turn, left(abp_projection(item)->'body'->>'text', $4) as reply from abp_items
     where session=$2 and epoch=$3 and turn in ${IDS} and abp_projection(item)->'body'->>'type'='agent_message'
     and abp_projection(item)->>'parent' is null and abp_projection(item)->'actor'->>'kind' is distinct from 'subagent'
     and abp_projection(item)->'body'->>'delivery' is distinct from 'async'
     and abp_projection(item)->'body'->>'phase' is distinct from 'commentary' and abp_projection(item)->>'hidden' is distinct from 'true'
     and length(trim(abp_projection(item)->'body'->>'text'))>0 order by turn,pos desc,seq_id desc`,
    [idList(turns), session, epoch, NOTIFY_PREVIEW_MAX_CHARS],
  );
  return new Map(rows.map((r) => [text(r, "turn"), text(r, "reply")]));
}

function rowNotice(r: SqlRow, domain: string): Notice {
  const background = json(r, "background");
  return {
    key: text(r, "key"),
    id: text(r, "id"),
    domain,
    session: text(r, "session_id"),
    request: text(r, "request_id"),
    occurrence: text(r, "occurrence"),
    revision: int(r, "revision"),
    kind: PushKindSchema.parse(r.kind),
    closed: r.state === "withdrawn",
    preview: textOrNull(r, "preview") ?? undefined,
    interaction_kind: textOrNull(r, "interaction_kind") ?? undefined,
    background: background ? PushBodySchema.shape.background.parse(background) : undefined,
    event_at: iso(r, "event_at"),
  };
}

export async function noticesByKey(db: SqlRunner, domain: string, keys: readonly string[]) {
  const { rows } = await db.query(`select * from notifications where key in ${IDS} order by key`, [idList(keys)]);
  return new Map(
    rows.map((r) => {
      const n = rowNotice(r, domain);
      return [n.key, n];
    }),
  );
}

export async function rememberOccurrences(tx: SqlRunner, changes: NoticeDelivery[]) {
  const replaced = changes.flatMap((c) => (c.superseded ? [{ key: occurrenceReceipt(c.superseded), session: c.notice.session }] : []));
  if (replaced.length)
    await tx.query(`insert into notification_receipts(key,session_id) select key,session from jsonb_to_recordset($1::text::jsonb) as r(key text, session text) order by key on conflict do nothing`, [
      JSON.stringify(replaced),
    ]);
}

export async function retiredKeys(db: SqlRunner, keys: readonly string[]) {
  const { rows } = await db.query(`select key from notification_receipts where key in ${IDS}`, [idList(keys)]);
  return new Set(rows.map((r) => text(r, "key")));
}

export async function activeNotices(db: SqlRunner, domain: string, session: string, through: string): Promise<Notice[]> {
  const { rows } = await db.query("select * from notifications where session_id=$1 and state='posted' and event_at<=$2 order by key", [session, through]);
  return rows.map((r) => rowNotice(r, domain));
}

export async function writeNotices(tx: SqlRunner, notices: Notice[], now: Date) {
  await tx.query(
    `insert into notifications (key,id,session_id,request_id,occurrence,revision,kind,interaction_kind,background,preview,state,event_at,posted_at,withdrawn_at,created_at,updated_at)
    select key,id,session,request,occurrence,revision,kind,interaction_kind,background,preview,case when closed then 'withdrawn' else 'posted' end,event_at,$2,case when closed then $2::timestamptz end,$2,$2
    from jsonb_to_recordset($1::text::jsonb) as n(key text,id text,session text,request text,occurrence text,revision bigint,kind text,interaction_kind text,background jsonb,preview text,closed boolean,event_at timestamptz)
    order by key on conflict (key) do update set id=excluded.id,occurrence=excluded.occurrence,revision=excluded.revision,kind=excluded.kind,interaction_kind=excluded.interaction_kind,background=excluded.background,preview=excluded.preview,
    state=excluded.state,event_at=excluded.event_at,withdrawn_at=excluded.withdrawn_at,updated_at=excluded.updated_at`,
    [JSON.stringify(notices), now.toISOString()],
  );
}

export async function recipients(db: SqlRunner, keys: readonly string[], client?: string): Promise<Map<string, Recipient[]>> {
  const { rows } = await db.query(
    `select r.*,c.kind,c.notify_sound from notification_deliveries r join clients c on c.id=r.client_id where r.notification_key in ${IDS} and ($2::text is null or r.client_id=$2) and c.revoked_at is null order by r.notification_key,r.client_id`,
    [idList(keys), client ?? null],
  );
  const result = new Map<string, Recipient[]>();
  for (const r of rows) {
    const key = text(r, "notification_key");
    const group = result.get(key) ?? [];
    group.push({ client: text(r, "client_id"), mobile: r.kind === "ios", previous: textOrNull(r, "previous_id"), attempted: textOrNull(r, "attempted_id"), sound: flag(r, "notify_sound") });
    result.set(key, group);
  }
  return result;
}

export async function writeRecipients(tx: SqlRunner, changes: NoticeDelivery[], now: Date) {
  const rows = changes.flatMap(({ notice, clients }) => (notice.closed ? [] : clients.map(({ client, previous }) => ({ key: notice.key, client, previous }))));
  if (!rows.length) return;
  await tx.query(
    `insert into notification_deliveries(notification_key,client_id,previous_id,created_at,updated_at)
    select d.key,d.client,d.previous,$2,$2 from jsonb_to_recordset($1::text::jsonb) as d(key text,client text,previous text) order by d.key,d.client
    on conflict(notification_key,client_id) do update set previous_id=excluded.previous_id,updated_at=excluded.updated_at`,
    [JSON.stringify(rows), now.toISOString()],
  );
}

export function posted(n: Notice, info: Pick<SessionInfo, "title" | "device" | "agent">, r: Pick<Recipient, "previous" | "sound">): Posted {
  return {
    id: n.id,
    kind: n.kind,
    session: n.session,
    agent: info.agent,
    ...(n.background && { background: n.background }),
    ...(n.interaction_kind && { interaction_kind: n.interaction_kind }),
    title: info.title,
    device: info.device,
    ...(n.preview && { preview: n.preview }),
    ...(n.kind === "pending" && { interaction: n.request }),
    request: n.request,
    occurrence: n.occurrence,
    ...(r.previous && { previous_id: r.previous }),
    sound: !r.previous && r.sound,
  };
}

export async function desktopSnapshot(db: SqlRunner, domain: string, client: string): Promise<Posted[]> {
  const { rows } = await db.query(
    `select n.*,r.previous_id,c.notify_sound,d.name as device,abp_projection(su.summary)->'agent'->>'id' as agent,coalesce(abp_projection(su.summary)->>'title',s.name,s.id) as title
    from notification_deliveries r join notifications n on n.key=r.notification_key join clients c on c.id=r.client_id
    join sessions s on s.id=n.session_id join devices d on d.id=s.node_device_id join abp_summaries su on su.session=s.id
    where r.client_id=$1 and n.state='posted' and c.revoked_at is null order by n.posted_at,n.key`,
    [client],
  );
  return rows.map((r) =>
    posted(rowNotice(r, domain), { agent: text(r, "agent"), title: text(r, "title"), device: text(r, "device") }, { previous: textOrNull(r, "previous_id"), sound: flag(r, "notify_sound") }),
  );
}
