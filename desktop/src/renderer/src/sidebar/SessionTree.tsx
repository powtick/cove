import { useVirtualizer, type VirtualItem } from "@tanstack/react-virtual";
import { ArchiveRestore, Check, Copy, PencilLine, SquarePen, SquareTerminal, Trash2, X } from "lucide-react";
import { type KeyboardEvent, type ReactNode, type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { runDetached } from "../../../shared/detached";
import { hasMoreArchive, loadArchiveForReadyDomains, useListsState } from "../data/lists-state";
import { live } from "../data/live";
import { edgeFades } from "../detail/scroll";
import { useT } from "../i18n";
import { currentPlatform } from "../platform";
import { rowDomId, useRows } from "../rows";
import { connectionOf, DELAY, groupRowKey, type Row, restoreNeeds, SIZE, type Snapshot, TOUCH, type Translate } from "../shared";
import { shortcutLabel } from "../shortcuts";
import type { NewFrom } from "../state";
import { useStore } from "../store";
import { ContextMenu, type MenuActions, MenuItem, MenuSeparator } from "../ui/ContextMenu";
import { ProjectFailure } from "./ProjectFailure";
import { beginReorder, ProjectMoves, type ProjectPreview } from "./ProjectOrder";
import { ArchivedRow, ArchiveRow, BranchRow, GroupRow, type RowState, SessionRow } from "./Rows";
import { askRemoveProject, canRemoveProject } from "./remove-project";

export const TREE_ID = "session-tree";

/**
 * The session tree: repo → branch → session, then the archive. Virtualized; one context menu for
 * the whole list; keyboard: ↑↓ move, Enter opens or toggles, ← → collapse and expand. The order is
 * the opening order and never moves under the pointer (design/fixtures/attention.js).
 */
export function SessionTree() {
  const t = useT();
  const { rows, searching, searchLoading } = useRows();
  const narrow = useStore((s) => s.tier === "narrow");
  const cursor = useStore((s) => s.cursor);
  const openId = useStore((s) => (s.module === "sessions" && s.detail.kind === "session" ? s.detail.id : null));
  const query = useStore((s) => s.query);
  const archiveOpen = useStore((s) => s.archiveOpen);
  const domain = useStore((s) => s.domain);
  const archiveState = useListsState((s) => s.archive);
  const moreArchive = live !== null && archiveOpen && !searching && hasMoreArchive(archiveState, domain);
  const archiveLoading = Object.entries(archiveState).some(([id, e]) => (domain === null || id === domain) && e.loading);
  const { setCursor, setExpanded, setArchiveOpen, openSession, newSession } = useStore.getState();

  const scrollRef = useRef<HTMLDivElement>(null);
  const [preview, setPreview] = useState<ProjectPreview | null>(null);
  const displayed = preview?.rows ?? rows;
  const { virtualizer, heightOf } = useTreeScroll(displayed, narrow, openId, domain, scrollRef);
  useEffect(() => edgeFades(scrollRef.current), []);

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

  const activate = (row: Row) => {
    if (row.kind === "session" || row.kind === "archived") openSession(row.node.session.id);
    else if (row.kind === "group" && !searching && row.group.branches.length) setExpanded(row.key, useStore.getState().expanded[row.key] === false);
    else if (row.kind === "branch" && !searching) setExpanded(row.branch.key, !row.expanded);
    else if (row.kind === "archive") setArchiveOpen(!row.open);
  };

  const keys: TreeKeys = { rows, stops, found, at: found >= 0 ? found : Math.min(lastIndex.current, rows.length - 1), cursor, searching, moveTo, activate, setExpanded, setArchiveOpen };

  // Context menu: one for the list; the row under the pointer decides what is in it.
  const [menuKey, setMenuKey] = useState<string | null>(null);
  const removing = useStore((s) => !!menuKey && s.removals[menuKey] === "pending");
  const closing = useStore((s) => !!menuKey && menuKey.startsWith("s:") && !!s.closing[menuKey.slice(2)]);
  const [menuOpen, setMenuOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const menuActions = useRef<MenuActions | null>(null);
  /** Things that take the focus or change the row (rename field, remove project) start once the menu has fully closed. */
  const afterClose = useRef<(() => void) | null>(null);
  const menuRow = menuKey ? rows.find((r) => r.key === menuKey) : undefined;

  const canOpenMenu = (target: Element | null) => {
    const key = target?.closest<HTMLElement>("[data-row-key]")?.dataset.rowKey;
    const row = key ? rows.find((r) => r.key === key) : undefined;
    if (!row || !hasMenu(row)) return false;
    setMenuKey(row.key);
    setCopied(false);
    return true;
  };

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => menuActions.current?.close(), DELAY.copied);
    return () => clearTimeout(timer);
  }, [copied]);

  const state = (row: Row): RowState => ({
    cursor: row.key === cursor,
    selected: (row.kind === "session" || row.kind === "archived") && row.node.session.id === openId,
    menu: menuOpen && row.key === menuKey,
    narrow,
  });

  return (
    <>
      <ContextMenu
        className="flex min-h-0 flex-1 flex-col"
        canOpen={canOpenMenu}
        actions={menuActions}
        onOpenChange={(open) => {
          setMenuOpen(open);
        }}
        onClosed={() => {
          const next = afterClose.current;
          afterClose.current = null;
          if (next) setTimeout(next, 0);
        }}
        menu={rowMenu({ row: menuRow, t, copied, setCopied, afterClose, removing, closing })}
      >
        <div
          ref={scrollRef}
          id={TREE_ID}
          role="tree"
          tabIndex={0}
          aria-label={t("sidebar.sessions")}
          aria-activedescendant={found >= 0 ? rowDomId(cursor ?? "") : undefined}
          onPointerDown={(e) => beginReorder(e, rows, (row, i) => virtualizer.measurementsCache[i]?.size ?? heightOf(row), setPreview)}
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
            if (row?.kind === "group") e.currentTarget.focus({ preventScroll: true });
            if (!row) return;
            setCursor(row.key);
            activate(row);
          }}
        >
          {searching && rows.length === 0 ? (
            <p className="m-0 px-2 py-1 text-base text-text3">{searchLoading ? t("sidebar.loading") : t("sidebar.noResults", { q: query.trim() })}</p>
          ) : (
            <>
              <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
                <VirtualRows measure={virtualizer.measureElement} items={virtualizer.getVirtualItems()} rows={displayed} source={preview?.source} state={state} onNew={newSession} />
              </div>
              {moreArchive && (
                <div className="px-2 pb-2">
                  <button
                    type="button"
                    disabled={archiveLoading}
                    onClick={() => runDetached("archive.more", loadArchiveForReadyDomains(domain, true))}
                    className="flex h-hit w-full items-center justify-center rounded-row text-small text-text2 outline-none hover:bg-fill hover:text-text focus-visible:inset-ring focus-visible:inset-ring-ring disabled:opacity-40"
                  >
                    {t(archiveLoading ? "sidebar.loading" : "sidebar.loadMore")}
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </ContextMenu>
    </>
  );
}

/** Where each domain's list was scrolled, for switching back to it (modules §1“Domain”); the tree is keyed by domain. */
const offsets = new Map<string, number>();
live?.onDropped((hubId) => offsets.delete(hubId));

/**
 * The virtualizer, and what has to come into view: the open session (the window opens on the most
 * urgent one, which may be far down, and the rail, search, a notification or a task open others),
 * the archive when it is opened, and a row being renamed from elsewhere. Not in the one-column
 * layout, where the list comes back to where it was left.
 */
function useTreeScroll(rows: Row[], narrow: boolean, openId: string | null, domain: string | null, scrollRef: RefObject<HTMLDivElement | null>) {
  const size = narrow ? TOUCH : SIZE;
  const heightOf = (row: Row | undefined) => (row?.kind === "group" || row?.kind === "archive" ? size.group : row?.kind === "branch" ? size.branch : size.row);
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (i) => heightOf(rows[i]),
    getItemKey: (i) => rows[i]?.key ?? i,
    overscan: 8,
    paddingEnd: 16,
    initialOffset: () => (domain === null ? useStore.getState().listOffset : (offsets.get(domain) ?? 0)),
  });

  // Row heights change with the layout tier.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-measure when the tier changes
  useLayoutEffect(() => virtualizer.measure(), [narrow]);

  // Remember the scroll position for the one-column layout, where the list gives way to the session page,
  // and for the domain, which another domain's list replaces.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    return () => {
      if (!el) return;
      useStore.setState({ listOffset: el.scrollTop });
      if (domain !== null && (!live || live.link(domain))) offsets.set(domain, el.scrollTop);
    };
  }, [scrollRef, domain]);

  // Opening the archive (the button beside the gear) brings its rows into view.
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

