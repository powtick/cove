// The provider's id survives reordering, removal of the original account and a hub rollback.
import * as z from "zod";
import { eventOf, type PluginAccount, PluginAccountSchema, type PluginEvent, TaskTriggerSchema } from "../../../ops/index.js";
import type { SqlRunner } from "../../../platform/db.js";
import { accountRows, type PluginRow } from "./plugins.js";
import { json, text, textOrNull } from "./row.js";

export async function identities(db: SqlRunner, root: PluginRow) {
  const rows = [root, ...(await accountRows(db, [root.id]))];
  const seen = new Set<string>();
  return rows.filter((r) => {
    if (!r.account || seen.has(r.account.id)) return false;
    seen.add(r.account.id);
    return true;
  });
}
export function identify(rows: PluginRow[], ref: string) {
  const named = rows.filter((r) => r.account?.name === ref);
  return rows.find((r) => r.account?.id === ref) ?? (named.length === 1 ? named[0] : undefined);
}
export function choices(rows: PluginRow[]) {
  return rows.map((r) => r.account?.name + " (" + r.account?.id + ")").join(", ");
}

export interface Route {
  account?: string | undefined;
  unavailable?: boolean | undefined;
  sources?: PluginAccount[] | undefined;
}
// Older hubs compare source ids literally. Keep first-account folders intact. An additional
// account or a removed selection needs an opaque list even when no folders were selected.
const prefix = "cove:account:";
export function storeRoute<T extends Route>(rule: T, first?: string) {
  if (!rule.unavailable && !rule.sources && (!rule.account || rule.account === first)) return rule;
  const sources = (rule.sources ?? [{ id: "", name: rule.account ?? "Unavailable" }]).map((s) => {
    const owner = s.account ?? rule.account ?? first;
    if (!rule.unavailable && owner === first && (!rule.account || rule.account === first)) return owner ? { ...s, account: owner } : s;
    return {
      id: prefix + JSON.stringify([rule.account ?? null, s.account ?? null, s.id || null, rule.unavailable ?? false]),
      name: s.name,
    };
  });
  return { ...rule, sources };
}

export function readRoute<T extends Route>(rule: T): T {
  if (!rule.sources) return rule;
  const result = { ...rule };
  const sources: PluginAccount[] = [];
  for (const s of rule.sources) {
    if (!s.id.startsWith(prefix)) {
      sources.push(s);
      continue;
    }
    try {
      const [scope, account, id, removed] = z.tuple([z.string().nullable(), z.string().nullable(), z.string().nullable(), z.boolean()]).parse(JSON.parse(s.id.slice(prefix.length)));
      if (scope) result.account = scope;
      if (removed) result.unavailable = true;
      if (id) sources.push({ id, name: s.name, ...(account && { account }) });
    } catch {
      sources.push(s);
    }
  }
  if (sources.length) result.sources = sources;
  else delete result.sources;
  return result;
}
export function matchesRoute(route: Route, e: PluginEvent) {
  return (
    !route.unavailable && (!route.account || route.account === e.account?.id) && (!route.sources || route.sources.some((s) => s.id === e.source?.id && (!s.account || s.account === e.account?.id)))
  );
}

function boundRoute(input: Route, first?: string, remove?: string): Route | undefined {
  const route = readRoute(input);
  if (!route.sources && !route.account) return;
  const sources = route.sources?.map((s) => (s.account || !first ? s : { ...s, account: route.account ?? first })).filter((s) => !remove || s.account !== remove);
  if ((remove && route.account === remove) || sources?.length === 0) return { unavailable: true };
  return storeRoute({ ...route, sources }, first);
}

async function bindInbox(tx: SqlRunner, plugin: string, first: string | undefined, bind: (r: Route) => Route | undefined) {
  const rules = await tx.query("select type,sources,account_id from plugin_inbox_types where plugin_id=$1 and (sources is not null or account_id is not null) for update", [plugin]);
  for (const r of rules.rows) {
    const v = bind({ account: textOrNull(r, "account_id") ?? undefined, sources: z.array(PluginAccountSchema).nullish().parse(json(r, "sources")) ?? undefined });
    if (v?.unavailable) await tx.query("delete from plugin_inbox_types where plugin_id=$1 and type=$2", [plugin, text(r, "type")]);
    else if (v)
      await tx.query("update plugin_inbox_types set sources=$3::text::jsonb,account_id=$4 where plugin_id=$1 and type=$2", [
        plugin,
        text(r, "type"),
        v.sources ? JSON.stringify(v.sources) : null,
        v.account === first ? (first ?? null) : null,
      ]);
  }
}

/** Bind old single-account filters before a second identity can use them.
 * Removing the last selected account never broadens a route. */
export async function bindRoutes(tx: SqlRunner, plugin: string, first: string | undefined, remove?: string) {
  const bind = (r: Route) => boundRoute(r, first, remove);
  await bindInbox(tx, plugin, first, bind);
  const tasks = await tx.query("select id,triggers from tasks where triggers->0->>'kind'='event' and triggers->0->>'plugin'=$1 order by id for update", [plugin]);
  for (const r of tasks.rows) {
    const t = eventOf(z.array(TaskTriggerSchema).parse(json(r, "triggers")));
    if (!t) continue;
    const v = bind(t);
    if (!v) continue;
    const { account: _, sources: __, ...rest } = t;
    const next = v.unavailable ? storeRoute({ ...rest, unavailable: true }) : { ...t, ...v };
    await tx.query("update tasks set triggers=$2::text::jsonb,version=version+1 where id=$1 and triggers <> $2::text::jsonb", [text(r, "id"), JSON.stringify([next])]);
  }
}

export async function removeHistory(tx: SqlRunner, root: PluginRow, row: PluginRow, now: Date) {
  const provider = row.account?.id;
  if (!provider) return [];
  const params = [root.id, provider, !row.installation, now.toISOString()];
  await bindRoutes(tx, root.id, root.account?.id, provider);
  const events = `plugin_id=$1 and (account_id=$2 or ($3 and account_id is null))`;
  await tx.query(
    `update task_runs set state='skipped',reason='account_removed',finished_at=$4
 where state='queued' and event_data->>'plugin'=$1 and (event_data->>'account'=$2 or ($3 and event_data->>'account' is null))`,
    params,
  );
  const changed = await tx.query(
    `update inbox_entries set state='gone',updated_at=$4,version=version+1
 where id in (select inbox_entry from plugin_events where ${events}) returning id`,
    params,
  );
  await tx.query(`delete from plugin_events where ${events}`, params.slice(0, 3));
  return changed.rows.map((r) => text(r, "id"));
}

export async function bindLegacy(tx: SqlRunner, plugin: PluginRow) {
  if (!plugin.account) return;
  await tx.query("update plugin_events set account_id=$2,account_name=$3 where plugin_id=$1 and account_id is null", [plugin.id, plugin.account.id, plugin.account.name]);
  await tx.query(
    `update inbox_entries i set plugin_account=$2 where plugin_id=$1 and plugin_account is null and
    (exists(select 1 from plugin_events e where e.inbox_entry=i.id and e.account_id=$3)
     or exists(select 1 from plugin_approvals a where a.id=i.request_id and a.snapshot->>'account'=$3))`,
    [plugin.id, plugin.account.name, plugin.account.id],
  );
  await tx.query(
    `update task_runs set event_data=event_data || jsonb_build_object('account',$2::text)
    where state='queued' and event_data->>'plugin'=$1 and event_data->>'account' is null`,
    [plugin.id, plugin.account.id],
  );
  await bindRoutes(tx, plugin.id, plugin.account.id);
}
