import type { OpResult, Plugin, PluginEvent, PluginEventType, PluginInboxRule } from "@cove/backend/ops";
import { ChevronLeft, ChevronRight, FlaskConical } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { runDetached } from "../../../shared/detached";
import { live } from "../data/live";
import { keep, lookUp } from "../data/peers";
import { scoped } from "../data/view";
import { useWhen } from "../devices/model";
import { type Choice, targets } from "../events/destinations";
import { showEvent } from "../events/panel";
import { useT } from "../i18n";
import { Logo } from "../marks/AgentMark";
import { useStore } from "../store";
import { Icon } from "../ui/Icon";
import { IconButton } from "../ui/IconButton";
import { ask, useEventsChanged, useReady } from "./api";
import { EventSettings } from "./EventSettings";
import { Part, RowFailure } from "./Parts";
import { attempt } from "./store";

const PAGE = 10;

/** The kinds of events a plugin receives; one opens in place to the latest of its kind, a page at a time. */
export function EventTypes({ domain, plugin, types, rules }: { domain: string; plugin: Plugin; types: readonly PluginEventType[]; rules: readonly PluginInboxRule[] }) {
  const t = useT();
  const [open, setOpen] = useState<string | null>(null);
  if (types.length === 0) return null;
  return (
    <Part title={t("plugins.events")} count={types.length}>
      <ul className="m-0 flex list-none flex-col p-0">
        {types.map((type) => (
          <EventTypeRow
            key={type.type}
            rule={rules.find((r) => r.type === type.type)}
            domain={domain}
            plugin={plugin}
            type={type}
            open={open === type.type}
            onToggle={() => setOpen(open === type.type ? null : type.type)}
          />
        ))}
      </ul>
    </Part>
  );
}

function EventTypeRow({
  domain,
  plugin,
  type,
  rule,
  open,
  onToggle,
}: {
  domain: string;
  plugin: Plugin;
  type: PluginEventType;
  rule: PluginInboxRule | undefined;
  open: boolean;
  onToggle: () => void;
}) {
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
      {open && <Received domain={domain} plugin={plugin} type={type} rule={rule} />}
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

type Trail = readonly (string | undefined)[];
type PageOf = OpResult<"plugin/events"> & { trail: Trail };

/** Replay the current cursor on arrival, so an older page stays anchored to its first row. */
function useReceived(domain: string, plugin: string, type: string, version: number) {
  const [page, setPage] = useState<PageOf>();
  const trail = useRef<Trail>([undefined]);
  const sequence = useRef(0);
  const ready = useReady(domain);
  const read = useCallback(
    (to: Trail = trail.current) => {
      if (!ready) return;
      const ticket = ++sequence.current;
      trail.current = to;
      runDetached(
        "plugins.events",
        ask(domain, "plugin/events", { plugin, type, limit: PAGE, with_sources: true, after: to.at(-1) }).then((result) => {
          if (ticket === sequence.current) setPage({ ...result, trail: to });
        }),
      );
    },
    [ready, domain, plugin, type],
  );
  const refresh = useCallback(() => read(), [read]);
  // A changed filter may also have removed the pending labels.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reread after each settings change.
  useEffect(refresh, [refresh, version]);
  useEventsChanged(domain, plugin, refresh);
  return { page, read };
}

function Received({ domain, plugin, type, rule }: { domain: string; plugin: Plugin; type: PluginEventType; rule: PluginInboxRule | undefined }) {
  const t = useT();
  const { page, read } = useReceived(domain, plugin.id, type.type, plugin.version);
  const { trail = [undefined], items = [], next, total, sources = [] } = page ?? {};
  const offset = (trail.length - 1) * PAGE;
  const paged = trail.length > 1 || next !== undefined;
  return (
    <div className="flex flex-col pb-1">
      <EventSettings domain={domain} plugin={plugin} type={type} rule={rule} sources={sources} />
      {page && items.length === 0 && <p className="m-0 py-1 text-base text-text3">{t("plugins.noEvents")}</p>}
      <ul className="event-history m-0 list-none p-0" data-paged={paged ? "" : undefined}>
        {items.map((event) => (
          <EventRow key={event.id} domain={domain} plugin={plugin} event={event} />
        ))}
      </ul>
      {paged && (
        <div className="-mr-1 flex items-center justify-end gap-1 text-small text-text3 tabular-nums">
          {total !== undefined && <span>{t("eventsUI.position", { start: offset + 1, end: offset + items.length, total })}</span>}
          <IconButton icon={ChevronLeft} label={t("plugins.previous")} disabled={trail.length === 1} onClick={() => read(trail.slice(0, -1))} />
          <IconButton icon={ChevronRight} label={t("plugins.next")} disabled={next === undefined} onClick={() => read([...trail, next])} />
        </div>
      )}
    </div>
  );
}

function EventRow({ event, domain, plugin }: { event: PluginEvent; domain: string; plugin: Plugin }) {
  const t = useT();
  const when = useWhen();
  return (
    <li className="relative -mx-1 flex h-row items-center gap-1 rounded-row px-1 text-base hover:bg-fill">
      <button
        type="button"
        aria-label={event.title}
        onClick={() => showEvent({ domain, plugin: plugin.id, id: event.id, icon: plugin.icon, name: plugin.name, title: event.title, event })}
        className="absolute inset-0 rounded-row outline-none focus-visible:inset-ring focus-visible:inset-ring-ring"
      />
      <span className="pointer-events-none flex min-w-0 flex-1 items-center gap-1">
        <span className="min-w-0 truncate text-text">{event.title}</span>
        {event.test && <span className="shrink-0 rounded-tag bg-fill2 px-1 text-caption text-text2">{t("plugins.test")}</span>}
        <span className="max-w-time shrink-0 truncate text-text2">{event.actor?.name}</span>
      </span>
      {event.session ? (
        <Handled domain={domain} id={event.session} />
      ) : (
        event.entry && <span className="pointer-events-none shrink-0 rounded-tag bg-fill2 px-1 text-caption text-text2">{t("inbox.todo")}</span>
      )}
      <span className="event-origin pointer-events-none w-time shrink-0 truncate text-small text-text2">{event.source?.name}</span>
      <time dateTime={event.at} className="pointer-events-none w-time shrink-0 truncate text-right text-small text-text3 tabular-nums">
        {when(event.at)}
      </time>
    </li>
  );
}

function Handled({ domain, id }: { domain: string; id: string }) {
  const t = useT();
  const key = live ? scoped(domain, id) : id;
  const session = useStore((s) => s.snap.sessions.find((one) => one.id === key) ?? s.snap.archived.find((one) => one.id === key));
  const [other, setOther] = useState<Choice>();
  useEffect(() => {
    if (session) return;
    let active = true;
    runDetached(
      "plugins.recipient",
      targets(domain, "session", "", undefined, id).then((page) => {
        if (active) setOther(page.items[0]);
      }),
    );
    return () => {
      active = false;
    };
  }, [domain, id, session]);
  const agent = session?.agent ?? other?.agent;
  const visit = async () => {
    if (live && !session) {
      await lookUp(live, key);
      keep(key);
    }
    useStore.getState().openSession(key);
  };
  return (
    <button
      type="button"
      className="relative flex max-w-label shrink-0 items-center gap-tight rounded-tag bg-fill2 px-1 text-small text-text2 hover:text-text"
      onClick={() => runDetached("plugins.session", visit())}
    >
      {agent && (
        <span className="size-icon-sm shrink-0">
          <Logo agent={agent} />
        </span>
      )}
      <span className="truncate">{session?.title || other?.title || t("detail.untitled")}</span>
    </button>
  );
}