/** What the keyboard needs to know about the list: its rows, the ones that take the cursor, and where the cursor is. */
interface TreeKeys {
  rows: Row[];
  /** The indexes of the rows the cursor stops on. */
  stops: number[];
  /** The cursor's row, or -1 when its row is gone. */
  found: number;
  /** Where to move from: the cursor's row, or the place its row had. */
  at: number;
  cursor: string | null;
  searching: boolean;
  moveTo: (index: number | undefined) => void;
  activate: (row: Row) => void;
  setExpanded: (key: string, open: boolean) => void;
  setArchiveOpen: (open: boolean) => void;
}

/** The tree's own keys; only while the tree itself has the focus and with no modifier (a row never takes the focus). */
function treeKeys(e: KeyboardEvent<HTMLDivElement>, k: TreeKeys) {
  if (e.target !== e.currentTarget || e.metaKey || e.ctrlKey || e.altKey) return;
  const row = k.found >= 0 ? k.rows[k.found] : undefined;
  if (moveKeys(e.key, k)) {
    e.preventDefault();
    return;
  }
  if (e.key === "Enter") {
    if (row) k.activate(row);
    e.preventDefault();
  } else if (e.key === "ArrowRight") {
    openRow(row, k);
    e.preventDefault();
  } else if (e.key === "ArrowLeft") {
    closeRow(row, k);
    e.preventDefault();
  }
}

