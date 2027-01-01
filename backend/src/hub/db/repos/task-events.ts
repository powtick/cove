// Task row locks protect queue grouping and the rolling limit.
import { type EventTrigger, type TaskAction, TaskActionSchema } from "../../../ops/index.js";
import type { SqlRunner } from "../../../platform/db.js";
import { first, IDS, idList, int, json, text } from "./row.js";
import { type EventRun, EventRunSchema } from "./task-runs.js";

export async function latestMatch(db: SqlRunner, trigger: EventTrigger, id?: string) {
  if (trigger.unavailable) return;
  const row = first(
    (
      await db.query(
        `select id,plugin_id,type,title,account_id,source->>'id' as folder,key from plugin_events
 where plugin_id=$1 and type in ${IDS.replace("$1", "$2")} and ($3::text is null or id=$3)
 and ($4::text is null or exists(select 1 from jsonb_array_elements($4::text::jsonb) s where source->>'id'=s->>'id' and (s->>'account' is null or s->>'account'=account_id))) and ($5::text is null or account_id=$5) and (actor->>'me') is distinct from 'true'
 order by id desc limit 1`,
        [trigger.plugin, idList(trigger.types), id ?? null, trigger.sources ? JSON.stringify(trigger.sources) : null, trigger.account ?? null],
      )
    ).rows,
  );
  return (
    row && {
      plugin: trigger.plugin,
      ...(row.account_id != null && { account: text(row, "account_id") }),
      ids: [text(row, "id")],
      title: text(row, "title"),
      ...(row.folder != null && { source: text(row, "folder") }),
      ...(row.key != null && { key: text(row, "key") }),
    }
  );
}

export async function recentKeys(tx: SqlRunner, task: string, since: Date) {
  const { rows } = await tx.query(
    `select event_data->>'account' as account,event_data->>'key' as key,count(*) as n from task_runs where task_id=$1 and trigger='event'
 and created_at>=$2 and state not in ('skipped') and event_data->>'key' is not null group by event_data->>'account',event_data->>'key'`,
    [task, since.toISOString()],
  );
  return new Map(rows.map((r) => [r.account ? JSON.stringify([r.account, text(r, "key")]) : text(r, "key"), int(r, "n")]));
}

export async function queuedGroups(tx: SqlRunner, task: string) {
  const { rows } = await tx.query("select id,event_data from task_runs where task_id=$1 and state='queued' and trigger='event' and event_data->>'key' is not null order by created_at,id", [task]);
  return rows.map((row) => ({ id: text(row, "id"), event: EventRunSchema.parse(json(row, "event_data")) }));
}
export interface ArrivalRun {
  id: string;
  state: "running" | "queued" | "skipped" | "failed";
  event: EventRun;
  reason?: string;
}
export async function storeArrivals(tx: SqlRunner, task: string, created: ArrivalRun[], changed: { id: string; event: EventRun }[], now: Date) {
  if (created.length)
    await tx.query(
      `insert into task_runs(id,task_id,planned_at,trigger,state,event_data,reason,started_at,finished_at,created_at,updated_at)
 select id,$1,$2,'event',state,event,reason,case when state in ('running','failed') then $2::timestamptz end,case when state in ('skipped','failed') then $2::timestamptz end,$2,$2
 from jsonb_to_recordset($3::text::jsonb) as v(id text,state text,event jsonb,reason text)`,
      [task, now.toISOString(), JSON.stringify(created)],
    );
  if (changed.length)
    await tx.query(
      `update task_runs r set event_data=v.event,updated_at=$2
 from jsonb_to_recordset($1::text::jsonb) as v(id text,event jsonb) where r.id=v.id and r.state='queued'`,
      [JSON.stringify(changed), now.toISOString()],
    );
}

/** Freeze the target and input before dispatch so retries reuse the same request and bytes. */
export async function frozenInput(tx: SqlRunner, run: string) {
  const row = first((await tx.query("select event_input from task_runs where id=$1 and state='running' for update", [run])).rows);
  return row?.event_input ? TaskActionSchema.parse(json(row, "event_input")) : undefined;
}
export async function freezeInput(tx: SqlRunner, run: string, action: TaskAction) {
  await tx.query("update task_runs set event_input=$2::text::jsonb where id=$1", [run, JSON.stringify(action)]);
}
