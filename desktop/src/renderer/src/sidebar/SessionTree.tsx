import { defaultRangeExtractor, type Range, useVirtualizer, type VirtualItem } from "@tanstack/react-virtual";
import { type CSSProperties, type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import "@design/interaction/list-drag.css";
import { runDetached } from "../../../shared/detached";
import { hasMoreArchive, loadArchiveForReadyDomains, useListsState } from "../data/lists-state";
import { live } from "../data/live";
import { edgeFades } from "../detail/scroll";
import { useT } from "../i18n";
import { rowDomId, useRows } from "../rows";
import { hasChat, type NavRow, SIZE, scopeOf, sortableOf, TOUCH } from "../shared";
import type { NewFrom } from "../state";
import { useStore } from "../store";
import { ContextMenu } from "../ui/ContextMenu";
import { useLayout } from "./layout";
import { PLACE_HEIGHT, PlaceNow } from "./PlaceNow";
import { ProjectFailure } from "./ProjectFailure";
import { rowMenu, useRowMenu } from "./RowMenu";
import { ArchiveRow, BranchRow, DeviceRow, GroupRow, MoreRow, PinsRow, type RowState, TopicsRow } from "./Rows";
import { ArchivedRow, SessionRow } from "./SessionRow";
import { type DragView, liftOf, rowTops, useListDrag, useSettle } from "./tree-drag";
import { foldable, nameOf, type TreeKeys, treeKeys } from "./tree-keys";

export const TREE_ID = "session-tree";

/**
 * The session list (components §1): Pinned, then each device's repositories, worktrees and sessions, the sessions in
 * topics, then the archive. Virtualized; one context menu for the whole list. Keyboard: ↑↓ move, Enter opens or folds, ← → fold, unfold
 * and climb, ⌥↑ ⌥↓ move the row among its siblings. A row dragged with the mouse moves with everything under it, only
 * among its siblings; the order and pins are this window's own (layout.ts).
 */
export function SessionTree() {
  const t = useT();
  const { nav, rows, searching, searchLoading, elsewhere } = useRows();
  const scope = useStore((s) => scopeOf(s.snap.domains, s.scope));
  const layout = useLayout((s) => s.layout);
  const narrow = useStore((s) => s.tier === "narrow");
  const cursor = useStore((s) => s.cursor);
  const openId = useStore((s) => (s.module === "sessions" && s.detail.kind === "session" ? s.detail.id : null));
  const query = useStore((s) => s.query);
  const archiveOpen = useStore((s) => s.archiveOpen);
  const renaming = useStore((s) => s.renaming !== null);
  const archiveState = useListsState((s) => s.archive);
  const moreArchive = live !== null && archiveOpen && !searching && hasMoreArchive(archiveState, scope);
  const archiveLoading = Object.values(archiveState).some((e) => e.loading);
  const { setCursor, setExpanded, setArchiveOpen, setRepo, openSession, newSession } = useStore.getState();

  const scrollRef = useRef<HTMLDivElement>(null);
  const settleFrom = useSettle(scrollRef);
  const [said, setSaid] = useState("");
  const [pressed, beginPress] = useTreePress();
  const [drag, setDrag] = useState<DragView | null>(null);
  const { virtualizer, heightOf } = useTreeScroll(rows, narrow, openId, scrollRef, drag);
  useEffect(() => edgeFades(scrollRef.current), []);

  useTopOnFilter(scope, scrollRef);

  // Where the cursor is; if its row went away (closed, filtered out), the row now at the same place.
  const lastIndex = useRef(0);
  const found = cursor ? rows.findIndex((r) => r.key === cursor) : -1;
  if (found >= 0) lastIndex.current = found;

  const stops = rows.map((_, i) => i);
  const moveTo = (index: number | undefined) => {
    if (index === undefined) return;
    const row = rows[index];
    if (!row) return;
    setCursor(row.key);
    virtualizer.scrollToIndex(index, { align: "auto" });
  };

  const activate = (row: NavRow) => {
    if (row.kind === "session" || row.kind === "archived") openSession(row.node.session.id, row.kind === "session" && !hasChat(row.node.session.agent) ? "terminal" : "chat");
    else if (row.kind === "archive") setArchiveOpen(!row.open);
    else if (row.kind === "more") setRepo(row.repo.key);
    else if (foldable(row) && !searching) setExpanded(row.key, !row.expanded);
  };

  /** Moves a row's item one step among its siblings (⌥↑ ⌥↓, the screen reader's actions) and says where it went. */
  const step = (row: NavRow, by: number) => {
    const place = sortableOf(nav, layout, row, rows);
    if (!place || searching) return;
    const from = place.visible.indexOf(place.id);
    // Only a step that moves records where the rows were: a stale record would replay on a later render.
    if (from + by < 0 || from + by >= place.visible.length) return;
    settleFrom.current = rowTops(scrollRef.current);
    if (!useLayout.getState().move(place.key, place.all, place.visible, from, from + by)) settleFrom.current = null;
    else setSaid(t("sidebar.moved", { name: nameOf(row, t), n: from + by + 1, count: place.visible.length }));
  };

  const keys: TreeKeys = { rows, stops, found, at: found >= 0 ? found : Math.min(lastIndex.current, rows.length - 1), cursor, searching, moveTo, activate, setExpanded, setArchiveOpen, step };

  const menu = useRowMenu(rows, drag !== null);

  const pin = (group: string, name: string) => {
    const pinned = !useLayout.getState().layout.pins.includes(group);
    useLayout.getState().togglePin(group);
    if (pinned) setExpanded("pins", true);
    setSaid(t(pinned ? "sidebar.pinnedNow" : "sidebar.unpinnedNow", { name }));
  };

  const beginDrag = useListDrag({ rows, nav, layout, searching, virtualizer, settleFrom, setDrag, say: setSaid, t });
  const hintDisabled = pressed || drag !== null || menu.open || renaming;

  const state = (row: NavRow): RowState => ({
    cursor: row.key === cursor,
    selected: (row.kind === "session" || row.kind === "archived") && row.node.session.id === openId,
    menu: menu.open && row.key === menu.key,
    narrow,
    searching,
    hintDisabled,
  });

  return (
    <>
      <ContextMenu
        className="relative flex min-h-0 flex-1 flex-col"
        canOpen={menu.canOpen}
        actions={menu.actions}
        onOpenChange={menu.setOpen}
        onClosed={menu.closed}
        menu={rowMenu({ row: menu.row, t, copied: menu.copied, setCopied: menu.setCopied, afterClose: menu.afterClose, removing: menu.removing, closing: menu.closing, pin })}
      >
        <PlaceNow rows={rows} virtualizer={virtualizer} scrollRef={scrollRef} label={(narrow ? TOUCH : SIZE).row} />
        <div
          ref={scrollRef}
          id={TREE_ID}
          role="tree"
          tabIndex={0}
          aria-label={t("sidebar.sessions")}
          aria-activedescendant={found >= 0 ? rowDomId(cursor ?? "") : undefined}
          onPointerDown={(e) => {
            if (e.button === 0) beginPress(e.pointerId);
            beginDrag(e);
          }}
          className="group/tree tree-scroll relative min-h-0 flex-1 overflow-y-auto outline-none"
          onKeyDown={(e) => treeKeys(e, keys)}
          onFocus={(e) => {
            // Tabbing in puts the cursor on a row; a click does that itself (and must not scroll the list under the pointer).
            if (e.target === e.currentTarget && found < 0 && e.currentTarget.matches(":focus-visible")) {
              moveTo(stops.findLast((i) => i <= lastIndex.current) ?? stops[0]);
            }
          }}
          onClick={(e) => {
            const key = (e.target as Element).closest<HTMLElement>("[data-row-key]")?.dataset.rowKey;
            const index = key ? rows.findIndex((r) => r.key === key) : -1;
            const row = rows[index];
            if (!row) return;
            if (row.kind !== "session" && row.kind !== "archived") e.currentTarget.focus({ preventScroll: true });
            setCursor(row.key);
            activate(row);
          }}
        >
          {searching && rows.length === 0 ? (
            <p className="m-0 px-2 py-1 text-base text-text3">{searchLoading ? t("sidebar.loading") : t("sidebar.noResults", { q: query.trim() })}</p>
          ) : (
            <>
              <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
                <VirtualRows
                  measure={virtualizer.measureElement}
                  items={virtualizer.getVirtualItems()}
                  rows={rows}
                  drag={drag}
                  height={heightOf}
                  state={state}
                  onNew={newSession}
                  moves={(row) => (searching ? null : sortableOf(nav, layout, row, rows))}
                  step={step}
                />
              </div>
              {moreArchive && (
                <div className="px-2 pb-2">
                  <button
                    type="button"
                    disabled={archiveLoading}
                    onClick={() => runDetached("archive.more", loadArchiveForReadyDomains(true, scope))}
                    className="flex h-hit w-full items-center justify-center rounded-row text-small text-text2 outline-none hover:bg-fill hover:text-text focus-visible:inset-ring focus-visible:inset-ring-ring disabled:opacity-40"
                  >
                    {t(archiveLoading ? "sidebar.loading" : "sidebar.loadMore")}
                  </button>
                </div>
              )}
            </>
          )}
          {!searchLoading &&
            elsewhere.map((d) => (
              <p key={d.id} data-hits-elsewhere={d.id} className="m-0 px-2 py-1 text-base text-text3">
                {t("sidebar.moreIn", { name: d.name, n: d.count })}
              </p>
            ))}
        </div>
      </ContextMenu>
      <span role="status" className="sr-only">
        {said}
      </span>
    </>
  );
}

/** Another domain or repository filter is another list: it starts at its top. */
function useTopOnFilter(scope: string | null, scrollRef: RefObject<HTMLDivElement | null>) {
  const repo = useStore((s) => s.repo);
  const filter = `${scope} ${repo}`;
  const listed = useRef(filter);
  useLayoutEffect(() => {
    if (listed.current === filter) return;
    listed.current = filter;
    scrollRef.current?.scrollTo({ top: 0 });
  }, [filter, scrollRef]);
}

/** Whether the primary pointer button is held down anywhere in the tree (suppresses place hints until release). */
function useTreePress(): [boolean, (pointerId: number) => void] {
  const abort = useRef<AbortController | null>(null);
  const [pressed, setPressed] = useState(false);
  useEffect(() => () => abort.current?.abort(), []);
  const begin = (pointerId: number) => {
    abort.current?.abort();
    const ctl = new AbortController();
    abort.current = ctl;
    setPressed(true);
    const end = (ev: Event) => {
      if (ev instanceof PointerEvent && ev.pointerId !== pointerId) return;
      ctl.abort();
      if (abort.current === ctl) abort.current = null;
      setPressed(false);
    };
    window.addEventListener("pointerup", end, { capture: true, signal: ctl.signal });
    window.addEventListener("pointercancel", end, { capture: true, signal: ctl.signal });
    window.addEventListener("blur", end, { signal: ctl.signal });
  };
  return [pressed, begin];
}

/**
 * The virtualizer, and what has to come into view: the open session (the window opens on the most urgent one, which
 * may be far down, and the rail, search, a notification or a task open others), the archive when it is opened, and a
 * row being renamed from elsewhere. Not in the one-column layout, where the list comes back to where it was left.
 * While a block is lifted its rows stay drawn wherever it travels.
 */
function useTreeScroll(rows: NavRow[], narrow: boolean, openId: string | null, scrollRef: RefObject<HTMLDivElement | null>, drag: DragView | null) {
  const size = narrow ? TOUCH : SIZE;
  const heightOf = (row: NavRow | undefined) => {
    switch (row?.kind) {
      case "pins":
      case "device":
        return size.device;
      case "topics":
      case "archive":
        return size.group;
      default:
        return size.row;
    }
  };
  const lifted = useRef<DragView | null>(null);
  lifted.current = drag;
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (i) => heightOf(rows[i]),
    getItemKey: (i) => rows[i]?.key ?? i,
    overscan: 8,
    paddingEnd: 16,
    // A row brought into view stays clear of the line that says where the list is (PlaceNow).
    scrollPaddingStart: PLACE_HEIGHT,
    initialOffset: () => useStore.getState().listOffset,
    rangeExtractor: (range: Range) => {
      const shown = defaultRangeExtractor(range);
      const lift = lifted.current?.lift;
      if (!lift) return shown;
      const all = new Set(shown);
      for (let i = lift[0]; i <= lift[1]; i++) all.add(i);
      return [...all].sort((a, b) => a - b);
    },
  });

  // Row heights change with the layout tier.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-measure when the tier changes
  useLayoutEffect(() => virtualizer.measure(), [narrow]);

  // Remember the scroll position for the one-column layout, where the list gives way to the session page.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    return () => {
      if (el) useStore.setState({ listOffset: el.scrollTop });
    };
  }, [scrollRef]);

  // Opening the archive (the button at the sidebar's foot) brings its rows into view.
  const archiveOpen = useStore((s) => s.archiveOpen);
  const archiveIndex = rows.findIndex((r) => r.kind === "archive");
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when the archive opens
  useEffect(() => {
    if (archiveOpen && archiveIndex >= 0) virtualizer.scrollToIndex(archiveIndex, { align: "start" });
  }, [archiveOpen]);

  // Another session opened brings its row into view; an archived one's after the archive that opened with it (components §1).
  const openIndex = openId ? rows.findIndex((r) => r.key === `s:${openId}` || r.key === `a:${openId}`) : -1;
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when another session opens
  useEffect(() => {
    if (!narrow && openIndex >= 0) virtualizer.scrollToIndex(openIndex, { align: "auto" });
  }, [openId]);

  // A rename started from elsewhere (the title bar menu) brings its row into view.
  const renaming = useStore((s) => s.renaming);
  useEffect(() => {
    if (!renaming) return;
    const index = rows.findIndex((r) => r.key === `s:${renaming}`);
    if (index >= 0) virtualizer.scrollToIndex(index, { align: "auto" });
  }, [renaming, rows, virtualizer]);

  return { virtualizer, heightOf };
}

