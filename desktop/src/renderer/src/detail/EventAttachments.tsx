import type { DeliveredEvent } from "../data/event-delivery";
import { showGivenEvent } from "../events/panel";
import { useT } from "../i18n";
import { PluginIcon } from "../plugins/Parts";
import { clockTime } from "../shared";
import { useStore } from "../store";

export function EventAttachments({ events }: { events: readonly DeliveredEvent[] }) {
  const t = useT();
  const zone = useStore((s) => s.snap.time_zone);
  return events.map((e) => (
    <button type="button" onClick={() => showGivenEvent(e)} key={e.id} data-event-attachment="" className="flex min-w-0 items-center gap-1 rounded-item bg-surface p-1 text-left">
      <PluginIcon domain={e.domain} icon={e.icon} />
      <div className="min-w-0">
        <div className="truncate text-base text-text">{e.title}</div>
        <div className="truncate text-caption text-text3">{[e.test && t("plugins.test"), e.actor, e.source, clockTime(e.at, zone)].filter(Boolean).join(" · ")}</div>
      </div>
    </button>
  ));
}
