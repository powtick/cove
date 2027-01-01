// `plugin_events` (docs/architecture/tables.md §3.10): what plugins received, by the order the hub kept it.
import { type OpParams, type OpResult, type PluginAccount, type PluginEvent, type PluginEventInput, PluginEventSchema, TERMINAL_AGENT } from "../../../ops/index.js";
import type { SqlRow, SqlRunner } from "../../../platform/db.js";
import { flag, int, intOrNull, iso, json, text, textOrNull } from "./row.js";

export const EVENT_COLUMNS = "id, plugin_id, type, happened_at, received_at, source, key, title, summary, body, link, actor, test, blocks, account_id, account_name, event_id, provider_event_id";

export function eventRow(row: SqlRow): PluginEvent {
  const optional = (name: string, value: unknown) => (value === null || value === undefined ? {} : { [name]: value });
  return PluginEventSchema.parse({
    id: text(row, "id"),
    plugin: text(row, "plugin_id"),
    event_id: textOrNull(row, "provider_event_id") ?? text(row, "event_id"),
    ...(row.account_id != null && { account: { id: text(row, "account_id"), name: text(row, "account_name") } }),
    type: text(row, "type"),
    at: iso(row, "happened_at"),
    received_at: iso(row, "received_at"),
    ...optional("source", json(row, "source")),
    ...optional("key", textOrNull(row, "key")),
    title: text(row, "title"),
    ...optional("summary", textOrNull(row, "summary")),
    ...optional("blocks", json(row, "blocks")),
    ...optional("entry", textOrNull(row, "active_entry")),
    ...optional("version", intOrNull(row, "entry_version")),
    ...optional("session", textOrNull(row, "delivered_session")),
    ...optional("body", textOrNull(row, "body")),
    ...optional("link", json(row, "link")),
    ...optional("actor", json(row, "actor")),
    ...(flag(row, "test") ? { test: true } : {}),
  });
}

export interface NewEvent {
  id: string;
  event: Omit<PluginEventInput, "blocks"> & { blocks?: PluginEvent["blocks"] | PluginEventInput["blocks"] };
  test: boolean;
}

/** Insert in input order so the first copy wins even inside a catch-up page. */
export async function insertPluginEvents(tx: SqlRunner, plugin: string, items: readonly NewEvent[], now: Date, { account, extra = false }: { account?: PluginAccount | null; extra?: boolean } = {}) {
  if (!items.length) return [];
  const { rows } = await tx.query(
    `insert into plugin_events (${EVENT_COLUMNS})
 select id,$2,event->>'type',(event->>'at')::timestamptz,$3,event->'source',event->>'key',event->>'title',event->>'summary',event->>'body',event->'link',event->'actor',test,event->'blocks',$4,$5,case when $6 then 'cove:account:'||jsonb_build_array($4::text,event->>'id')::text else event->>'id' end,case when $6 then event->>'id' end
 from jsonb_to_recordset($1::text::jsonb) as v(id text,event jsonb,test boolean)
 on conflict(plugin_id,event_id) do nothing returning ${EVENT_COLUMNS}`,
    [JSON.stringify(items), plugin, now.toISOString(), account?.id ?? null, account?.name ?? null, extra],
  );
  return rows.map(eventRow);
}

type Options = Omit<OpParams<"plugin/events">, "plugin" | "limit"> & { limit: number };

/** Feed and count use the same indexed filters. Never count only the tail behind the cursor. */
function selection(plugin: string, p: Options) {
  const params = [plugin];
  const bind = (v: string) => "$" + params.push(v);
  const filters = ["plugin_id=$1"];
  if (p.account) filters.push("account_id=" + bind(p.account));
  if (p.type) filters.push("type=" + bind(p.type));
  if (p.through) filters.push("id<=" + bind(p.through));
  if (p.event) filters.push("id=" + bind(p.event));
  if (p.entry) filters.push("inbox_entry=" + bind(p.entry), "exists(select 1 from inbox_entries i where i.id=inbox_entry and i.state in ('open','later'))");
  if (p.source) {
    const id = bind(p.source);
    filters.push(`hashtext(source->>'id')=hashtext(${id}) and source->>'id'=${id}`);
  }
  if (p.key) {
    const key = bind(p.key);
    filters.push(`hashtext(key)=hashtext(${key}) and key=${key}`);
  }
  return { where: filters.join(" and "), params };
}

export async function listPluginEvents(db: SqlRunner, plugin: string, p: Options): Promise<PluginEvent[]> {
  const { where, params } = selection(plugin, p);
  const cursor = p.after ? " and id < $" + params.push(p.after) : "";
  const { rows } = await db.query(
    `select ${EVENT_COLUMNS.split(", ")
      .map((column) => "ev." + column)
      .join(",")},i.id as active_entry,i.version as entry_version,
    (select m.session_id from plugin_event_links l join plugin_event_messages m using(input_id)
    where l.event_id=ev.id and m.session_id is not null order by m.created_at desc,m.input_id desc limit 1) as delivered_session
   from (select ${EVENT_COLUMNS},inbox_entry from plugin_events where ${where}${cursor} order by id desc limit $${params.length + 1}) ev
   left join inbox_entries i on ev.inbox_entry=i.id and i.state in ('open','later') order by ev.id desc`,
    [...params, p.limit],
  );
  return rows.map(eventRow);
}

