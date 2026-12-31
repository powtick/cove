// One notification per burst per installation. Read only routing and manifest information.
// Rows keep the notification id so changes can replace or withdraw exactly that alert.
import type { SqlRunner } from "../../../platform/db.js";
import { IDS, idList, int, iso, text, textOrNull } from "./row.js";

export async function pluginNotices(tx: SqlRunner, ids: readonly string[], newId: () => string) {
  const touched = await tx.query(
    `select id,state,plugin_id,event_notice from inbox_entries
  where id in ${IDS} and interaction_kind='plugin_event' order by id for update`,
    [idList(ids)],
  );
  const fresh = new Map<string, string>();
  const notices = new Set<string>();
  const changes: { id: string; notice: string | null }[] = [];
  for (const r of touched.rows) {
    const before = textOrNull(r, "event_notice");
    const plugin = text(r, "plugin_id");
    if (before) notices.add(before);
    let next = before;
    if (r.state !== "open") next = null;
    else if (!before) {
      next = fresh.get(plugin) ?? newId();
      fresh.set(plugin, next);
      notices.add(next);
    }
    if (next !== before) changes.push({ id: text(r, "id"), notice: next });
  }
  if (changes.length)
    await tx.query(
      `update inbox_entries i set event_notice=m.notice
 from jsonb_to_recordset($1::text::jsonb) as m(id text,notice text) where i.id=m.id`,
      [JSON.stringify(changes)],
    );
  if (!notices.size) return [];
  const { rows } = await tx.query(
    `select i.event_notice, max(i.plugin_name) as plugin, max(i.event_at) as at,
    sum((i.event_details->>'count')::int) as total,min(i.id) as entry,
    max(coalesce((select t->>'name' from jsonb_array_elements(p.manifest->'events') t
                 where t->>'type'=i.event_details->>'type' limit 1),i.event_details->>'type')) as type
    from inbox_entries i join plugins p on p.id=i.plugin_id where i.event_notice in ${IDS} and i.state='open'
    group by i.event_notice`,
    [idList([...notices])],
  );
  const live = new Map(
    rows.map((r) => {
      const count = int(r, "total");
      const event = { plugin: text(r, "plugin"), count, ...(count === 1 && { entry: text(r, "entry"), type: text(r, "type") }) };
      return [text(r, "event_notice"), { event, at: iso(r, "at") }] as const;
    }),
  );
  return [...notices].map((id) => ({ id, active: live.get(id) }));
}

/** Reconcile committed rows if the hub stopped inside the coalescing window. */
export async function recoverPluginNotices(db: SqlRunner) {
  const { rows } = await db.query(`select id from inbox_entries where interaction_kind='plugin_event' and (state='open' or event_notice is not null)`);
  return rows.map((row) => text(row, "id"));
}
