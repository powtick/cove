import type { OpResult, PluginEvent } from "@cove/backend/ops";
import { ChevronDown, ChevronLeft, ChevronRight, MessagesSquare } from "lucide-react";
import { useEffect, useState } from "react";
import { runDetached } from "../../../shared/detached";
import { live } from "../data/live";
import { keep, lookUp } from "../data/peers";
import { scoped, unscoped } from "../data/view";
import { Beside, ToSessions } from "../detail/Beside";
import { useWhen } from "../devices/model";
import { useT } from "../i18n";
import { Blocks, Card } from "../inbox/Card";
import { useInbox } from "../inbox/store";
import { Logo } from "../marks/AgentMark";
import { Markdown } from "../md/Markdown";
import { besideOf } from "../panes";
import { ask } from "../plugins/api";
import { failureText } from "../plugins/text";
import { useStore } from "../store";
import { Icon } from "../ui/Icon";
import { IconButton } from "../ui/IconButton";
import { type Choice, targets } from "./destinations";
import { EventComposer } from "./EventComposer";
import { dismissEvent, type Source, useEventPanel } from "./panel";

interface Content {
  info: OpResult<"plugin/get">;
  current: PluginEvent;
  earlier: PluginEvent[];
  previous?: Choice | undefined;
}

async function read(source: Source): Promise<Content | undefined> {
  const { domain, plugin, id } = source;
  const [info, one] = await Promise.all([ask(domain, "plugin/get", { plugin }), ask(domain, "plugin/events", { plugin, event: id, limit: 1 })]);
  const current = one.items[0] ?? source.event;
  if (!current) return;
  const previous = one.previous
    ? await targets(domain, "session", "", undefined, one.previous).then(
        (page) => page.items[0],
        () => undefined,
      )
    : undefined;
  const group: PluginEvent[] = [];
  if (current.entry) {
    let after: string | undefined;
    do {
      const page = await ask(domain, "plugin/events", { plugin, entry: current.entry, after });
      group.push(...page.items);
      after = page.next;
    } while (after);
  }
  group.sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id));
  return { info, current: group[0] ?? current, earlier: group.slice(1), previous };
}

export function EventPanel() {
  const source = useEventPanel((s) => s.source);
  const module = useStore((s) => s.module);
  const t = useT();
  const beside = useStore((s) => besideOf(s)?.id);
  useEffect(() => {
    if (source && source.module !== module) dismissEvent();
  }, [module, source]);
  if (!source || source.module !== module) return null;
  if (beside && source.viewing)
    return <Beside start={<IconButton icon={ChevronLeft} label={t("inbox.backCard")} onClick={useStore.getState().closeBeside} />} action={(pane) => <ToSessions pane={pane} />} />;
  return <Panel key={source.domain + source.id} source={source} />;
}

