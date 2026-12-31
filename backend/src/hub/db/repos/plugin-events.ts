// `plugin_events` (docs/architecture/tables.md §3.10): what plugins received, by the order the hub kept it.
import { type PluginEvent, type PluginEventInput, PluginEventSchema } from "../../../ops/index.js";
import type { SqlRow, SqlRunner } from "../../../platform/db.js";
import { flag, intOrNull, iso, json, text, textOrNull } from "./row.js";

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

/** Newest first. */
export async function listPluginEvents(
  db: SqlRunner,
  plugin: string,
  page: { readonly entry?: string | undefined; readonly type?: string | undefined; readonly after?: string | undefined; readonly limit: number },
): Promise<PluginEvent[]> {
  const { rows } = await db.query(
    `select ${EVENT_COLUMNS}, live.active_entry,live.entry_version,(select m.session_id from plugin_event_links l join plugin_event_messages m using(input_id) where l.event_id=plugin_events.id and m.session_id is not null order by m.created_at desc limit 1) as delivered_session from plugin_events left join lateral (select e.id as active_entry,e.version as entry_version from inbox_entries e where e.id=plugin_events.inbox_entry and e.state in ('open','later')) live on true
    where ($5::text is null or live.active_entry=$5) and plugin_id = $1 and ($2::text is null or type = $2) and ($3::text is null or id < $3) order by id desc limit $4`,
    [plugin, page.type ?? null, page.after ?? null, page.limit, page.entry ?? null],
  );
  return rows.map(eventRow);
}

/** When each of these plugins last received something, by plugin id; test events do not count. */
export async function lastPluginEvents(db: SqlRunner, plugins: readonly string[]): Promise<ReadonlyMap<string, string>> {
  if (plugins.length === 0) return new Map();
  const { rows } = await db.query("select plugin_id, max(received_at) as received_at from plugin_events where plugin_id = any($1::text[]) and not test group by plugin_id", [[...plugins]]);
  return new Map(rows.map((row) => [text(row, "plugin_id"), iso(row, "received_at")]));
}
