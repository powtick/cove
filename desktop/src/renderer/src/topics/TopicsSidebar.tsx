import { ListTree, Plus, Waypoints } from "lucide-react";
import { type CSSProperties, type KeyboardEvent, type PointerEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { edgeFades } from "../detail/scroll";
import { useT } from "../i18n";
import { DomainMark } from "../marks/DomainMark";
import { NavRow } from "../nav/NavRow";
import { useShownDomains } from "../nav/scope";
import { orderKey, type Topic, topicOf } from "../shared";
import { ListMoves } from "../sidebar/ListMoves";
import { useLayout } from "../sidebar/layout";
import { SidebarHead, type SidebarVariant } from "../sidebar/SidebarHead";
import { beginBlockDrag, type DragView, liftOf, rowTops, useSettle } from "../sidebar/tree-drag";
import { useStore } from "../store";
import { ContextMenu } from "../ui/ContextMenu";
import { Icon } from "../ui/Icon";
import { walkRows } from "../ui/rows";
import { DispatchTree, treeMenu } from "./DispatchTree";
import { askTopic, renameTopic } from "./edit";
import { TopicMark } from "./TopicMark";
import { TopicMenu } from "./TopicMenu";
import { Fold, RowActions, RowEnd } from "./TopicRows";
import { useTopics } from "./use-topics";

/** The least the list of topics keeps, and what it leaves the tree under it. */
const LIST_MIN = 64;
const TREE_MIN = 120;
const STEP = 8;

/**
 * The topics sidebar (topics §2): “New Topic” and the graph; the shown domains' topics, those with nothing open folded
 * away under “Ended”; and under a line that can be dragged, who sent out whom in the topic on screen. One context menu
 * serves the topics and the sessions. ↑ ↓ go through the rows.
 */
export function TopicsSidebar({ variant }: { variant: SidebarVariant }) {
  const t = useT();
  const { going, over, none, all, visible } = useTopics();
  const page = useStore((s) => s.topicPage);
  const topic = useStore((s) => (page.kind === "topic" || page.kind === "replace" ? topicOf(s.snap, page.id) : undefined));
  const { openGraph } = useStore.getState();
  const [overOpen, setOverOpen] = useState(false);
  const [height, setHeight] = useState<number | null>(null);
  const [menuAt, setMenuAt] = useState<{ topic?: string | undefined; session?: string | undefined }>({});
  const later = useRef<(() => void) | null>(null);
  const area = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => edgeFades(list.current), []);
  useEffect(() => {
    if (variant === "overlay") area.current?.querySelector<HTMLElement>("[data-row][aria-current]")?.focus({ preventScroll: true });
  }, [variant]);
  const open = topic?.id;
  useLayoutEffect(() => {
    if (open) list.current?.querySelector(`[data-topic="${CSS.escape(open)}"]`)?.scrollIntoView({ block: "nearest" });
  }, [open]);
  const [drag, setDrag] = useState<DragView | null>(null);
  const [said, say] = useState("");
  const settleFrom = useSettle(list);
  const focus = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (focus.current) {
      focus.current.focus({ preventScroll: true });
      focus.current.scrollIntoView({ block: "nearest" });
      focus.current = null;
    }
  });
  const move = (from: number, slot: number) => {
    const topic = going[from];
    if (!topic || !useLayout.getState().move(orderKey.topics(), all, visible, from, slot)) return;
    say(t("sidebar.moved", { name: topic.name, n: slot + 1, count: going.length }));
  };
  const step = (from: number, by: number) => {
    if (!going[from] || !going[from + by]) return;
    settleFrom.current = rowTops(list.current);
    focus.current = list.current?.querySelectorAll<HTMLElement>("[data-slot] [data-row]")[from] ?? null;
    move(from, from + by);
  };
  const press = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || e.ctrlKey || e.metaKey || useStore.getState().renamingTopic || !(e.target instanceof Element)) return;
    const row = e.target.closest<HTMLElement>("[data-row]")?.closest<HTMLElement>("[data-slot]");
    if (!row) return;
    const scroll = e.currentTarget;
    const top = scroll.getBoundingClientRect().top - scroll.scrollTop;
    const slots = [...scroll.querySelectorAll<HTMLElement>("[data-slot]")];
    const from = slots.indexOf(row);
    const blocks = slots.map((el) => ({ top: el.getBoundingClientRect().top - top, size: el.offsetHeight }));
    beginBlockDrag(e, { blocks, ranges: slots.map((_, i) => [i, i]), from, setDrag, settleFrom, move: (slot) => move(from, slot) });
  };
  const liveRow = (it: Topic, i: number) => {
    const lift = liftOf(drag, i);
    const by = drag?.shift && i >= drag.shift.from && i <= drag.shift.to ? drag.shift.by : 0;
    const style: CSSProperties & Record<"--row-start", string> = { "--row-start": "0px", transform: lift ? undefined : `translateY(${by}px)` };
    return (
      <div key={it.id} className="relative" role="none" data-slot={it.id} data-lift={lift} style={style}>
        <TopicRow topic={it} selected={it.id === open} faded={false} />
        <ListMoves name={it.name} at={i} count={going.length} step={(by) => step(i, by)} />
      </div>
    );
  };
  const asked = useStore((s) => (menuAt.topic === undefined ? undefined : topicOf(s.snap, menuAt.topic)));
  return (
    <>
      <SidebarHead variant={variant}>
        <h1 className="m-0 flex h-hit min-w-0 flex-1 items-center truncate px-1 text-title text-text">{t("nav.topics")}</h1>
      </SidebarHead>
      <div className="flex shrink-0 flex-col pb-1">
        <NavRow icon={Plus} label={t("topics.new")} selected={page.kind === "new"} onClick={askTopic} />
        {!none && variant !== "page" && <NavRow icon={Waypoints} label={t("topics.graph")} selected={page.kind === "graph"} onClick={openGraph} />}
      </div>
      <ContextMenu
        className="flex min-h-0 flex-1 flex-col"
        canOpen={(target) => {
          const at = target?.closest<HTMLElement>("[data-topic], [data-session]");
          if (!at || target?.closest("input")) return false;
          setMenuAt({ topic: at.dataset.topic, session: at.dataset.session });
          return true;
        }}
        onClosed={() => {
          const next = later.current;
          later.current = null;
          if (next) setTimeout(next, 0);
        }}
        menu={asked ? <TopicMenu topic={asked} later={(run) => (later.current = run)} /> : menuAt.session ? treeMenu(menuAt.session, (run) => (later.current = run)) : null}
      >
        {/* biome-ignore lint/a11y/noStaticElementInteractions: the rows are buttons; the arrow keys only move the focus among them. */}
        <div ref={area} onKeyDown={(e) => walk(e, area.current, visible, step)} className="flex min-h-0 flex-1 flex-col">
          {/* biome-ignore lint/a11y/useSemanticElements: rows with buttons and menus of their own; a <ul> brings nothing but its marker. */}
          <div
            ref={list}
            role="list"
            aria-label={t("nav.topics")}
            data-topic-list=""
            onPointerDown={press}
            className={`tree-scroll min-h-0 overflow-y-auto pb-1 ${topic ? "topic-list" : "flex-1"}`}
            style={topic && height !== null ? { maxHeight: height } : undefined}
          >
            {going.map(liveRow)}
            {over.length > 0 && (
              <Fold icon={ListTree} name={t("topics.over")} count={over.length} open={overOpen} onToggle={() => setOverOpen(!overOpen)}>
                {over.map((it) => (
                  <TopicRow key={it.id} topic={it} selected={it.id === open} faded />
                ))}
              </Fold>
            )}
          </div>
          {topic && (
            <>
              <Divider list={list.current} area={area.current} onHeight={setHeight} />
              <DispatchTree key={topic.id} topic={topic} />
            </>
          )}
        </div>
      </ContextMenu>
      <span role="status" className="sr-only">
        {said}
      </span>
    </>
  );
}

