import type { PluginEvent } from "@cove/backend/ops";
import en from "@design/fixtures/plugin-events.en.json";
import zh from "@design/fixtures/plugin-events.json";
import type { Matter } from "../shared";

export const eventData = (lang: string) => (lang === "zh" ? zh : en);
export const eventDemo = () => typeof location !== "undefined" && new URLSearchParams(location.search).get("card") === "event";
export function sampleHistory(lang: string): PluginEvent[] {
  const { type, previous, folder } = eventData(lang);
  return Array.from({ length: 13 }, (_, i) => {
    const at = new Date(Date.parse("2026-12-05T09:50:00Z") - i * 600000).toISOString();
    const title = i === 0 ? type.sample.title : i === 1 ? previous : type.sample.title + " #" + (13 - i);
    return {
      ...type.sample,
      title,
      id: "event-" + i,
      plugin: "mail",
      at,
      received_at: at,
      ...(i === 1 && { body: previous }),
      ...(i === 2 && { source: { id: "projects", name: folder } }),
      ...(i < 2 ? { entry: "event-mail", version: 1 } : { key: "thread-" + i }),
    };
  });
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
    pluginIcon: "mail",
    event: { count, actor: e.actor?.name, source: e.source?.name, type: e.type, test: e.test === true },
  };
}
