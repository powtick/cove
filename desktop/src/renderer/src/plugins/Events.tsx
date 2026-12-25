import type { Plugin, PluginEvent, PluginEventType } from "@cove/backend/ops";
import { ChevronLeft, ChevronRight, FlaskConical } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { runDetached } from "../../../shared/detached";
import { useWhen } from "../devices/model";
import { useT } from "../i18n";
import { Markdown } from "../md/Markdown";
import { Icon } from "../ui/Icon";
import { IconButton } from "../ui/IconButton";
import { ask, useEventsChanged, useReady } from "./api";
import { Part, RowFailure } from "./Parts";
import { attempt } from "./store";

const PAGE = 5;

/** The kinds of events a plugin receives; one opens in place to the latest of its kind, a page at a time. */
export function EventTypes({ domain, plugin, types }: { domain: string; plugin: Plugin; types: readonly PluginEventType[] }) {
  const t = useT();
  const [open, setOpen] = useState<string | null>(null);
  if (types.length === 0) return null;
  return (
    <Part title={t("plugins.events")} count={types.length}>
      <ul className="m-0 flex list-none flex-col p-0">
        {types.map((type) => (
          <EventTypeRow key={type.type} domain={domain} plugin={plugin} type={type} open={open === type.type} onToggle={() => setOpen(open === type.type ? null : type.type)} />
        ))}
      </ul>
    </Part>
  );
}

function EventTypeRow({ domain, plugin, type, open, onToggle }: { domain: string; plugin: Plugin; type: PluginEventType; open: boolean; onToggle: () => void }) {
  const t = useT();
  const at = `event:${plugin.id}:${type.type}`;
  const test = async () => {
    if (await attempt(at, () => ask(domain, "plugin/send_test", { plugin: plugin.id, type: type.type }))) if (!open) onToggle();
  };
  return (
    <li className="flex flex-col">
      <div className="group/row relative -mx-1 flex min-h-option items-center gap-1 rounded-row px-1 hover:bg-fill">
        <DisclosureButton label={type.name} open={open} onClick={onToggle} />
        <span className="pointer-events-none min-w-0 flex-1 truncate text-base text-text">{type.name}</span>
        <span className="relative opacity-0 group-focus-within/row:opacity-100 group-hover/row:opacity-100">
          <IconButton icon={FlaskConical} label={t("plugins.sendTest")} onClick={() => runDetached("plugins.test", test())} />
        </span>
        <Chevron open={open} />
      </div>
      <RowFailure at={at} fallback="plugins.errors.test" />
      {open && <Received domain={domain} plugin={plugin} type={type.type} />}
    </li>
  );
}

/** The whole row presses; what else is on it sits above. */
export function DisclosureButton({ label, open, onClick }: { label: string; open: boolean; onClick: () => void }) {
  return (
    <button type="button" aria-label={label} aria-expanded={open} onClick={onClick} className="absolute inset-0 rounded-row outline-none focus-visible:inset-ring focus-visible:inset-ring-ring" />
  );
}

export function Chevron({ open }: { open: boolean }) {
  return <Icon icon={ChevronRight} className={`pointer-events-none size-icon-sm shrink-0 text-text3 ${open ? "rotate-90" : ""}`} />;
}

interface PageOf {
  /** The cursors that led here, the last one this page's own. */
  readonly trail: readonly (string | undefined)[];
  readonly items: readonly PluginEvent[];
  readonly next?: string | undefined;
}

/** The events of one kind, newest first. The first page follows what arrives while it is open. */
function useReceived(domain: string, plugin: string, type: string) {
  const [page, setPage] = useState<PageOf>();
  const ready = useReady(domain);
  const read = useCallback(
    async (trail: PageOf["trail"]) => {
      const after = trail.at(-1);
      const { items, next } = await ask(domain, "plugin/events", { plugin, type, limit: PAGE, ...(after !== undefined && { after }) });
      setPage({ trail, items, next });
    },
    [domain, plugin, type],
  );
  useEffect(() => {
    if (ready) runDetached("plugins.events", read([undefined]));
  }, [ready, read]);
  const first = page === undefined || page.trail.length === 1;
  useEventsChanged(
    domain,
    plugin,
    useCallback(() => {
      if (first) runDetached("plugins.events", read([undefined]));
    }, [first, read]),
  );
  return { page, read };
}

function Received({ domain, plugin, type }: { domain: string; plugin: Plugin; type: string }) {
  const t = useT();
  const { page, read } = useReceived(domain, plugin.id, type);
  const [open, setOpen] = useState<string | null>(null);
  if (!page) return null;
  const { trail, items, next } = page;
  const go = (to: PageOf["trail"]) => {
    setOpen(null);
    runDetached("plugins.events", read(to));
  };
  if (items.length === 0) return <p className="m-0 py-1 pl-2 text-base text-text3">{t("plugins.noEvents")}</p>;
  return (
    <div className="flex flex-col pb-1 pl-2">
      <ul className="m-0 flex list-none flex-col p-0">
        {items.map((event) => (
          <EventRow key={event.id} event={event} open={open === event.id} onToggle={() => setOpen(open === event.id ? null : event.id)} />
        ))}
      </ul>
      {(trail.length > 1 || next !== undefined) && (
        <div className="-mr-1 flex justify-end">
          <IconButton icon={ChevronLeft} label={t("plugins.previous")} disabled={trail.length === 1} onClick={() => go(trail.slice(0, -1))} />
          <IconButton icon={ChevronRight} label={t("plugins.next")} disabled={next === undefined} onClick={() => go([...trail, next])} />
        </div>
      )}
    </div>
  );
}

/** One event: what happened, where, when. Open, its text and link. */
export function EventRow({ event, open, onToggle }: { event: PluginEvent; open: boolean; onToggle: () => void }) {
  const t = useT();
  const when = useWhen();
  return (
    <li className="flex flex-col">
      <div className="relative -mx-1 flex min-h-row items-center gap-2 rounded-row px-1 hover:bg-fill">
        <DisclosureButton label={event.title} open={open} onClick={onToggle} />
        <span className="pointer-events-none flex min-w-0 flex-1 items-center gap-1">
          <span className="min-w-0 truncate text-base text-text">{event.title}</span>
          {event.test && <span className="flex h-tag shrink-0 items-center rounded-tag bg-fill2 px-1 text-caption text-text2">{t("plugins.test")}</span>}
          {event.summary && <span className="min-w-0 flex-1 truncate text-base text-text2">{event.summary}</span>}
        </span>
        {event.source && <span className="pointer-events-none max-w-label shrink-0 truncate text-small text-text2">{event.source.name}</span>}
        <time dateTime={event.at} className="pointer-events-none shrink-0 text-small text-text3 tabular-nums">
          {when(event.at)}
        </time>
      </div>
      {open && (event.body || event.link) && (
        <div className="my-tight flex flex-col gap-1 rounded-row bg-fill px-2 py-1 text-base text-text select-text">
          {event.body && <Markdown text={event.body} />}
          {event.link && (
            <a href={event.link.url} target="_blank" rel="noreferrer" className="self-start text-link no-underline hover:underline">
              {event.link.label}
            </a>
          )}
        </div>
      )}
    </li>
  );
}
