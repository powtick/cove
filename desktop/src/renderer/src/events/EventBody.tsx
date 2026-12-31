import type { PluginEvent } from "@cove/backend/ops";
import { useWhen } from "../devices/model";
import { useT } from "../i18n";
import { Blocks } from "../inbox/Blocks";
import { Markdown } from "../md/Markdown";

/** What an event says: who, where and when, its content, and the way to it in the service. */
export function EventBody({ event }: { event: PluginEvent }) {
  const t = useT();
  const when = useWhen("exact");
  return (
    <>
      <div className="text-small text-text2">{[event.test && t("plugins.test"), event.actor?.name || event.actor?.id, event.source?.name, when(event.at)].filter(Boolean).join(" · ")}</div>
      {event.blocks?.length ? <Blocks blocks={event.blocks} /> : <Markdown text={event.body || event.summary || ""} />}
      {event.link && (
        <a href={event.link.url} target="_blank" rel="noreferrer" className="self-start rounded-item text-link no-underline hover:underline">
          {event.link.label}
        </a>
      )}
    </>
  );
}
