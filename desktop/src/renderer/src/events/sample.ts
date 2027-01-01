import type { OpResult, PluginEvent } from "@cove/backend/ops";
import en from "@design/fixtures/plugin-events.en.json";
import zh from "@design/fixtures/plugin-events.json";
import { hasChat, type Matter, type Snapshot } from "../shared";

export const eventData = (lang: string) => (lang === "zh" ? zh : en);
export const eventDemo = () => typeof location !== "undefined" && new URLSearchParams(location.search).get("card") === "event";
/** A month of mail, the newest first: some of it waits in the inbox, some is with a session. */
export function sampleHistory(lang: string): PluginEvent[] {
  const { type, history } = eventData(lang);
  return history.map(
    ({ at, ...event }, i): PluginEvent => ({
      body: event.title,
      ...(event as Partial<PluginEvent>),
      type: type.type,
      title: event.title,
      id: "event-" + i,
      plugin: "mail",
      at,
      received_at: at,
      ...("entry" in event && { version: 1 }),
    }),
  );
}

/** More topics than the sample's own, to look one up among. */
export const sampleTopics = (lang: string) => (eventDemo() ? eventData(lang).topics : []);

/** The hand-overs from here, the newest last: their events and the session they went to, by receipt. */
export const sampleReceipts = new Map<string, { readonly session: string; readonly events: readonly string[] }>();
export const receiptOf = (event: string) => [...sampleReceipts].findLast(([, { events }]) => events.includes(event))?.[0];

/** What an event can go to, and where the last of its thread went. */
export function sampleDestinations(snap: Snapshot, lang: string, event: PluginEvent, events: readonly PluginEvent[]): NonNullable<OpResult<"plugin/events">["destinations"]> {
  const last = events.find((e) => e.session !== undefined && e.key === event.key && e.source?.id === event.source?.id)?.session;
  const session = [...snap.sessions, ...snap.archived].find((s) => s.id === last);
  const topic = (snap.topics ?? []).find((one) => one.main === last);
  return {
    has_sessions: [...snap.sessions, ...snap.archived].some((s) => hasChat(s.agent)),
    has_topics: (snap.topics ?? []).length + sampleTopics(lang).length > 0,
    previous: topic
      ? { kind: "topic", id: topic.id, title: topic.name, lead: topic.main, ...(session && { repo: session.repo }) }
      : session
        ? { kind: "session", id: session.id, title: session.title, agent: session.agent, device: snap.machines.find((m) => m.id === session.machine)?.name ?? "" }
        : null,
  };
}

export function sampleMatter(e: PluginEvent, pluginName: string, count: number, domain: string): Matter {
  return {
    id: e.entry ?? e.id,
    version: e.version ?? 1,
    domain,
    kind: "pending",
    state: "open",
    waits: false,
    seen: false,
    card: "plugin_event",
    request: e.id,
    title: e.title,
    at: e.at,
    plugin: e.plugin,
    pluginName,
    ...(e.account && { pluginAccount: e.account.name }),
    pluginIcon: "mail",
    event: { count, actor: e.actor?.name, source: e.source?.name, type: e.type, test: e.test === true },
  };
}
