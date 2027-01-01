import type { OpResult, Plugin, PluginEvent, PluginEventType } from "@cove/backend/ops";
import { FlaskConical } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { runDetached } from "../../../shared/detached";
import { live } from "../data/live";
import { keep, lookUp } from "../data/peers";
import { scoped } from "../data/view";
import { useWhen } from "../devices/model";
import { type Choice, targets } from "../events/destinations";
import { dismissEvent, showEvent, useEventPanel } from "../events/panel";
import { useT } from "../i18n";
import { Unread } from "../inbox/Card";
import { Logo } from "../marks/AgentMark";
import { useStore } from "../store";
import { DropMenu, MenuItem } from "../ui/ContextMenu";
import { Icon } from "../ui/Icon";
import { IconButton } from "../ui/IconButton";
import { ask, useEventsChanged, useReady } from "./api";
import { Chevron, DisclosureButton } from "./Disclosure";
import { EventSettings, type RuleRead } from "./EventSettings";
import { PAGE, Pager, paged, usePages } from "./Pager";
import { Part, RowFailure } from "./Parts";
import { AccountPicker } from "./PluginMenu";
import { attempt, leaveAt, usePluginPages } from "./store";

/** The kinds of events a plugin receives; one opens in place to the latest of its kind, a page at a time. */
export function EventTypes({ domain, plugin, detail }: { domain: string; plugin: Plugin; detail: OpResult<"plugin/get"> }) {
  const t = useT();
  const open = usePluginPages((s) => s.place.type);
  const types = detail.manifest.events;
  if (types.length === 0) return null;
  return (
    <Part title={t("plugins.events")} count={types.length}>
      <ul className="m-0 flex list-none flex-col p-0">
        {types.map((type) => (
          <EventTypeRow
            key={type.type}
            rule={{ rule: detail.inbox?.find((r) => r.type === type.type), version: detail.plugin.version }}
            domain={domain}
            plugin={plugin}
            type={type}
            open={open === type.type}
            onToggle={() => leaveAt({ type: open === type.type ? undefined : type.type, events: undefined })}
          />
        ))}
      </ul>
    </Part>
  );
}

function EventTypeRow({ domain, plugin, type, rule, open, onToggle }: { domain: string; plugin: Plugin; type: PluginEventType; rule: RuleRead; open: boolean; onToggle: () => void }) {
  const t = useT();
  const at = `event:${plugin.id}:${type.type}`;
  const test = async (account?: string) => {
    if (await attempt(at, () => ask(domain, "plugin/send_test", { plugin: plugin.id, type: type.type, account }))) if (!open) onToggle();
  };
  return (
    <li className="flex flex-col">
      <div className="group/row relative -mx-1 flex min-h-option items-center gap-1 rounded-row px-1 hover:bg-fill">
        <DisclosureButton label={type.name} open={open} onClick={onToggle} />
        <span className="pointer-events-none min-w-0 flex-1 truncate text-base text-text">{type.name}</span>
        <span className="relative opacity-0 group-focus-within/row:opacity-100 group-hover/row:opacity-100">
          {plugin.accounts && plugin.accounts.length > 1 ? (
            <DropMenu
              label={t("plugins.sendTest")}
              trigger={<Icon icon={FlaskConical} />}
              className="flex size-hit items-center justify-center rounded-item text-text2 hover:bg-fill"
              menu={plugin.accounts.map((a) => (
                <MenuItem key={a.slot} onClick={() => runDetached("plugins.test", test(a.id))}>
                  {a.name}
                </MenuItem>
              ))}
            />
          ) : (
            <IconButton icon={FlaskConical} label={t("plugins.sendTest")} onClick={() => runDetached("plugins.test", test(plugin.accounts?.[0]?.id))} />
          )}
        </span>
        <Chevron open={open} />
      </div>
      <RowFailure at={at} fallback="plugins.errors.test" />
      {open && <Received domain={domain} plugin={plugin} type={type} rule={rule} />}
    </li>
  );
}