/** Only the rows in view are drawn; the virtualizer places each one, a drag lifts or slides some. */
function VirtualRows({
  measure,
  items,
  rows,
  drag,
  height,
  state,
  onNew,
  moves,
  step,
}: {
  measure: (el: HTMLDivElement | null) => void;
  items: VirtualItem[];
  rows: NavRow[];
  drag: DragView | null;
  height: (row: NavRow) => number;
  state: (row: NavRow) => RowState;
  onNew: (from: NewFrom) => void;
  moves: (row: NavRow) => { visible: string[]; id: string } | null;
  step: (row: NavRow, by: number) => void;
}) {
  return items.map((item) => {
    const row = rows[item.index];
    if (!row) return null;
    const lift = liftOf(drag, item.index);
    const by = drag?.shift && item.index >= drag.shift.from && item.index <= drag.shift.to ? drag.shift.by : 0;
    // A repository's row grows with what a refused removal says under it; the others keep their height.
    const style: CSSProperties & Record<"--row-start", string> = { height: row.kind === "group" ? undefined : height(row), "--row-start": `${item.start}px` };
    if (!lift) style.transform = `translateY(${item.start + by}px)`;
    return (
      <div
        key={item.key}
        ref={row.kind === "group" ? measure : undefined}
        data-index={item.index}
        data-slot={row.key}
        role="none"
        data-lift={lift}
        className="absolute top-0 left-0 w-full"
        style={style}
      >
        <RowBody row={row} st={state(row)} onNew={onNew} />
        <Moves row={row} place={moves(row)} step={step} />
      </div>
    );
  });
}

