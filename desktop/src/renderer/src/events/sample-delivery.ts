import type { OpParams, OpResult, PluginEvent } from "@cove/backend/ops";
import { CoveError } from "../data/link";
import { useExtras } from "../detail/extras";
import { sampleCard } from "../inbox/sampleCard";
import { since, usePluginSample } from "../plugins/sample";
import { type Agent, createSession, restoreSession, type Target } from "../shared";
import { useStore } from "../store";
import { nextTopicTime } from "../topics/sample";
import type { Destination } from "./destinations";
import { receiptOf, sampleReceipts } from "./sample";

type Params = OpParams<"plugin/deliver">;

/** The events a hand-over is about, as a hub finds them. */
function chosen(received: readonly PluginEvent[], { entry, through, again, events }: Params): PluginEvent[] {
  if (entry !== undefined && through !== undefined) return since(received, through).filter((e) => e.entry === entry);
  const ids = new Set(events ?? (again === undefined ? [] : sampleReceipts.get(again)?.events));
  return received.filter((e) => ids.has(e.id));
}

export function sampleDelivery(domain: string, plugin: string, params: Params, choice: Destination, { target, agent }: { target: Target; agent: Agent }): OpResult<"plugin/deliver"> {
  const { snap, lang } = useStore.getState();
  const kept = usePluginSample.getState().kept[plugin];
  const events = chosen(kept?.events ?? [], params);
  const [latest] = events;
  if (!kept || !latest) throw new CoveError("not_found");
  // Another device was first.
  const receipt = receiptOf(latest.id);
  if (receipt !== undefined && receipt !== params.again) throw new CoveError("conflict", { session: sampleReceipts.get(receipt)?.session, input_id: receipt });
  const { mode } = choice;
  const fresh = mode === "new_session" || mode === "new_topic";
  const id = fresh ? `delivery-${latest.id}-${snap.sessions.length}` : mode === "topic" ? choice.topic?.lead : choice.session?.id;
  if (!id) throw new CoveError("not_found");
  const { title } = latest;
  const topic = mode === "new_topic" ? id + "-topic" : undefined;
  const next = fresh ? createSession(snap, { ...target, id, agent, title, ...(topic && { topic }) }) : snap.archived.some((s) => s.id === id) ? restoreSession(snap, id, {}) : snap;
  useStore.setState({
    snap: topic ? { ...next, topics: [...(next.topics ?? []), { id: topic, domain, name: title, main: id, created_at: nextTopicTime(snap), open: 1, closed: 0, version: 1 }] } : next,
  });
  const cards = events.map((e) => ({
    id: e.id,
    plugin: e.plugin,
    name: sampleCard(lang).plugin,
    icon: "mail",
    title: e.title,
    at: e.at,
    domain,
    test: !!e.test,
    ...(e.actor && { actor: e.actor.name }),
    ...(e.source && { source: e.source.name }),
  }));
  useExtras.setState((s) => ({ sent: { ...s.sent, [id]: [...(s.sent[id] ?? []), { from: { kind: "you", at: snap.now, device: "" }, text: params.text ?? "", events: cards }] } }));
  const ids = new Set(events.map((e) => e.id));
  sampleReceipts.set(params.request_id, { session: id, events: [...ids] });
  usePluginSample.setState((s) => ({ kept: { ...s.kept, [plugin]: { ...kept, events: kept.events.map((e) => (ids.has(e.id) ? { ...e, entry: undefined, session: id } : e)) } } }));
  return { session: id, input_id: params.request_id };
}