/** The latest of a kind. What arrives has the page on screen read again by its cursor, so an older one stays where it is. */
function useReceived(domain: string, plugin: Plugin, type: string) {
  const ready = useReady(domain);
  const { id, accounts, version } = plugin;
  const first = usePluginPages.getState().place.events;
  // A refresh can overtake the click. Until a page commits, the list still shows the old account.
  const wanted = useRef(first?.filter);
  const read = useCallback(
    async (after: string | undefined) => {
      const filter = wanted.current;
      const result = await ask(domain, "plugin/events", { plugin: id, type, account: filter, limit: PAGE, with_sources: true, after });
      return { ...result, filter };
    },
    [domain, id, type],
  );
  const { page, error, turn } = usePages(read, [undefined], first);
  useEffect(() => {
    if (page) leaveAt({ events: page });
  }, [page]);
  useEffect(() => {
    if (error !== undefined) wanted.current = page?.filter;
  }, [error, page]);
  const choose = useCallback(
    (account?: string) => {
      wanted.current = account;
      turn([undefined]);
    },
    [turn],
  );
  const refresh = useCallback(() => {
    if (!ready) return;
    const selected = wanted.current;
    if (selected && (!accounts || accounts.length < 2 || !accounts.some((a) => a.id === selected))) choose();
    else if (selected !== usePluginPages.getState().place.events?.filter) turn([undefined]);
    else turn();
  }, [ready, turn, accounts, choose]);
  // A changed filter may also have removed the pending labels.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reread after each settings change.
  useEffect(refresh, [refresh, version]);
  useEventsChanged(domain, id, refresh);
  return { page, error, turn, choose, again: ready ? turn : undefined };
}

function Received({ domain, plugin, type, rule }: { domain: string; plugin: Plugin; type: PluginEventType; rule: RuleRead }) {
  const t = useT();
  const { page, error, turn, choose, again } = useReceived(domain, plugin, type.type);
  const multiple = (plugin.accounts?.length ?? 0) > 1;
  const showAccount = multiple && !page?.filter;
  return (
    <div className="flex flex-col pb-1">
      <EventSettings domain={domain} plugin={plugin} type={type} rule={rule} sources={page?.sources ?? []} />
      {multiple && (
        <div data-filter="">
          <AccountPicker plugin={plugin} value={page?.filter} choose={choose} />
        </div>
      )}
      {!page && <Unread error={error} again={again} />}
      {page?.items.length === 0 && <p className="m-0 py-1 text-base text-text3">{t("plugins.noEvents")}</p>}
      {page && (
        <>
          <ul data-accounts={showAccount ? "" : undefined} className="event-history m-0 list-none p-0" {...paged(page)}>
            {page.items.map((event) => (
              <EventRow key={event.id} domain={domain} plugin={plugin} event={event} showAccount={showAccount} />
            ))}
          </ul>
          <Pager page={page} total={page.total} error={error} turn={turn} />
        </>
      )}
    </div>
  );
}

/** What it says and who, how far it is, where it came from and when, each in its column: a page turned moves none of them. */
function EventRow({ event, domain, plugin, showAccount }: { event: PluginEvent; domain: string; plugin: Plugin; showAccount: boolean }) {
  const t = useT();
  const when = useWhen();
  const on = useEventPanel((s) => s.open.plugins?.row === event.id);
  const { id, title, entry, session, actor, source, at } = event;
  const pending = session === undefined && entry !== undefined && t("inbox.todo");
  return (
    <li data-entry={id} className={`relative -mx-1 flex h-row items-center gap-2 rounded-row px-1 text-base ${on ? "bg-sel" : "hover:bg-fill"}`}>
      <button
        type="button"
        data-row=""
        aria-label={[title, actor?.name, pending].filter(Boolean).join(", ")}
        aria-current={on ? "true" : undefined}
        onClick={() => showEvent({ domain, plugin: plugin.id, id, icon: plugin.icon, name: plugin.name, title, entry, row: id })}
        className="absolute inset-0 rounded-row outline-none focus-visible:inset-ring focus-visible:inset-ring-ring"
      />
      <span className="pointer-events-none flex min-w-0 flex-1 items-center gap-1">
        <span className="min-w-0 truncate text-text">{title}</span>
        {event.test && <span className="shrink-0 rounded-tag bg-fill2 px-1 text-caption text-text2">{t("plugins.test")}</span>}
        <span className="max-w-time shrink-0 truncate text-text2">{actor?.name}</span>
      </span>
      <span className="event-state pointer-events-none flex w-label shrink-0 overflow-hidden text-small text-text2">{session === undefined ? pending : <Handled domain={domain} id={session} />}</span>
      {showAccount && (
        <span className="event-account pointer-events-none w-label shrink-0 truncate text-small text-text2" title={event.account?.name}>
          {event.account?.name}
        </span>
      )}
      <span className="event-origin pointer-events-none w-source shrink-0 truncate text-small text-text2">{source?.name}</span>
      <time dateTime={at} className="pointer-events-none w-time shrink-0 truncate text-right text-small text-text3 tabular-nums">
        {when(at)}
      </time>
    </li>
  );
}

/** The session it went to; it opens in the drawer. */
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
      targets(domain, "session", { session: id }).then((page) => {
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
    dismissEvent();
    useStore.getState().openBeside(key);
  };
  return (
    <button
      type="button"
      className="pointer-events-auto relative flex min-w-0 items-center gap-tight rounded-item outline-none hover:text-text focus-visible:inset-ring focus-visible:inset-ring-ring"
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
