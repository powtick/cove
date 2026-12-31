import type { Turn } from "@agent-bridge/protocol";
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
  /** The main session of a topic. */
  main?: boolean;
}

export async function notificationSession(db: SqlRunner, session: string): Promise<SessionInfo | undefined> {
  const r = (
    await db.query(
      `select s.seen_at,d.name as device,coalesce(abp_projection(su.summary)->>'title', s.name, s.id) as title,
    abp_projection(su.summary)->'agent'->>'id' as agent, exists (select 1 from session_topics t where t.main_session=s.id) as main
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
      main: flag(r, "main"),
    }
  );
}

/** What a notification says besides what happened: the session it is about, or the scheduled task. */
export function noticeInfo(db: SqlRunner, notice: Pick<Notice, "session" | "task" | "interaction_kind" | "event">): Promise<SessionInfo | undefined> {
  if (notice.event) return Promise.resolve({ title: notice.event.plugin, device: "", agent: "cove" });
  if (notice.interaction_kind === "plugin") return Promise.resolve({ title: "Cove", device: "", agent: "cove" });
  return notice.task ? taskNotification(db, notice.task.id) : notificationSession(db, notice.session);
}

/** A task's name, and the device and agent it runs on. */
async function taskNotification(db: SqlRunner, task: string): Promise<SessionInfo | undefined> {
  const r = (
    await db.query(
      `select t.name as title,coalesce(d.name,'') as device,coalesce(t.action->>'agent',abp_projection(su.summary)->'agent'->>'id','') as agent
    from tasks t left join sessions s on s.id=t.action->>'session' left join abp_summaries su on su.session=s.id
    left join devices d on d.id=coalesce(t.action->>'device',s.node_device_id) where t.id=$1`,
      [task],
    )
  ).rows[0];
  return r && { title: text(r, "title"), device: text(r, "device"), agent: text(r, "agent") };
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

const NOTICE = ["key", "id", "session_id", "task_id", "reason", "request_id", "occurrence", "revision", "kind", "interaction_kind", "background", "preview", "state", "event_at"]
  .map((c) => `n.${c}`)
  .join(", ");

function rowNotice(r: SqlRow, domain: string): Notice {
  const background = json(r, "background");
  const event = r.interaction_kind === "plugin_event" && r.session_id === null && r.task_id === null && r.preview ? PushBodySchema.shape.event.parse(json(r, "preview")) : undefined;
  const task = textOrNull(r, "task_id");
  return {
    key: text(r, "key"),
    id: text(r, "id"),
    domain,
    session: textOrNull(r, "session_id") ?? task ?? text(r, "request_id"),
    request: text(r, "request_id"),
    occurrence: text(r, "occurrence"),
    revision: int(r, "revision"),
    kind: PushKindSchema.parse(r.kind),
    closed: r.state === "withdrawn",
    event,
    preview: event ? undefined : (textOrNull(r, "preview") ?? undefined),
    interaction_kind: textOrNull(r, "interaction_kind") ?? undefined,
    background: background ? PushBodySchema.shape.background.parse(background) : undefined,
    task: task === null ? undefined : { id: task, ...(r.reason !== null && { reason: text(r, "reason") }) },
    event_at: iso(r, "event_at"),
  };
}

export async function noticesByKey(db: SqlRunner, domain: string, keys: readonly string[]) {
  const { rows } = await db.query(`select ${NOTICE} from notifications n where key in ${IDS} order by key`, [idList(keys)]);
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

/** Keeps what these would tell from being told, now or on a replay. */
export async function retire(tx: SqlRunner, session: string, keys: readonly string[]) {
  if (keys.length === 0) return;
  await tx.query(`insert into notification_receipts(key,session_id) select value,$2 from jsonb_array_elements_text($1::text::jsonb) order by value on conflict do nothing`, [idList(keys), session]);
}

/** Turns as the store has them now. */
export async function storedTurns(db: SqlRunner, session: string, epoch: number, turns: readonly string[]): Promise<Turn[]> {
  if (turns.length === 0) return [];
  const { rows } = await db.query(`select turn from abp_turns where session=$2 and epoch=$3 and id in ${IDS} order by pos,seq_id`, [idList(turns), session, epoch]);
  return rows.map((r) => JSON.parse(text(r, "turn")));
}

export async function activeNotices(db: SqlRunner, domain: string, session: string, through: string): Promise<Notice[]> {
  const { rows } = await db.query(`select ${NOTICE} from notifications n where session_id=$1 and state='posted' and event_at<=$2 order by key`, [session, through]);
  return rows.map((r) => rowNotice(r, domain));
}

/** What a scheduled task's runs told and nobody looked at yet. */
export async function taskNotices(db: SqlRunner, domain: string, task: string): Promise<Notice[]> {
  const { rows } = await db.query(`select ${NOTICE} from notifications n where task_id=$1 and state='posted' order by key`, [task]);
  return rows.map((r) => rowNotice(r, domain));
}

export async function writeNotices(tx: SqlRunner, notices: Notice[], now: Date) {
  await tx.query(
    `insert into notifications (key,id,session_id,task_id,reason,request_id,occurrence,revision,kind,interaction_kind,background,preview,state,event_at,posted_at,withdrawn_at,created_at,updated_at)
    select key,id,case when interaction_kind in ('plugin','plugin_event') and session=request then null else nullif(session,task->>'id') end,task->>'id',task->>'reason',request,occurrence,revision,kind,interaction_kind,background,coalesce(event::text,preview),case when closed then 'withdrawn' else 'posted' end,event_at,$2,case when closed then $2::timestamptz end,$2,$2
    from jsonb_to_recordset($1::text::jsonb) as n(key text,id text,session text,request text,occurrence text,revision bigint,kind text,interaction_kind text,background jsonb,task jsonb,event jsonb,preview text,closed boolean,event_at timestamptz)
    order by key on conflict (key) do update set id=excluded.id,occurrence=excluded.occurrence,revision=excluded.revision,kind=excluded.kind,interaction_kind=excluded.interaction_kind,background=excluded.background,preview=excluded.preview,
    state=excluded.state,event_at=excluded.event_at,withdrawn_at=excluded.withdrawn_at,updated_at=excluded.updated_at`,
    [JSON.stringify(notices), now.toISOString()],
  );
}

export async function recipients(db: SqlRunner, keys: readonly string[], client?: string): Promise<Map<string, Recipient[]>> {
  const { rows } = await db.query(
    `select r.notification_key,r.client_id,r.previous_id,r.attempted_id,c.kind,c.notify_sound from notification_deliveries r join clients c on c.id=r.client_id where r.notification_key in ${IDS} and ($2::text is null or r.client_id=$2) and c.revoked_at is null order by r.notification_key,r.client_id`,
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
    ...(n.task && { task: n.task }),
    ...(n.event && { event: n.event }),
    title: n.event?.plugin ?? info.title,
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
    `select ${NOTICE},r.previous_id,c.notify_sound,coalesce(d.name,'') as device,case when n.interaction_kind in ('plugin','plugin_event') then 'cove' else coalesce(t.action->>'agent',abp_projection(su.summary)->'agent'->>'id','') end as agent,
    case when n.interaction_kind in ('plugin','plugin_event') then 'Cove' else coalesce(t.name,abp_projection(su.summary)->>'title',s.name,s.id) end as title
    from notification_deliveries r join notifications n on n.key=r.notification_key join clients c on c.id=r.client_id
    left join tasks t on t.id=n.task_id left join sessions s on s.id=coalesce(t.action->>'session',n.session_id)
    left join devices d on d.id=coalesce(t.action->>'device',s.node_device_id) left join abp_summaries su on su.session=s.id
    where r.client_id=$1 and n.state='posted' and c.revoked_at is null and (t.id is not null or su.session is not null or n.interaction_kind in ('plugin','plugin_event')) order by n.posted_at,n.key`,
    [client],
  );
  return rows.map((r) =>
    posted(rowNotice(r, domain), { agent: text(r, "agent"), title: text(r, "title"), device: text(r, "device") }, { previous: textOrNull(r, "previous_id"), sound: flag(r, "notify_sound") }),
  );
}