/** ↑↓ Home End between the rows that take the cursor; ↑ from the first row goes up into the search field. */
function moveKeys(key: string, k: TreeKeys): boolean {
  const { stops, found, at } = k;
  const next = () => stops.find((i) => i > at) ?? (found < 0 ? stops.at(-1) : undefined);
  const prev = () => stops.findLast((i) => i < at) ?? (found < 0 ? stops[0] : undefined);
  if (key === "ArrowDown") k.moveTo(found < 0 && k.cursor === null ? stops[0] : next());
  else if (key === "ArrowUp") {
    if (found >= 0 && found === stops[0]) document.getElementById("search-input")?.focus();
    else k.moveTo(prev());
  } else if (key === "Home") k.moveTo(stops[0]);
  else if (key === "End") k.moveTo(stops.at(-1));
  else return false;
  return true;
}

/** → opens a branch or the archive, and on an open one steps into it. */
function openRow(row: Row | undefined, k: TreeKeys) {
  const { rows, found } = k;
  if (row?.kind === "group" && row.group.branches.length) {
    if (!k.searching && useStore.getState().expanded[row.key] === false) k.setExpanded(row.key, true);
    else k.moveTo(found + 1);
  } else if (row?.kind === "branch") {
    if (!row.expanded) k.setExpanded(row.branch.key, true);
    else if (rows[found + 1]?.kind === "session") k.moveTo(found + 1);
  } else if (row?.kind === "archive") {
    if (!row.open) k.setArchiveOpen(true);
    else if (rows[found + 1]?.kind === "archived") k.moveTo(found + 1);
  }
}

/** ← closes a branch or the archive, and from a row inside one goes up to its head. */
function closeRow(row: Row | undefined, k: TreeKeys) {
  const { rows, searching } = k;
  if (row?.kind === "group" && !searching && row.group.branches.length) k.setExpanded(row.key, false);
  else if (row?.kind === "branch" && row.expanded && !searching) k.setExpanded(row.branch.key, false);
  else if (row?.kind === "archive" && row.open && !searching) k.setArchiveOpen(false);
  else if (row?.kind === "branch" || (row?.kind === "session" && !row.branch.worktree.branch)) k.moveTo(rows.findIndex((r) => r.key === groupRowKey(row.group)));
  else if (row?.kind === "session") k.moveTo(rows.findIndex((r) => r.key === `b:${row.branch.key}`));
  else if (row?.kind === "archived") k.moveTo(rows.findIndex((r) => r.kind === "archive"));
}

/** Only the rows in view are drawn; the virtualizer places each one and keeps the list's height. */
function VirtualRows({
  measure,
  items,
  rows,
  source,
  state,
  onNew,
}: {
  measure: (el: HTMLDivElement | null) => void;
  items: VirtualItem[];
  rows: Row[];
  source: string | undefined;
  state: (row: Row) => RowState;
  onNew: (from: NewFrom) => void;
}) {
  return items.map((item) => {
    const row = rows[item.index];
    if (!row) return null;
    const st = state(row);
    return (
      <div
        key={item.key}
        ref={row.kind === "group" ? measure : undefined}
        data-index={item.index}
        role="none"
        data-project-source={row.key === source ? "" : undefined}
        className="absolute top-0 left-0 w-full"
        style={{ height: row.kind === "group" ? undefined : item.size, transform: `translateY(${item.start}px)` }}
      >
        {row.kind === "group" && <GroupRow row={row} st={st} onNew={() => onNew({ kind: "project", machine: row.group.machine.id, repo: row.group.repo, project: row.group.project })} />}
        {row.kind === "group" && <ProjectFailure source={row.key} />}
        {row.kind === "group" && <ProjectMoves source={row.key} name={row.group.repo} />}
        {row.kind === "branch" && <BranchRow row={row} st={st} onNew={() => onNew({ kind: "branch", key: row.branch.key })} />}
        {row.kind === "session" && <SessionRow row={row} st={st} />}
        {row.kind === "archive" && <ArchiveRow row={row} st={st} />}
        {row.kind === "archived" && <ArchivedRow row={row} st={st} />}
      </div>
    );
  });
}

