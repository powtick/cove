import { ChevronDown, ChevronLeft, ChevronRight, ListTree } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef } from "react";
import { INBOX_OPS } from "../data/ops-state";
import { Beside, ToSessions } from "../detail/Beside";
import { OpsBanner } from "../detail/OpsBanner";
import { useEventPanel } from "../events/panel";
import { useT } from "../i18n";
import { DomainMark } from "../marks/DomainMark";
import { useModuleOn } from "../nav/modules";
import { PageHead } from "../nav/PageHead";
import { useShownDomains } from "../nav/scope";
import { besideOf } from "../panes";
import { inboxView, type MatterRow, type MatterType, scopeOf, TABS, topicOfSession } from "../shared";
import type { Pane } from "../state";
import { useStore } from "../store";
import { ToTopic } from "../topics/ToTopic";
import { DropMenu, MenuItem, MenuSeparator } from "../ui/ContextMenu";
import { Button, Section, Segmented } from "../ui/Form";
import { Icon } from "../ui/Icon";
import { IconButton } from "../ui/IconButton";
import { walkRows } from "../ui/rows";
import { useDrawerFocus } from "./drawer-focus";
import { EntryRow } from "./EntryRow";
import { openEntry } from "./open";
import { PluginDecision } from "./PluginDecision";
import { foldTopic, openDecision, showTab, showType, useInbox } from "./store";

const NAMES: Record<MatterType, string> = { sessions: "nav.sessions", topics: "nav.topics", tasks: "nav.tasks", plugins: "nav.plugins" };

function useView() {
  const snap = useStore((s) => s.snap);
  const scope = useStore((s) => scopeOf(s.snap.domains, s.scope));
  const { entries, tab, type, moves } = useInbox();
  return useMemo(() => inboxView(snap, entries, { tab, type, scope }, moves), [snap, scope, entries, tab, type, moves]);
}

type View = ReturnType<typeof useView>;

/**
 * The inbox (design/inbox.md): what waits for the user, a row each, by what it came from. A row opens its session in
 * the drawer; the page stays. No sidebar: it starts right of the rail.
 */
export function InboxPage() {
  const t = useT();
  const view = useView();
  const beside = useStore((s) => besideOf(s)?.id);
  const viewing = useEventPanel((s) => s.source?.viewing);
  const approval = useInbox((s) => s.approval !== undefined && s.entries.find((entry) => entry.id === s.approval && entry.card === "plugin"));
  const decision = useInbox((s) => (s.approval === undefined ? undefined : s.decisions[s.approval]));
  const notified = useInbox((s) => s.approval !== undefined && s.entries.find((e) => e.id === s.approval && e.event));
  const page = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (notified) openEntry(notified);
  }, [notified]);
  const list = useRef<HTMLDivElement>(null);
  useDrawerFocus(page, approval ? approval.id : undefined, beside !== undefined);
  const { closeBeside } = useStore.getState();
  return (
    <div ref={page} className="relative flex h-full min-w-0 flex-1 bg-canvas">
      <main aria-label={t("nav.inbox")} data-inbox="" className="page flex h-full min-w-0 flex-1 flex-col">
        <PageHead title={t("nav.inbox")}>
          <TypeFilter counts={view.types} />
          <Tabs counts={view.tabs} />
        </PageHead>
        <div className="page-scroll min-h-0 flex-1 overflow-y-auto">
          {/* biome-ignore lint/a11y/noStaticElementInteractions: the rows are buttons; the arrow keys only move the focus among them. */}
          <div ref={list} onKeyDown={(e) => walkRows(e, list.current)} className="page-column flex min-h-full flex-col gap-2">
            <OpsBanner opKey={INBOX_OPS} />
            {view.groups.length === 0 && <Nothing />}
            {view.groups.map((group) => (
              <Section key={group.type} title={t(NAMES[group.type])}>
                {group.type === "topics" ? group.topics.map((topic) => <TopicEntries key={topic.topic.id} {...topic} />) : <Rows rows={group.rows} />}
              </Section>
            ))}
            {view.elsewhere > 0 && (
              <div className="flex">
                <Button tone="ghost" onClick={() => useStore.getState().setScope(null)}>
                  {t("inbox.elsewhere", { n: view.elsewhere })}
                </Button>
              </div>
            )}
          </div>
        </div>
      </main>
      {/* Under the session opened from it the card stays, so Back finds it as it was. */}
      {approval && decision && <PluginDecision key={approval.id + approval.kind} entry={approval} decision={decision} covered={beside !== undefined} />}
      {!viewing && (
        <Beside
          start={approval && <IconButton icon={ChevronLeft} label={t("inbox.backCard")} onClick={closeBeside} />}
          action={(pane) => <Away pane={pane} />}
          onClose={() => {
            openDecision(undefined);
            closeBeside();
          }}
        />
      )}
    </div>
  );
}

