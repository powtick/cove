// Admit a whole plugin page under the task row locks. Only a durable run takes an event out of Inbox.
import { type EventTrigger, eventOf, type PluginEvent } from "../../ops/index.js";
import type { SqlRunner } from "../../platform/db.js";
import { TASK_EVENT_LIMIT, TASK_EVENT_WINDOW_MS } from "../../shared/constants.js";
import { identities, matchesRoute } from "../db/repos/plugin-accounts.js";
import { pluginsById } from "../db/repos/plugins.js";
import { readSettings } from "../db/repos/settings.js";
import { type ArrivalRun, freezeInput, frozenInput, queuedGroups, recentKeys, storeArrivals } from "../db/repos/task-events.js";
import { type EventRun, openRuns, type RunRow } from "../db/repos/task-runs.js";
import { lockEventTasks, setSchedule, type TaskRow } from "../db/repos/tasks.js";
import { getTopic } from "../db/repos/topics.js";
import { prepareMessage } from "../modules/plugins/deliver.js";
import { requestScopeOf } from "../stamp.js";
import { acceptsMessages } from "./launch.js";
import type { SchedulesDeps } from "./service.js";

export interface Admissions {
  accepted: Set<string>;
  tasks: string[];
  changed: string[];
  start: string[];
  warn: string[];
}

function matches(trigger: EventTrigger, e: PluginEvent) {
  return e.plugin === trigger.plugin && !e.actor?.me && trigger.types.includes(e.type) && matchesRoute(trigger, e);
}
function group(data: EventRun) {
  return JSON.stringify([data.plugin, data.account, data.source, data.key]);
}

export async function admitEvents(tx: SqlRunner, events: readonly PluginEvent[], deps: SchedulesDeps): Promise<Admissions> {
  const result: Admissions = { accepted: new Set(), tasks: [], changed: [], start: [], warn: [] };
  const plugin = events[0]?.plugin;
  if (!plugin || (await readSettings(tx))?.automations.value.paused) return result;
  const now = deps.clock.now();
  for (const task of await lockEventTasks(tx, plugin)) {
    const trigger = eventOf(task.triggers);
    if (!trigger) continue;
    const matched = events.filter((e) => matches(trigger, e));
    if (!matched.length) continue;
    await admitTask(tx, task, matched, result, { deps, now });
  }
  return result;
}

/** Resolve at dispatch and freeze the prepared message for restart recovery. */
export async function actionForRun(deps: SchedulesDeps, task: TaskRow, run: RunRow) {
  const { db } = deps;
  const { event } = run;
  return db.transaction(async (tx) => {
    if (event) {
      const frozen = await frozenInput(tx, run.id);
      if (frozen) return { action: frozen };
    }
    let action = task.action;
    if (action.kind === "send" && action.topic) {
      const topic = await getTopic(tx, action.topic);
      if (!topic) return { error: "topic_gone" };
      action = { ...action, session: topic.main_session };
    }
    if (!event) return { action };
    return prepareRun(deps, tx, task, { id: run.id, event, action });
  });
}
async function prepareRun(deps: SchedulesDeps, tx: SqlRunner, task: TaskRow, { id, event, action }: { id: string; event: EventRun; action: TaskRow["action"] }) {
  const [plugin] = await pluginsById(tx, [event.plugin]);
  if (!plugin || (event.account ? !(await identities(tx, plugin)).some((s) => s.account?.id === event.account && s.enabled) : !plugin.enabled)) return { error: "plugin_gone" };
  if (!(await acceptsMessages(tx, action, task.same_session ? (task.session_id ?? undefined) : undefined))) return { error: "invalid_params" };
  const prepared = await prepareMessage(
    tx,
    deps,
    { request_id: id, text: action.prompt, events: event.ids, topic: action.kind === "send" ? action.topic : undefined },
    requestScopeOf({ kind: "task", task: task.id, run: id }),
    id,
  );
  if (!prepared.ok) return { error: prepared.error === "not_found" ? "event_expired" : prepared.error };
  const first = prepared.value.input.parts[0];
  if (first?.type !== "text") throw new Error("missing event text");
  action = { ...action, prompt: first.text };
  await freezeInput(tx, id, action);
  return { action };
}

function overLimit(prior: Map<string, number>, key: string | undefined) {
  if (!key) return false;
  const count = prior.get(key) ?? 0;
  if (count >= TASK_EVENT_LIMIT) return true;
  prior.set(key, count + 1);
  return false;
}
function rateKey(e: PluginEvent) {
  return e.account && e.key ? JSON.stringify([e.account.id, e.key]) : e.key;
}
async function admitTask(tx: SqlRunner, task: TaskRow, matched: PluginEvent[], result: Admissions, { deps, now }: { deps: SchedulesDeps; now: Date }) {
  const open = await openRuns(tx, task.id);
  let slots = open.queued.length ? 0 : task.max_running - open.running;
  const prior = await recentKeys(tx, task.id, new Date(now.getTime() - TASK_EVENT_WINDOW_MS));
  const queued = new Map((await queuedGroups(tx, task.id)).map((r) => [group(r.event), r]));
  const changed = new Map<string, { id: string; event: EventRun }>();
  const created: ArrivalRun[] = [];
  const fresh = new Set<string>();
  for (const e of matched) {
    const event: EventRun = { plugin: e.plugin, account: e.account?.id, source: e.source?.id, key: e.key, ids: [e.id], title: e.title };
    const same = e.key ? queued.get(group(event)) : undefined;
    const full = slots <= 0;
    if (full && task.when_full === "skip") {
      created.push({ id: deps.newId(), event, state: "skipped", reason: "still_running" });
      continue;
    }
    if (same) {
      same.event.ids.push(e.id);
      same.event.title = e.title;
      if (!fresh.has(same.id)) changed.set(same.id, same);
      result.accepted.add(e.id);
      continue;
    }
    const id = deps.newId();
    if (overLimit(prior, rateKey(e))) {
      await setSchedule(tx, task.id, { next_at: undefined, paused_reason: "event_limit" }, now);
      created.push({ id, event, state: "failed", reason: "event_limit" });
      result.accepted.add(e.id);
      result.warn.push(id);
      break;
    }
    const run: ArrivalRun = { id, event, state: full ? "queued" : "running" };
    created.push(run);
    fresh.add(id);
    result.accepted.add(e.id);
    if (!full) {
      slots--;
      result.start.push(id);
    } else if (e.key) queued.set(group(event), run);
  }
  await storeArrivals(tx, task.id, created, [...changed.values()], now);
  result.tasks.push(task.id);
  result.changed.push(...created.map((r) => r.id), ...changed.keys());
}
