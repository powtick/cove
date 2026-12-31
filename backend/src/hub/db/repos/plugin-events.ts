// `plugin_events` (docs/architecture/tables.md §3.10): what plugins received, by the order the hub kept it.
import { type OpParams, type PluginEvent, type PluginEventInput, PluginEventSchema } from "../../../ops/index.js";
import type { SqlRow, SqlRunner } from "../../../platform/db.js";
import { flag, int, intOrNull, iso, json, text, textOrNull } from "./row.js";

export const EVENT_COLUMNS = "id, plugin_id, type, happened_at, received_at, source, key, title, summary, body, link, actor, test, blocks";

export function eventRow(row: SqlRow): PluginEvent {
  const optional = (name: string, value: unknown) => (value === null || value === undefined ? {} : { [name]: value });
  return PluginEventSchema.parse({
    id: text(row, "id"),
    plugin: text(row, "plugin_id"),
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
export async function insertPluginEvents(tx: SqlRunner, plugin: string, items: readonly NewEvent[], now: Date) {
  if (!items.length) return [];
  const { rows } = await tx.query(
    `insert into plugin_events (${EVENT_COLUMNS},event_id)
 select id,$2,event->>'type',(event->>'at')::timestamptz,$3,event->'source',event->>'key',event->>'title',event->>'summary',event->>'body',event->'link',event->'actor',test,event->'blocks',event->>'id'
 from jsonb_to_recordset($1::text::jsonb) as v(id text,event jsonb,test boolean)
 on conflict(plugin_id,event_id) do nothing returning ${EVENT_COLUMNS}`,
    [JSON.stringify(items), plugin, now.toISOString()],
  );
  return rows.map(eventRow);
}

type Options = Omit<OpParams<"plugin/events">, "plugin" | "limit"> & { limit: number };

/** Feed and count use the same indexed filters. Never count only the tail behind the cursor. */
function selection(plugin: string, p: Options) {
  const params = [plugin];
  const bind = (v: string) => "$" + params.push(v);
  const filters = ["plugin_id=$1"];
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

export async function eventPage(db: SqlRunner, plugin: string, p: Options) {
  const { where, params } = selection(plugin, p);
  const items = await listPluginEvents(db, plugin, p);
  const [count] = (await db.query(`select count(*) as n from plugin_events where ${where}`, params)).rows;
  const total = count ? int(count, "n") : 0;
  const sources = p.with_sources ? await eventSources(db, plugin, p.type ? [p.type] : []) : undefined;
  const e = p.event ? items[0] : undefined;
  const [prior] = e?.key
    ? (
        await db.query(
          `select m.session_id from plugin_events e join plugin_event_links l on l.event_id=e.id join plugin_event_messages m using(input_id)
   where e.plugin_id=$1 and hashtext(e.key)=hashtext($2) and e.key=$2 and e.source->>'id' is not distinct from $3 and m.session_id is not null
   order by m.created_at desc,m.input_id desc limit 1`,
          [plugin, e.key, e.source?.id ?? null],
        )
      ).rows
    : [];
  return { items, total, ...(sources && { sources }), ...(prior && { previous: text(prior, "session_id") }) };
}

/** When each of these plugins last received something, by plugin id; test events do not count. */
export async function lastPluginEvents(db: SqlRunner, plugins: readonly string[]): Promise<ReadonlyMap<string, string>> {
  if (plugins.length === 0) return new Map();
  const { rows } = await db.query("select plugin_id, max(received_at) as received_at from plugin_events where plugin_id = any($1::text[]) and not test group by plugin_id", [[...plugins]]);
  return new Map(rows.map((row) => [text(row, "plugin_id"), iso(row, "received_at")]));
}

export async function eventSources(db: SqlRunner, plugin: string, types: string[]) {
  const { rows } = await db.query(
    `select distinct on (source->>'id') source->>'id' as source_id,source->>'name' as source_name from plugin_events
   where plugin_id=$1 and ($2::text is null or type in (select jsonb_array_elements_text($2::text::jsonb))) and source is not null order by source->>'id',id desc`,
    [plugin, types.length ? JSON.stringify(types) : null],
  );
  return rows.map((r) => ({ id: text(r, "source_id"), name: text(r, "source_name") }));
}