function Tabs({ counts }: { counts: View["tabs"] }) {
  const t = useT();
  const tab = useInbox((s) => s.tab);
  return (
    <span className="inbox-tabs flex shrink-0">
      <Segmented value={tab} options={TABS} name={(v) => t(`inbox.${v}`)} count={(v) => counts[v]} onChange={showTab} label={t("nav.inbox")} />
    </span>
  );
}

/** Narrows the page to what came from one place. */
function TypeFilter({ counts }: { counts: View["types"] }) {
  const t = useT();
  const type = useInbox((s) => s.type);
  const topics = useModuleOn("topics");
  const plugins = useModuleOn("plugins");
  const tasks = useModuleOn("automations");
  const types: MatterType[] = ["sessions", ...(topics ? (["topics"] as const) : []), ...(tasks ? (["tasks"] as const) : []), ...(plugins ? (["plugins"] as const) : [])];
  const name = type ? t(NAMES[type]) : t("inbox.allTypes");
  return (
    <span className="flex shrink-0" data-inbox-type={type ?? "all"}>
      <DropMenu
        align="end"
        label={t("nav.labelWith", { name: t("inbox.type"), state: name })}
        className="flex h-button items-center gap-tight rounded-item px-1 text-small whitespace-nowrap hover:bg-fill data-popup-open:bg-fill"
        trigger={
          <>
            <span className={type ? "text-text" : "text-text2"}>{name}</span>
            <Icon icon={ChevronDown} className="size-icon-sm text-text3" />
          </>
        }
        menu={
          <>
            <MenuItem checked={type === null} onClick={() => showType(null)}>
              {t("inbox.allTypes")}
            </MenuItem>
            <MenuSeparator />
            {types.map((of) => (
              <MenuItem key={of} checked={type === of} end={counts[of] > 0 && <span className="text-text3 tabular-nums">{counts[of]}</span>} onClick={() => showType(of)}>
                {t(NAMES[of])}
              </MenuItem>
            ))}
          </>
        }
      />
    </span>
  );
}

function Nothing() {
  const t = useT();
  const { tab, type } = useInbox();
  const none = t(`inbox.none.${tab}`);
  return <p className="m-auto text-center text-base text-text2">{type ? t("inbox.noneOf", { none, type: t(NAMES[type]) }) : none}</p>;
}

/** The rows of a card, one under another. */
function Rows({ rows, inside = false }: { rows: readonly MatterRow[]; inside?: boolean }): ReactNode {
  return (
    <ul className="m-0 list-none divide-y divide-hair2 p-0">
      {rows.map(({ entry, moved }) => (
        <EntryRow key={entry.id} entry={entry} moved={moved} inside={inside} />
      ))}
    </ul>
  );
}

/** A topic's entries, folded behind their number: red while something in it failed. */
function TopicEntries({ topic, rows, count }: View["groups"][number]["topics"][number]) {
  const domains = useShownDomains();
  const domain = domains.length > 1 ? domains.find((d) => d.id === topic.domain) : undefined;
  const open = useInbox((s) => s.open.includes(topic.id));
  const failed = rows.some(({ entry, moved }) => !moved && entry.kind === "error");
  return (
    <div className="divide-y divide-hair2">
      <button
        type="button"
        data-row=""
        data-inbox-topic={topic.id}
        aria-expanded={open}
        title={domain?.name}
        onClick={() => foldTopic(topic.id)}
        className="inbox-topic outline-none hover:bg-fill focus-visible:inset-ring focus-visible:inset-ring-ring"
      >
        <span className="flex w-mark shrink-0 items-center justify-center">{domain ? <DomainMark domain={domain} className="size-mark" /> : <Icon icon={ListTree} className="text-text2" />}</span>
        <span className="min-w-0 flex-1 truncate">{topic.name}</span>
        {count > 0 && <span className={`text-small tabular-nums ${failed ? "text-err" : "text-text2"}`}>{count}</span>}
        <Icon icon={ChevronRight} className={`size-icon-sm text-text3 ${open ? "rotate-90" : ""}`} />
      </button>
      {open && <Rows rows={rows} inside />}
    </div>
  );
}

/** Out of the inbox: to the session's topic, or one in no topic to the sessions page. */
function Away({ pane }: { pane: Pane }) {
  const topic = useStore((s) => topicOfSession(s.snap, pane.id) !== undefined);
  return topic ? <ToTopic session={pane.id} /> : <ToSessions pane={pane} />;
}
