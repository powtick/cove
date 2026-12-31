import { Check, ChevronDown, MessageSquare, MessagesSquare, Search, SquarePen } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { runDetached } from "../../../shared/detached";
import { Chip } from "../detail/NewSessionTarget";
import { useT } from "../i18n";
import { Logo } from "../marks/AgentMark";
import { useModuleDomains } from "../nav/modules";
import { DropMenu, type MenuActions, MenuItem, SubMenu } from "../ui/ContextMenu";
import { Icon } from "../ui/Icon";
import { type Choice, type Destination, type Kind, type Mode, type Page, targets } from "./destinations";

const labels: Record<Mode, string> = { session: "eventsUI.toSession", topic: "eventsUI.toTopic", new_session: "eventsUI.newSession", new_topic: "eventsUI.newTopic", same: "tasks.same" };

interface Props {
  domain: string;
  value: Destination;
  onChange: (value: Destination) => void;
  automation?: boolean;
}

/** The first menu only names destinations. Preserve both picks while switching between them. */
export function DestinationPicker({ domain, value, onChange, automation = false }: Props) {
  const t = useT();
  const enabled = useModuleDomains("topics");
  const topics = !enabled || enabled.includes(domain);
  const [pages, setPages] = useState<Partial<Record<Kind, Page>>>({});
  const second = useRef<HTMLButtonElement>(null);
  const auto = useRef(false);
  const { mode } = value;
  useEffect(() => {
    let current = true;
    setPages({});
    const load = (kind: Kind, query = "") =>
      targets(domain, kind, query).then(
        (page) => {
          if (current) setPages((old) => ({ ...old, [kind]: page }));
        },
        () => undefined,
      );
    runDetached("events.destinations", load("session"));
    if (topics) runDetached("events.topics", load("topic"));
    return () => {
      current = false;
    };
  }, [domain, topics]);
  const pick = (next: Mode) => {
    auto.current = next === "topic" || next === "session";
    onChange({ ...value, mode: next });
  };
  const item = (next: Mode, label: string) => (
    <MenuItem checked={mode === next} onClick={() => pick(next)}>
      {t(label)}
    </MenuItem>
  );
  const existing = (kind: Kind) => (pages[kind]?.items.length || pages[kind]?.archivedOnly || value[kind] ? item(kind, automation ? labels[kind] : "eventsUI.existing") : null);
  const branch = (kind: Kind, newKind: Mode) => (
    <SubMenu
      icon={kind === "topic" ? MessagesSquare : MessageSquare}
      checked={mode === kind || mode === newKind}
      label={t("eventsUI." + kind)}
      menu={
        <>
          {item(newKind, "eventsUI.new")}
          {existing(kind)}
        </>
      }
    />
  );
  const menu = automation ? (
    <>
      {item("new_session", "tasks.everyNew")}
      {item("same", "tasks.same")}
      {existing("session")}
      {topics && existing("topic")}
    </>
  ) : (
    <>
      {branch("session", "new_session")}
      {topics && branch("topic", "new_topic")}
    </>
  );
  const label = t(automation && mode === "new_session" ? "tasks.everyNew" : labels[mode]);
  const kind = mode === "session" || mode === "topic" ? mode : null;
  const choice = kind ? value[kind] : undefined;
  const title = choice?.title || t(kind === "topic" ? "eventsUI.chooseTopic" : "eventsUI.chooseSession");
  const actions = useRef<MenuActions>(null);
  return (
    <>
      <DropMenu
        label={automation ? t("tasks.session") : label}
        trigger={<Chip icon={mode === "new_session" ? SquarePen : mode === "session" || mode === "same" ? MessageSquare : MessagesSquare} text={label} />}
        menu={menu}
        onClosed={() => {
          if (auto.current) {
            auto.current = false;
            second.current?.click();
          }
        }}
      />
      {kind && (
        <DropMenu
          key={kind}
          actions={actions}
          triggerRef={second}
          label={title}
          className="min-w-0 max-w-full"
          trigger={
            <span className="flex h-hit min-w-0 items-center gap-tight rounded-item px-1 text-small text-text2 hover:bg-fill">
              <Mark choice={choice} />
              <span className="truncate">{title}</span>
              <Icon icon={ChevronDown} className="size-icon-sm shrink-0" />
            </span>
          }
          menu={
            <Results
              domain={domain}
              kind={kind}
              initial={pages[kind]}
              selected={choice?.id}
              onPick={(hit) => {
                onChange({ ...value, [kind]: hit });
                actions.current?.close();
              }}
            />
          }
        />
      )}
    </>
  );
}

