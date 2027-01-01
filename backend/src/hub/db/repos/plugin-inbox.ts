// The route and membership change in the same transaction as the cursor. All changes to a
// plugin's routes and all arrivals take the installation lock first.
import { type PluginEvent, type PluginInboxRule, PluginInboxRuleSchema } from "../../../ops/index.js";
import { sha256Hex } from "../../../platform/crypto.js";
import type { SqlRow, SqlRunner } from "../../../platform/db.js";
import { markEntry } from "./inbox.js";
import { matchesRoute, readRoute, storeRoute } from "./plugin-accounts.js";
import type { PluginRow } from "./plugins.js";
import { IDS, idList, int, json, text, textOrNull } from "./row.js";

export async function inboxRules(db: SqlRunner, plugin: string): Promise<PluginInboxRule[]> {
  const { rows } = await db.query("select type,sources,account_id from plugin_inbox_types where plugin_id=$1 order by type", [plugin]);
  return rows.map((row) => readRoute(PluginInboxRuleSchema.parse({ type: text(row, "type"), account: textOrNull(row, "account_id") ?? undefined, sources: json(row, "sources") ?? undefined })));
}

function memberships(rows: readonly SqlRow[]) {
  return [...new Set(rows.flatMap((r) => textOrNull(r, "inbox_entry") ?? []))];
}

export async function setInboxRule(tx: SqlRunner, plugin: string, rule: PluginInboxRule & { enabled: boolean }, now: Date, first?: string) {
  const { type, sources, enabled } = rule;
  const stored = storeRoute(rule, first);
  if (enabled)
    await tx.query(
      `insert into plugin_inbox_types(plugin_id,type,sources,account_id) values($1,$2,$3::text::jsonb,$4)
 on conflict(plugin_id,type) do update set sources=excluded.sources,account_id=excluded.account_id`,
      [plugin, type, stored.sources ? JSON.stringify(stored.sources) : null, rule.account === first ? (first ?? null) : null],
    );
  else await tx.query("delete from plugin_inbox_types where plugin_id=$1 and type=$2", [plugin, type]);
  if (enabled && !sources && !rule.account) return [];
  const { rows } = await tx.query(
    `with removed as (select id,inbox_entry from plugin_events
   where plugin_id=$2 and type=$3 and inbox_entry is not null and not ($4::boolean and ($5::text is null or account_id is not distinct from $5) and
   ($1::text is null or exists(select 1 from jsonb_array_elements($1::text::jsonb) s where source->>'id'=s->>'id' and (s->>'account' is null or s->>'account'=account_id)))) order by id for update)
   update plugin_events e set inbox_entry=null from removed r where e.id=r.id returning r.inbox_entry`,
    [sources ? JSON.stringify(sources) : null, plugin, type, enabled, rule.account ?? null],
  );
  return refresh(tx, memberships(rows), now);
}

/** The grouping key is independent of event type. Hash to bound the size of the index key. */
function group(e: PluginEvent) {
  return sha256Hex(JSON.stringify([e.plugin, ...(e.account ? [e.account.id] : []), e.source?.id, e.key, e.key === undefined ? e.id : null]));
}

async function openGroups(tx: SqlRunner, row: PluginRow, keys: string[], newId: () => string, now: Date) {
  const existing = await tx.query(`select id,event_group,state from inbox_entries where event_group in ${IDS} and state in ('open','later','done') order by id for update`, [idList(keys)]);
  // A later undo must not resurrect a second open row for the same thread.
  const superseded = existing.rows.filter((r) => r.state === "done").map((r) => text(r, "id"));
  if (superseded.length) await tx.query(`update inbox_entries set state='gone',version=version+1,updated_at=$2 where id in ${IDS}`, [idList(superseded), now.toISOString()]);
  const ids = new Map(existing.rows.filter((r) => r.state !== "done").map((r) => [text(r, "event_group"), text(r, "id")]));
  const fresh = keys.filter((key) => !ids.has(key)).map((key) => ({ id: newId(), key }));
  if (fresh.length) {
    await tx.query(
      `insert into inbox_entries(id,key,event_group,kind,request_id,occurrence,revision,interaction_kind,waits,plugin_id,plugin_name,state,event_at,created_at,updated_at)
   select id,'plugin_event/'||id,key,'pending',id,id,1,'plugin_event',false,$2,$3,'open',$4,$4,$4
   from jsonb_to_recordset($1::text::jsonb) as g(id text,key text)`,
      [JSON.stringify(fresh), row.id, row.manifest.name, now.toISOString()],
    );
    for (const v of fresh) ids.set(v.key, v.id);
  }
  return ids;
}

export async function groupEvents(tx: SqlRunner, row: PluginRow, events: PluginEvent[], newId: () => string, now: Date) {
  if (!events.length) return [];
  const rules = new Map((await inboxRules(tx, row.id)).map((r) => [r.type, r]));
  const matching = events
    .filter((e) => {
      const rule = rules.get(e.type);
      return rule && matchesRoute(rule, e);
    })
    .map((event) => ({ event, key: group(event) }));
  if (!matching.length) return [];
  const keys = [...new Set(matching.map((m) => m.key))];
  const folded = await wakeSplitGroups(tx, keys, now);
  const groups = await openGroups(tx, row, keys, newId, now);
  const links = matching.map(({ event, key }) => ({ id: event.id, entry: groups.get(key) }));
  await tx.query(`update plugin_events e set inbox_entry=l.entry from jsonb_to_recordset($1::text::jsonb) as l(id text,entry text) where e.id=l.id`, [JSON.stringify(links)]);
  const versions = await refreshGroups(tx, [...groups.values()], now, true);
  for (const { event, key } of matching) {
    const id = groups.get(key);
    if (id) {
      event.entry = id;
      event.version = versions.get(id);
    }
  }
  return [...versions.keys(), ...folded];
}

