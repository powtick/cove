import { type Ext, isJsonObject } from "@agent-bridge/protocol";

export interface DeliveredEvent {
  domain: string;
  plugin: string;
  id: string;
  name: string;
  icon?: string;
  title: string;
  actor?: string;
  source?: string;
  at: string;
  test: boolean;
}

/** Only the hub's receipt identifies attached events, even when the caption looks like a slash command. */
export function eventDelivery(ext: Ext | undefined, domain: string) {
  const d = isJsonObject(ext?._cove) ? ext._cove.delivery : undefined;
  if (!isJsonObject(d) || typeof d.text !== "string" || !Array.isArray(d.cards)) return;
  const events: DeliveredEvent[] = [];
  for (const c of d.cards) {
    if (!isJsonObject(c)) continue;
    const { id, plugin, name, icon, title, actor, source, at, test } = c;
    if (typeof id === "string" && typeof plugin === "string" && typeof name === "string" && typeof title === "string" && typeof at === "string")
      events.push({
        domain,
        id,
        plugin,
        name,
        title,
        at,
        test: test === true,
        ...(typeof icon === "string" && { icon }),
        ...(typeof actor === "string" && { actor }),
        ...(typeof source === "string" && { source }),
      });
  }
  return { text: d.text, events };
}

export function deliveryPreview(ext: Ext | undefined) {
  const delivery = eventDelivery(ext, "");
  if (delivery) return [delivery.text, ...delivery.events.map((e) => e.title)].filter(Boolean).join(" · ");
}