/** ↑ and ↓ go to the row above and below; ← folds the sessions a session sent out, → opens them again. */
function walk(e: KeyboardEvent, area: HTMLElement | null, visible: string[], step: (index: number, by: number) => void) {
  if (!(e.target instanceof HTMLElement) || !e.target.matches("[data-row]")) return;
  if (e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
    const id = e.target.closest<HTMLElement>("[data-slot]")?.dataset.slot;
    e.preventDefault();
    if (id) step(visible.indexOf(id), e.key === "ArrowUp" ? -1 : 1);
    return;
  }
  if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
    const fold = e.target.closest("[data-session]")?.querySelector<HTMLElement>(`[data-sent-out][aria-expanded=${e.key === "ArrowLeft"}]`);
    if (fold) e.preventDefault();
    return fold?.click();
  }
  walkRows(e, area);
}

/** A topic: its domain's logo while several domains are shown, its name, and what in it needs the user. */
function TopicRow({ topic, selected, faded }: { topic: Topic; selected: boolean; faded: boolean }) {
  const domains = useShownDomains();
  const domain = domains.length > 1 ? domains.find((d) => d.id === topic.domain) : undefined;
  const renaming = useStore((s) => s.renamingTopic === topic.id);
  const { openTopic } = useStore.getState();
  const mark = (
    <span className="flex w-icon shrink-0 items-center justify-center">{domain ? <DomainMark domain={domain} className="size-mark" /> : <Icon icon={ListTree} className="text-text3" />}</span>
  );
  return (
    // biome-ignore lint/a11y/useSemanticElements: rows with a button and their own menu; an <li> brings nothing but its marker.
    <div role="listitem" data-topic={topic.id} className={`group/row relative mx-1 flex h-row items-center rounded-row ${selected ? "bg-sel" : "hover:bg-fill"}`}>
      {renaming ? (
        <span className="flex min-w-0 flex-1 items-center gap-1 px-1">
          {mark}
          <TopicName topic={topic} />
        </span>
      ) : (
        <button
          type="button"
          data-row=""
          aria-current={selected ? "page" : undefined}
          title={domain?.name}
          onClick={() => openTopic(topic.id)}
          className="flex h-full min-w-0 flex-1 items-center gap-1 rounded-row px-1 text-left text-base outline-none focus-visible:inset-ring focus-visible:inset-ring-ring"
        >
          {mark}
          <span className={`min-w-0 flex-1 truncate ${faded && !selected ? "text-text2" : "text-text"}`}>{topic.name}</span>
          <RowEnd>
            <TopicMark topic={topic} />
          </RowEnd>
        </button>
      )}
      {!renaming && <RowActions />}
    </div>
  );
}