function Mark({ choice }: { choice: Choice | undefined }) {
  return choice?.agent ? (
    <span className="size-icon shrink-0">
      <Logo agent={choice.agent} />
    </span>
  ) : null;
}

function Results({ domain, kind, selected, initial, onPick }: { domain: string; kind: Kind; selected: string | undefined; initial: Page | undefined; onPick: (hit: Choice) => void }) {
  const t = useT();
  const [query, setQuery] = useState("");
  const [page, setPage] = useState<Page | undefined>(initial);
  const [failed, setFailed] = useState(false);
  const [active, setActive] = useState(0);
  const field = useRef<HTMLInputElement>(null);
  const picked = useRef<HTMLButtonElement>(null);
  const busy = useRef(false);
  const seq = useRef(0);
  const hits = page?.items ?? [];
  useEffect(() => {
    const token = ++seq.current;
    setActive(0);
    setFailed(false);
    busy.current = false;
    if (!query && initial) {
      setPage(initial);
      return;
    }
    setPage(undefined);
    const timer = window.setTimeout(
      () =>
        runDetached(
          "events.search",
          targets(domain, kind, query).then(
            (result) => {
              if (token === seq.current) setPage(result);
            },
            () => {
              if (token === seq.current) setFailed(true);
            },
          ),
        ),
      120,
    );
    return () => window.clearTimeout(timer);
  }, [query, domain, kind, initial]);
  const more = () => {
    if (!page?.next || busy.current) return;
    const token = seq.current;
    busy.current = true;
    runDetached(
      "events.more",
      targets(domain, kind, query, page.next).then(
        (next) => {
          if (token !== seq.current) return;
          busy.current = false;
          const ids = new Set(hits.map((h) => h.id));
          setPage({ items: [...hits, ...next.items.filter((h) => !ids.has(h.id))], next: next.next });
        },
        () => {
          if (token === seq.current) {
            busy.current = false;
            setFailed(true);
          }
        },
      ),
    );
  };
  useEffect(() => {
    const input = field.current;
    input?.focus({ preventScroll: true });
    function key(e: KeyboardEvent) {
      if (!input || input.closest("[data-ending-style]") || e.isComposing || e.metaKey || e.ctrlKey || e.key === "Tab" || e.key === "Escape") return;
      e.stopPropagation();
      if (e.key === "Enter") {
        e.preventDefault();
        const hit = hits[active];
        if (hit) onPick(hit);
      }
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        setActive((i) => Math.max(0, Math.min(hits.length - 1, i + (e.key === "ArrowDown" ? 1 : -1))));
      }
    }
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [hits, active, onPick]);
  useEffect(() => {
    if (hits[active]) picked.current?.scrollIntoView({ block: "nearest" });
  }, [active, hits]);
  return (
    <div className="flex w-dialog max-w-full flex-col" data-destination-list={kind}>
      <label className="flex h-menu-item items-center gap-1 px-1 text-text2">
        <Icon icon={Search} />
        <input
          ref={field}
          type="search"
          aria-label={t("sidebar.search")}
          // design-lint: allow H13 (the search control of the existing destination list)
          placeholder={t("sidebar.search")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className="min-w-0 flex-1 bg-transparent text-text outline-none"
        />
      </label>
      <div
        className="event-targets overflow-y-auto"
        onScroll={(e) => {
          const a = e.currentTarget;
          if (a.scrollTop + a.clientHeight >= a.scrollHeight - 1) more();
        }}
      >
        {hits.map((hit, i) => (
          <button
            type="button"
            key={hit.id}
            ref={i === active ? picked : null}
            role="menuitem"
            tabIndex={-1}
            onClick={() => onPick(hit)}
            onPointerMove={() => setActive(i)}
            className={`flex h-menu-item w-full items-center gap-1 rounded-item px-1 text-left ${i === active ? "bg-sel" : ""}`}
          >
            <Mark choice={hit} />
            <span className="min-w-0 flex-1 truncate">{hit.title || t("detail.untitled")}</span>
            <span className="max-w-label truncate text-text3">{hit.detail}</span>
            {hit.id === selected && <Icon icon={Check} />}
          </button>
        ))}
        {failed ? (
          <div role="alert" className="px-1 text-err">
            {t("plugins.errors.change")}
          </div>
        ) : (
          hits.length === 0 && (
            <div role="status" className="px-1 text-text3">
              {t(!page ? "sidebar.loading" : kind === "topic" ? "eventsUI.noTopic" : "eventsUI.noSession")}
            </div>
          )
        )}
      </div>
    </div>
  );
}