export async function eventPage(db: SqlRunner, plugin: string, p: Options, topics = true) {
  const { where, params } = selection(plugin, p);
  const items = await listPluginEvents(db, plugin, p);
  let total = items.length;
  if (!p.event || p.after) {
    const [count] = (await db.query(`select count(*) as n from plugin_events where ${where}`, params)).rows;
    total = count ? int(count, "n") : 0;
  }
  const sources = p.with_sources ? await eventSources(db, plugin, p.type ? [p.type] : []) : undefined;
  const card = p.event ? await cardDestinations(db, plugin, items[0], topics) : undefined;
  return { items, total, ...(sources && { sources }), ...card };
}

type Destinations = NonNullable<OpResult<"plugin/events">["destinations"]>;

/** Probe for existence, never load or sort the picker lists. Resolve just the last target.
 * A session chosen directly stays a session even when it belongs to a topic. */
async function cardDestinations(db: SqlRunner, plugin: string, e: PluginEvent | undefined, topics: boolean) {
  const [r] = (
    await db.query(
      `with eligible as not materialized (
    select s.id, a.summary::jsonb as info, d.name as device
    from sessions s join abp_summaries a on a.session=s.id join devices d on d.id=s.node_device_id
    join nodes n on n.device_id=s.node_device_id and n.removed_at is null
    where s.purpose is null and a.summary::jsonb->'agent'->>'id' <> $4
  ), prior as (
    select m.session_id, m.topic_id from plugin_events e join plugin_event_links l on l.event_id=e.id join plugin_event_messages m using(input_id)
    where e.plugin_id=$1 and e.account_id is not distinct from $8 and e.key is not null and hashtext(e.key)=hashtext($2) and e.key=$2 and e.source->>'id' is not distinct from $3 and m.session_id is not null
    order by m.created_at desc,m.input_id desc limit 1
  )
  select exists(select from eligible) as has_sessions,
    (select count(*) from plugin_events where inbox_entry=$6 and id<=$7) as entry_count,
    (select m.input_id from plugin_event_links l join plugin_event_messages m using(input_id)
       where l.event_id=$7 and l.manual and m.session_id is not null order by m.created_at desc,m.input_id desc limit 1) as delivery_id,
    $5 and exists(select from session_topics t join eligible s on s.id=t.main_session) as has_topics,
    p.session_id, s.id as lead, t.id as topic, t.name,
    coalesce(nullif(s.info->>'title',''),s.info#>>'{workspace,name}','') as title,
    s.info#>>'{agent,id}' as agent, s.device, coalesce(s.info#>>'{workspace,repo,name}',s.info#>>'{workspace,name}') as repo
  from (values (1)) seed(x) left join prior p on true
  left join session_topics t on $5 and t.id=p.topic_id
  left join eligible s on s.id=case when p.topic_id is null then p.session_id else t.main_session end`,
      [plugin, e?.key ?? null, e?.source?.id ?? null, TERMINAL_AGENT, topics, e?.entry ?? null, e?.id ?? null, e?.account?.id ?? null],
    )
  ).rows;
  if (!r) throw new Error("Missing destination availability");
  const lead = textOrNull(r, "lead");
  const topic = textOrNull(r, "topic");
  const repo = textOrNull(r, "repo");
  const destinations: Destinations = { has_sessions: flag(r, "has_sessions"), has_topics: flag(r, "has_topics"), previous: null };
  if (lead)
    destinations.previous = topic
      ? { kind: "topic", id: topic, title: text(r, "name"), lead, ...(repo && { repo }) }
      : { kind: "session", id: lead, title: text(r, "title"), agent: text(r, "agent"), device: text(r, "device") };
  const previous = textOrNull(r, "session_id");
  const deliveryId = textOrNull(r, "delivery_id");
  return { destinations, ...(e?.entry && { entry_count: int(r, "entry_count") }), ...(deliveryId && { delivery_id: deliveryId }), ...(e && previous && { previous }) };
}

/** When each of these plugins last received something, by plugin id; test events do not count. */
export async function lastPluginEvents(db: SqlRunner, plugins: readonly string[]): Promise<ReadonlyMap<string, string>> {
  if (plugins.length === 0) return new Map();
  const { rows } = await db.query("select plugin_id, max(received_at) as received_at from plugin_events where plugin_id = any($1::text[]) and not test group by plugin_id", [[...plugins]]);
  return new Map(rows.map((row) => [text(row, "plugin_id"), iso(row, "received_at")]));
}

export async function eventSources(db: SqlRunner, plugin: string, types: string[]) {
  const { rows } = await db.query(
    `select distinct on (account_id,source->>'id') account_id,source->>'id' as source_id,source->>'name' as source_name from plugin_events
   where plugin_id=$1 and ($2::text is null or type in (select jsonb_array_elements_text($2::text::jsonb))) and source is not null order by account_id,source->>'id',id desc`,
    [plugin, types.length ? JSON.stringify(types) : null],
  );
  return rows.map((r) => ({ ...(r.account_id != null && { account: text(r, "account_id") }), id: text(r, "source_id"), name: text(r, "source_name") }));
}
