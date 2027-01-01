// The CLI accepts human names. Save only stable IDs and the last known source labels.
import type { EventTrigger, OpParams, PluginAccount } from "../../ops/index.js";
import type { SqlRunner } from "../../platform/db.js";
import { choices, identify, identities } from "../db/repos/plugin-accounts.js";
import { deliveryEvents } from "../db/repos/plugin-deliveries.js";
import { eventSources } from "../db/repos/plugin-events.js";
import { findPlugin } from "../db/repos/plugins.js";
import { resolveSessionRef } from "../db/repos/session-names.js";
import { topicsNamed } from "../db/repos/topics.js";
import { type Outcome, ok, refuse } from "../outcome.js";

export async function namedTopic(db: SqlRunner, ref: string) {
  const [topic, other] = await topicsNamed(db, ref);
  if (!topic) return refuse("not_found");
  return other && topic.id !== ref ? refuse("conflict", { message: "Several topics have this name. Use the topic ID from cove topic ls." }) : ok(topic);
}

async function sources(db: SqlRunner, plugin: string, types: string[], refs: string[], account?: string): Promise<Outcome<PluginAccount[]>> {
  const found = (await eventSources(db, plugin, types)).filter((s) => !account || s.account === account);
  const list = new Map<string, PluginAccount>();
  for (const ref of refs) {
    const ids = found.filter((s) => s.id === ref);
    if (ids.length > 1) return refuse("conflict", { message: "Choose --account for this source." });
    const exact = ids[0];
    const named = found.filter((s) => s.name === ref);
    if (!exact && named.length > 1) return refuse("conflict", { message: "Several sources have this name. Use a source ID from cove plugin events." });
    const pick = exact ?? named[0] ?? { id: ref, name: ref };
    list.set(pick.id, account ? { ...pick, account } : pick);
  }
  return ok([...list.values()]);
}

export async function eventSourceId(db: SqlRunner, plugin: string, type: string | undefined, ref: string, account?: string) {
  const row = await findPlugin(db, plugin);
  if (!row) return refuse("not_found");
  const slots = account ? await identities(db, row) : [];
  const owner = account ? identify(slots, account)?.account?.id : undefined;
  if (account && !owner) return refuse("invalid_arguments", { reason: "Choose account: " + choices(slots) });
  const selected = await sources(db, row.id, type ? [type] : [], [ref], owner);
  return selected.ok ? ok(selected.value[0]?.id ?? ref) : selected;
}

export async function triggerRefs(db: SqlRunner, event: EventTrigger): Promise<Outcome<EventTrigger>> {
  const p = await findPlugin(db, event.plugin);
  if (!p) return refuse("not_found");
  const slots = await identities(db, p);
  const account = event.account ? identify(slots, event.account)?.account?.id : undefined;
  if (event.account && !account) return refuse("invalid_arguments", { reason: "Choose account: " + choices(slots) });
  const selected =
    event.sources &&
    (await sources(
      db,
      p.id,
      event.types,
      event.sources.map((s) => s.id),
      account,
    ));
  if (selected && !selected.ok) return selected;
  return ok({ ...event, plugin: p.id, ...(account && { account }), ...(selected && { sources: selected.value }) });
}

export async function inboxChange(db: SqlRunner, p: OpParams<"plugin/inbox">): Promise<Outcome<OpParams<"plugin/update">>> {
  const row = await findPlugin(db, p.plugin);
  if (!row) return refuse("not_found");
  const slots = await identities(db, row);
  const account = p.account ? identify(slots, p.account)?.account?.id : undefined;
  if (p.account && !account) return refuse("invalid_arguments", { reason: "Choose account: " + choices(slots) });
  const selected = await sources(db, row.id, [p.type], p.sources ?? [], account);
  if (!selected.ok) return selected;
  return ok({ plugin: row.id, version: row.version, inbox: { enabled: p.enabled, type: p.type, ...(account && { account }), ...(selected.value.length && { sources: selected.value }) } });
}

export async function resolveForward(db: SqlRunner, p: OpParams<"plugin/forward">): Promise<Outcome<OpParams<"plugin/deliver">>> {
  const ids = p.events.map((e) => e.id);
  const rows = await deliveryEvents(db, ids);
  const plugins = new Map<string, string>();
  for (const ref of p.events) {
    const plugin = plugins.get(ref.plugin) ?? (await findPlugin(db, ref.plugin))?.id;
    if (!plugin || !rows.some((r) => r.event.id === ref.id && r.event.plugin === plugin)) return refuse("not_found");
    plugins.set(ref.plugin, plugin);
  }
  let target = p.target;
  if (target.kind === "new_topic") return refuse("invalid_params");
  if (target.kind === "topic") {
    const topic = await namedTopic(db, target.topic);
    if (!topic.ok) return topic;
    target = { kind: "topic", topic: topic.value.id };
  } else if (target.kind === "session") {
    const session = await resolveSessionRef(db, target.session);
    if (!session.ok) return session;
    target = { kind: "session", session: session.value };
  }
  return ok({ ...p, target, events: ids });
}
