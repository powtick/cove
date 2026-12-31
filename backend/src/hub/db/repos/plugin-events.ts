// `plugin_events` (docs/architecture/tables.md §3.10): what plugins received, by the order the hub kept it.
import { type PluginEvent, type PluginEventInput, PluginEventSchema } from "../../../ops/index.js";
import type { SqlRow, SqlRunner } from "../../../platform/db.js";
import { first, flag, iso, json, text, textOrNull } from "./row.js";

const COLUMNS = "id, plugin_id, type, happened_at, received_at, source, key, title, summary, body, link, actor, test, blocks";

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
    ...optional("session", textOrNull(row, "delivered_session")),
    ...optional("body", textOrNull(row, "body")),
    ...optional("link", json(row, "link")),
    ...optional("actor", json(row, "actor")),
    ...(flag(row, "test") ? { test: true } : {}),
  });
}

/** Keeps an event; `undefined` when this plugin sent the same one before. `id` orders the events. */
export async function insertPluginEvent(
  tx: SqlRunner,
  row: { readonly id: string; readonly plugin: string; readonly event: PluginEventInput | Omit<PluginEvent, "plugin" | "test" | "received_at">; readonly test: boolean },
  now: Date,
): Promise<PluginEvent | undefined> {
  const { id, plugin, event, test } = row;
  const jsonOf = (value: unknown) => (value === undefined ? null : JSON.stringify(value));
  const { rows } = await tx.query(
    `insert into plugin_events (id, plugin_id, event_id, type, happened_at, received_at, source, key, title, summary, body, link, actor, test, blocks)
     values ($1, $2, $3, $4, $5, $6, $7::text::jsonb, $8, $9, $10, $11, $12::text::jsonb, $13::text::jsonb, $14, $15::text::jsonb)
     on conflict (plugin_id, event_id) do nothing returning ${COLUMNS}`,
    [
      id,
      plugin,
      event.id,
      event.type,
      event.at,
      now.toISOString(),
      jsonOf(event.source),
      event.key ?? null,
      event.title,
      event.summary ?? null,
      event.body ?? null,
      jsonOf(event.link),
      jsonOf(event.actor),
      test,
      jsonOf(event.blocks),
    ],
  );
  const kept = first(rows);
  return kept && eventRow(kept);
}

/** Newest first. */
export async function listPluginEvents(
  db: SqlRunner,
  plugin: string,
  page: { readonly type?: string | undefined; readonly after?: string | undefined; readonly limit: number },
): Promise<PluginEvent[]> {
  const { rows } = await db.query(
    `select ${COLUMNS}, (select m.session_id from plugin_event_links l join plugin_event_messages m using(input_id) where l.event_id=plugin_events.id and m.session_id is not null order by m.created_at desc limit 1) as delivered_session from plugin_events where plugin_id = $1 and ($2::text is null or type = $2) and ($3::text is null or id < $3) order by id desc limit $4`,
    [plugin, page.type ?? null, page.after ?? null, page.limit],
  );
  return rows.map(eventRow);
}

/** When each of these plugins last received something, by plugin id; test events do not count. */
export async function lastPluginEvents(db: SqlRunner, plugins: readonly string[]): Promise<ReadonlyMap<string, string>> {
  if (plugins.length === 0) return new Map();
  const { rows } = await db.query("select plugin_id, max(received_at) as received_at from plugin_events where plugin_id = any($1::text[]) and not test group by plugin_id", [[...plugins]]);
  return new Map(rows.map((row) => [text(row, "plugin_id"), iso(row, "received_at")]));
}

export async function deletePluginEventsBefore(db: SqlRunner, before: Date, limit: number): Promise<number> {
  const result = await db.query("delete from plugin_events where id in (select id from plugin_events where received_at < $1 order by received_at limit $2)", [before.toISOString(), limit]);
  return result.count;
}