function Panel({ source }: { source: Source }) {
  const t = useT();
  const { domain, id } = source;
  const [content, setContent] = useState<Content>();
  const [error, setError] = useState<unknown>();
  const [gone, setGone] = useState(false);
  const [editing, edit] = useState(false);
  const [expanded, expand] = useState(false);
  const row = useInbox((s) =>
    s.entries.find((e) => e.domain === domain && e.event && (e.id === source.entry || e.id === content?.current.entry || (unscoped(e.id)?.id === content?.current.entry && !!content?.current.entry))),
  );

  useEffect(() => {
    let current = true;
    runDetached(
      "events.read",
      read({ ...source, id: row?.request ?? source.id }).then(
        (result) => {
          if (current) {
            setContent(result);
            setGone(!result);
          }
        },
        (err) => {
          if (current) setError(err);
        },
      ),
    );
    return () => {
      current = false;
    };
  }, [source, row]);
  useEffect(() => {
    function back(e: KeyboardEvent) {
      if (e.isComposing || !(e.key === "Escape" || (e.metaKey && e.key === "["))) return;
      if (document.querySelector('[role="menu"],[role="dialog"]')) return;
      e.preventDefault();
      e.stopPropagation();
      if (!editing) return dismissEvent();
      edit(false);
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    }
    window.addEventListener("keydown", back, true);
    return () => window.removeEventListener("keydown", back, true);
  }, [editing]);
  const event = content?.current;
  const saved = source.sent ?? event?.session;
  const open = openSession(source);
  const info = content?.info;
  const icon = info?.plugin.icon ?? source.icon;
  const entry = { id, domain, request: id, ...(icon && { pluginIcon: icon }) };
  return (
    <Card
      entry={entry}
      plugin={info?.plugin.name ?? source.name}
      account={info?.plugin.account?.name}
      title={event?.title ?? source.title}
      dismiss={dismissEvent}
      footer={
        <>
          {saved && <Sent domain={domain} session={saved} open={() => open(saved)} />}
          {content && (!saved || row) && !source.sent && (
            <EventComposer
              domain={domain}
              events={[content.current, ...content.earlier]}
              row={row}
              editing={editing}
              edit={edit}
              previous={content.previous}
              prompt={info?.manifest.events.find((e) => e.type === event?.type)?.prompt}
              onSent={(session) => open(session, true)}
            />
          )}
        </>
      }
    >
      {error ? (
        <div role="alert" className="text-err">
          {failureText(t, error, "eventsUI.gone").message}
        </div>
      ) : gone ? (
        t("eventsUI.gone")
      ) : !content ? (
        t("sidebar.loading")
      ) : (
        <>
          <EventBody event={content.current} />
          {content.earlier.length > 0 && (
            <button type="button" className="flex h-hit items-center gap-1 text-small text-text2 hover:text-text" aria-expanded={expanded} onClick={() => expand(!expanded)}>
              <Icon icon={expanded ? ChevronDown : ChevronRight} />
              {t("eventsUI.earlier", { n: content.earlier.length })}
            </button>
          )}
          {expanded &&
            content.earlier.map((item) => (
              <section key={item.id} className="flex flex-col gap-1 border-t border-hair pt-2">
                <h3 className="font-semibold">{item.title}</h3>
                <EventBody event={item} />
              </section>
            ))}
        </>
      )}
    </Card>
  );
}

function Sent({ domain, session, open }: { domain: string; session: string; open: () => void }) {
  const t = useT();
  const [choice, pick] = useState<Choice>();
  useEffect(() => {
    let current = true;
    runDetached(
      "events.sent",
      targets(domain, "session", "", undefined, session).then(
        (result) => {
          if (current) pick(result.items[0]);
        },
        () => undefined,
      ),
    );
    return () => {
      current = false;
    };
  }, [domain, session]);
  return (
    <div className="flex min-w-0 items-center gap-1 text-small text-text2">
      <button type="button" onClick={open} className="flex min-w-0 items-center gap-1 hover:text-text">
        {choice?.agent && (
          <span className="size-icon shrink-0">
            <Logo agent={choice.agent} />
          </span>
        )}
        <span className="truncate">{t("eventsUI.sent", { name: choice?.title || t("detail.untitled") })}</span>
      </button>
      <IconButton
        icon={MessagesSquare}
        label={t("detail.toSessions")}
        onClick={() => {
          dismissEvent();
          useStore.getState().openSession(live ? scoped(domain, session) : session);
        }}
      />
    </div>
  );
}

function EventBody({ event }: { event: PluginEvent }) {
  const t = useT();
  const when = useWhen("exact");
  return (
    <>
      <div className="text-small text-text2">{[event.test && t("plugins.test"), event.actor?.name, event.source?.name, when(event.at)].filter(Boolean).join(" · ")}</div>
      {event.blocks?.length ? <Blocks blocks={event.blocks} /> : <Markdown text={event.body || event.summary || ""} />}
      {event.link && (
        <a href={event.link.url} target="_blank" rel="noreferrer" className="self-start text-link no-underline hover:underline">
          {event.link.label}
        </a>
      )}
    </>
  );
}

function openSession(source: Source) {
  const { domain } = source;
  const open = (session: string, sent = false) => {
    if (useEventPanel.getState().source !== source) return;
    const key = live ? scoped(domain, session) : session;
    const store = useStore.getState();
    if (source.module !== "inbox" && source.module !== "plugins") {
      dismissEvent();
      store.openSession(key);
      return;
    }
    if (live)
      runDetached(
        "events.session",
        lookUp(live, key).then(() => keep(key)),
      );
    useEventPanel.setState({ source: { ...source, viewing: key, ...(sent && { sent: session }) } });
    store.openBeside(key);
  };
  return open;
}