/** One row of the list, drawn by its kind. */
function RowBody({ row, st, onNew }: { row: NavRow; st: RowState; onNew: (from: NewFrom) => void }) {
  switch (row.kind) {
    case "pins":
      return <PinsRow row={row} st={st} />;
    case "device":
      return <DeviceRow row={row} st={st} />;
    case "group":
      return (
        <>
          <GroupRow row={row} st={st} onNew={() => onNew({ kind: "project", machine: row.group.machine.id, repo: row.group.repo, project: row.group.project })} />
          <ProjectFailure source={row.key} />
        </>
      );
    case "branch":
      return <BranchRow row={row} st={st} onNew={() => onNew({ kind: "branch", key: row.branch.key })} />;
    case "session":
      return <SessionRow row={row} st={st} />;
    case "more":
      return <MoreRow row={row} st={st} />;
    case "topics":
      return <TopicsRow row={row} st={st} />;
    case "archive":
      return <ArchiveRow row={row} st={st} />;
    case "archived":
      return <ArchivedRow row={row} st={st} />;
  }
}

/** Screen-reader actions to move a row among its siblings, apart from the pointer and ⌥↑ ⌥↓. */
function Moves({ row, place, step }: { row: NavRow; place: { visible: string[]; id: string } | null; step: (row: NavRow, by: number) => void }) {
  const t = useT();
  if (!place) return null;
  const at = place.visible.indexOf(place.id);
  return (
    <fieldset aria-label={nameOf(row, t)} className="sr-only">
      {[-1, 1].map((by) => (
        <button key={by} type="button" tabIndex={-1} disabled={at + by < 0 || at + by >= place.visible.length} onClick={() => step(row, by)}>
          {t(by < 0 ? "sidebar.moveUp" : "sidebar.moveDown")}
        </button>
      ))}
    </fieldset>
  );
}