/** Lock before reading the members, including when expiry and delivery remove different members concurrently. */
async function refreshGroups(tx: SqlRunner, entries: string[], now: Date, wake: boolean) {
  const ids = idList(entries);
  await tx.query(`select id from inbox_entries where id in ${IDS} order by id for update`, [ids]);
  const { rows } = await tx.query(
    `with latest as (
   select distinct on (inbox_entry) inbox_entry,id,title,happened_at,account_name,
    jsonb_strip_nulls(jsonb_build_object('type',type,'actor',actor->>'name','source',source->>'name','test',test,
        'count',count(*) over(partition by inbox_entry))) as details
   from plugin_events where inbox_entry in ${IDS} order by inbox_entry,id desc
 ), affected as (
   select k.entry,l.id,l.title,l.happened_at,l.account_name,l.details from jsonb_array_elements_text($1::text::jsonb) k(entry) left join latest l on l.inbox_entry=k.entry
 )
 update inbox_entries i set request_id=coalesce(a.id,i.request_id),reason=a.title,event_at=coalesce(a.happened_at,i.event_at),
   plugin_account=a.account_name,event_details=a.details, version=i.version+case when i.event_details is null then 0 else 1 end,
   state=case when a.id is null then 'gone' when $3 and i.state='later' then 'open' else i.state end,
   updated_at=$2 from affected a where i.id=a.entry and i.state<>'gone' returning i.id,i.version`,
    [ids, now.toISOString(), wake],
  );
  return new Map(rows.map((r) => [text(r, "id"), int(r, "version")]));
}

async function refresh(tx: SqlRunner, ids: string[], now: Date) {
  return ids.length ? [...(await refreshGroups(tx, ids, now, false)).keys()] : [];
}

export async function consumeEvents(tx: SqlRunner, events: string[], now: Date) {
  const { rows } = await tx.query(
    `with delivered as (select id,inbox_entry from plugin_events where id in ${IDS} and inbox_entry is not null order by id for update)
   update plugin_events e set inbox_entry=null from delivered d where e.id=d.id returning d.inbox_entry`,
    [idList(events)],
  );
  return refresh(tx, memberships(rows), now);
}

export async function expireEvents(tx: SqlRunner, before: Date, limit: number, now: Date) {
  const { rows } = await tx.query(
    `delete from plugin_events where id in (select id from plugin_events where received_at<$1 order by received_at,id limit $2 for update skip locked)
    returning inbox_entry`,
    [before.toISOString(), limit],
  );
  return { count: rows.length, ids: await refresh(tx, memberships(rows), now) };
}

export async function removeEventGroups(tx: SqlRunner, plugin: string, now: Date) {
  const { rows } = await tx.query(
    `update inbox_entries set state='gone',reason=null,event_details=null,updated_at=$2,version=version+1
    where plugin_id=$1 and interaction_kind='plugin_event' and state<>'gone' returning id`,
    [plugin, now.toISOString()],
  );
  return rows.map((r) => text(r, "id"));
}

/** Keep the original id and its notice on the unseen tail. The handled prefix has its own
 * state and undo version. Lock events before entries, as for delivery and expiry. */
export async function markEventCard(tx: SqlRunner, { entry, through }: { entry: string; through: string }, state: "done" | "later", now: Date, newId: () => string) {
  const { rows } = await tx.query("select id from plugin_events where inbox_entry=$1 and id<=$2 order by id for update", [entry, through]);
  if (!rows.some((r) => r.id === through)) return;
  const [current] = (await tx.query("select version, request_id from inbox_entries where id=$1 and interaction_kind='plugin_event' and state in ('open','later') for update", [entry])).rows;
  if (!current) return;
  if (current.request_id === through) {
    return (await markEntry(tx, { id: entry, version: int(current, "version") }, state, now)) ? entry : undefined;
  }
  const handled = newId();
  await tx.query(
    `insert into inbox_entries(id,key,event_group,kind,request_id,occurrence,revision,interaction_kind,waits,plugin_id,plugin_name,state,event_at,created_at,updated_at)
    select $2,'plugin_event/'||$2,event_group,kind,$3,$2,1,interaction_kind,false,plugin_id,plugin_name,$4,event_at,$5,$5
    from inbox_entries where id=$1`,
    [entry, handled, through, state, now.toISOString()],
  );
  await tx.query("update plugin_events set inbox_entry=$3 where inbox_entry=$1 and id<=$2", [entry, through, handled]);
  await refreshGroups(tx, [entry, handled], now, false);
  return handled;
}

/** A new arrival wakes the parts put off on a frozen card together with the live thread. */
async function wakeSplitGroups(tx: SqlRunner, keys: string[], now: Date) {
  const { rows } = await tx.query(
    `select event_group, min(id) as keep from inbox_entries
    where event_group in ${IDS} and state in ('open','later') group by event_group having count(*)>1`,
    [idList(keys)],
  );
  if (!rows.length) return [];
  const moved = await tx.query(
    `with parts as (
    select i.id, g.keep from inbox_entries i join jsonb_to_recordset($1::text::jsonb) g(event_group text,keep text) using(event_group)
    where i.id<>g.keep and i.state in ('open','later')
  ), members as (
    select e.id,e.inbox_entry,p.keep from plugin_events e join parts p on e.inbox_entry=p.id order by e.id for update of e
  ) update plugin_events e set inbox_entry=m.keep from members m where e.id=m.id returning m.inbox_entry`,
    [JSON.stringify(rows)],
  );
  return refresh(tx, memberships(moved.rows), now);
}
