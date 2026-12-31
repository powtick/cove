import type { PluginEvent } from "@cove/backend/ops";
import en from "@design/fixtures/plugin-events.en.json";
import zh from "@design/fixtures/plugin-events.json";
import type { Matter } from "../shared";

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
    pluginIcon: "mail",
    event: { count, actor: e.actor?.name, source: e.source?.name, type: e.type, test: e.test === true },
  };
}