/** The list's one context menu: what is in it depends on the row it was opened on. */
function rowMenu({
  row,
  removing,
  closing,
  t,
  copied,
  setCopied,
  afterClose,
}: {
  row: Row | undefined;
  removing: boolean;
  closing: boolean;
  t: Translate;
  copied: boolean;
  setCopied: (copied: boolean) => void;
  afterClose: RefObject<(() => void) | null>;
}): ReactNode {
  const s = useStore.getState();
  if (row?.kind === "session") return sessionMenu(row.node.session.id, { t, copied, setCopied, afterClose, closing });
  // A session whose branch is gone opens instead: its page asks where it goes back.
  if (row?.kind === "archived")
    return (
      <MenuItem icon={ArchiveRestore} onClick={() => (restoreNeeds(s.snap, row.node.session.id) === "location" ? s.openSession(row.node.session.id) : s.restore(row.node.session.id))}>
        {t("menu.restoreSession")}
      </MenuItem>
    );
  if (row?.kind === "branch" && reachable(s.snap, row.branch.worktree.machine))
    return (
      <MenuItem icon={SquarePen} onClick={() => s.newSession({ kind: "branch", key: row.branch.key })}>
        {t("sidebar.new")}
      </MenuItem>
    );
  if (row?.kind === "group")
    return (
      <>
        {reachable(s.snap, row.group.machine.id) && (
          <MenuItem icon={SquarePen} onClick={() => s.newSession({ kind: "project", machine: row.group.machine.id, repo: row.group.repo, project: row.group.project })}>
            {t("sidebar.new")}
          </MenuItem>
        )}
        {reachable(s.snap, row.group.machine.id) && <MenuSeparator />}
        <MenuItem icon={Trash2} danger disabled={removing || !canRemoveProject(s.snap, row.key)} onClick={() => (afterClose.current = () => askRemoveProject(t, row.key))}>
          {t("menu.removeProject")}
        </MenuItem>
      </>
    );
  return null;
}

/** Whether a row has a context menu: a session's, a branch's (“New Session”), a project's (start a session or remove the project); no new session on a device out of reach. */
function hasMenu(row: Row): boolean {
  const snap = useStore.getState().snap;
  if (row.kind === "session" || row.kind === "archived") return true;
  if (row.kind === "branch") return reachable(snap, row.branch.worktree.machine);
  return row.kind === "group";
}

const reachable = (snap: Snapshot, machine: string) => connectionOf(snap, machine) === "online";

/** A session's menu: a new session there, rename, open its terminal, copy its id, close it (components §5). */
function sessionMenu(
  id: string,
  { t, copied, setCopied, afterClose, closing }: { t: Translate; copied: boolean; setCopied: (copied: boolean) => void; afterClose: RefObject<(() => void) | null>; closing: boolean },
): ReactNode {
  const s = useStore.getState();
  return (
    <>
      {reachable(s.snap, s.snap.sessions.find((session) => session.id === id)?.machine ?? "") && (
        <MenuItem icon={SquarePen} onClick={() => s.newSession({ kind: "session", id })}>
          {t("menu.newHere")}
        </MenuItem>
      )}
      <MenuItem icon={SquareTerminal} onClick={() => s.openSession(id, "terminal")}>
        {t("menu.openTerminal")}
      </MenuItem>
      <MenuItem icon={PencilLine} onClick={() => (afterClose.current = () => s.startRename(id))}>
        {t("menu.rename")}
      </MenuItem>
      <MenuItem
        icon={copied ? Check : Copy}
        closeOnClick={false}
        onClick={() => {
          if (copied) return;
          s.copyId(id);
          setCopied(true);
        }}
      >
        {t("menu.copyId")}
      </MenuItem>
      <MenuSeparator />
      <MenuItem icon={X} danger disabled={closing} shortcut={shortcutLabel("closeSession", currentPlatform())} onClick={() => s.close(id)}>
        {t("menu.closeSession")}
      </MenuItem>
    </>
  );
}