/** In-place rename, as a session's: Enter keeps, Esc drops, leaving the field keeps. */
function TopicName({ topic }: { topic: Topic }) {
  const t = useT();
  const field = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => field.current?.select(), []);
  return (
    <input
      ref={field}
      // biome-ignore lint/a11y/noAutofocus: the row turned into a field to type in.
      autoFocus
      defaultValue={topic.name}
      aria-label={t("topics.name")}
      spellCheck={false}
      autoComplete="off"
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Enter") renameTopic(topic.id, e.currentTarget.value);
        else if (e.key === "Escape") useStore.getState().renameTopic(null);
      }}
      onBlur={(e) => {
        if (useStore.getState().renamingTopic === topic.id) renameTopic(topic.id, e.currentTarget.value);
      }}
      className="-ml-1 h-tag min-w-0 flex-1 rounded-item bg-fill2 px-1 text-base text-text outline-none inset-ring inset-ring-ring"
    />
  );
}

/** The line between the topics and the tree: dragged up and down, double-click for the default, ↑ ↓ with the keyboard. */
function Divider({ list, area, onHeight }: { list: HTMLElement | null; area: HTMLElement | null; onHeight: (height: number | null) => void }) {
  const t = useT();
  const drag = useRef<{ y: number; height: number } | null>(null);
  const to = (height: number) => {
    if (list && area) onHeight(Math.round(Math.max(LIST_MIN, Math.min(height, list.scrollHeight, area.clientHeight - TREE_MIN))));
  };
  const end = (e: { currentTarget: HTMLElement }) => {
    drag.current = null;
    delete e.currentTarget.dataset.dragging;
  };
  return (
    // biome-ignore lint/a11y/useSemanticElements: an <hr> cannot take focus or be dragged; this is the ARIA window splitter pattern.
    <div
      role="separator"
      aria-orientation="horizontal"
      aria-label={t("topics.resizeList")}
      aria-valuenow={list?.offsetHeight ?? 0}
      tabIndex={0}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { y: e.clientY, height: list?.offsetHeight ?? 0 };
        e.currentTarget.dataset.dragging = "";
      }}
      onPointerMove={(e) => {
        if (drag.current) to(drag.current.height + e.clientY - drag.current.y);
      }}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
      onDoubleClick={() => onHeight(null)}
      onKeyDown={(e) => {
        if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
        e.preventDefault();
        to((list?.offsetHeight ?? 0) + (e.key === "ArrowDown" ? STEP : -STEP));
      }}
      className="topic-divider no-drag"
    />
  );
}
