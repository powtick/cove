import type { PluginEvent } from "@cove/backend/ops";
import { CoveError } from "../data/link";
import { useExtras } from "../detail/extras";
import { sampleCard } from "../inbox/sampleCard";
import { usePluginSample } from "../plugins/sample";
import { type Agent, createSession, restoreSession, type Target } from "../shared";
import { useStore } from "../store";
import type { Destination } from "./destinations";

export function sampleDelivery(domain: string, choice: Destination, { target, agent }: { target: Target; agent: Agent }, events: PluginEvent[], text: string): string {
  const { snap, lang } = useStore.getState();
  const { mode } = choice;
  const fresh = mode === "new_session" || mode === "new_topic";
  const id = fresh ? `delivery-${events[0]?.id}-${snap.sessions.length}` : mode === "topic" ? choice.topic?.lead : choice.session?.id;
  if (!id) throw new CoveError("not_found");
  const title = events[0]?.title ?? "";
  const topic = mode === "new_topic" ? id + "-topic" : undefined;
  const next = fresh ? createSession(snap, { ...target, id, agent, title, ...(topic && { topic }) }) : snap.archived.some((s) => s.id === id) ? restoreSession(snap, id, {}) : snap;
  useStore.setState({ snap: topic ? { ...next, topics: [...(next.topics ?? []), { id: topic, domain, name: title, main: id, open: 1, closed: 0, version: 1 }] } : next });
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
  useExtras.setState((s) => ({ sent: { ...s.sent, [id]: [...(s.sent[id] ?? []), { from: { kind: "you", at: snap.now, device: "" }, text, events: cards }] } }));
  const plugin = events[0]?.plugin;
  const kept = plugin && usePluginSample.getState().kept[plugin];
  if (kept && plugin) {
    const ids = new Set(events.map((e) => e.id));
    usePluginSample.setState((s) => ({ kept: { ...s.kept, [plugin]: { ...kept, events: kept.events.map((e) => (ids.has(e.id) ? { ...e, entry: undefined, session: id } : e)) } } }));
  }
  return id;
}
