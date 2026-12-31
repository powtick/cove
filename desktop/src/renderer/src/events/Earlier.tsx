import type { PluginEvent } from "@cove/backend/ops";
import { useCallback, useState } from "react";
import { Loading, useLate } from "../detail/Loading";
import { useWhen } from "../devices/model";
import { useT } from "../i18n";
import { ask } from "../plugins/api";
import { Chevron, DisclosureButton } from "../plugins/Disclosure";
import { PAGE, Pager, usePages } from "../plugins/Pager";
import { failureText } from "../plugins/text";
import { InlineError } from "../ui/InlineError";
import { Presence } from "../ui/Presence";
import { EventBody } from "./EventBody";

const ROW = "relative flex h-row shrink-0 items-center rounded-row px-1 hover:bg-fill";
/** The rows reach past the text at both sides, also where what unfolds is cut off. */
const UNFOLDED = "step-detail -mx-1";

/** The events that wait with a card's from before it: behind their number, the newest first, a page at a time. */
export function Earlier({ domain, current, count }: { domain: string; current: PluginEvent; count: number }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const { plugin, entry, id: through } = current;
  const read = useCallback((after: string | undefined) => ask(domain, "plugin/events", { plugin, entry, through, limit: PAGE, after }), [domain, plugin, entry, through]);
  const { page, error, turn } = usePages(read, [through]);
  const late = useLate(open && !page);
  const name = t("eventsUI.earlier", { n: count });
  const toggle = () => {
    if (!open && !page) turn();
    setOpen(!open);
  };
  return (
    <section className="flex flex-col">
      <div className={`${ROW} -mx-1 gap-1`}>
        <DisclosureButton label={name} open={open} onClick={toggle} />
        <span className="pointer-events-none min-w-0 flex-1 truncate text-text2">{name}</span>
        <Chevron open={open} />
      </div>
      {/* Opened once there is something to show: at its height, not twice. */}
      <Presence className={UNFOLDED}>
        {open &&
          (page ? (
            <div className="flex flex-col">
              <ul className="m-0 list-none p-0">
                {page.items.map((event) => (
                  <EarlierRow key={event.id} event={event} />
                ))}
              </ul>
              <div className="px-1">
                <Pager page={page} total={count} error={error} turn={turn} />
              </div>
            </div>
          ) : error !== undefined ? (
            <div className="px-1">
              <InlineError {...failureText(t, error, "inbox.readFailed")} />
            </div>
          ) : (
            late && (
              <div className="px-1">
                <Loading label={t("sidebar.loading")} />
              </div>
            )
          ))}
      </Presence>
    </section>
  );
}

function EarlierRow({ event }: { event: PluginEvent }) {
  const when = useWhen();
  const [open, setOpen] = useState(false);
  return (
    <li>
      <div className={`${ROW} gap-2`}>
        <DisclosureButton label={event.title} open={open} onClick={() => setOpen(!open)} />
        <span className="pointer-events-none min-w-0 flex-1 truncate">{event.title}</span>
        <time dateTime={event.at} className="pointer-events-none shrink-0 text-small text-text3 tabular-nums">
          {when(event.at)}
        </time>
      </div>
      <Presence className="step-detail">
        {open && (
          <div className="flex flex-col gap-2 px-1 pb-2">
            <EventBody event={event} />
          </div>
        )}
      </Presence>
    </li>
  );
}
