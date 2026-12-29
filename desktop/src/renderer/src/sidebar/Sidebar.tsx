import { Archive, Search, SquarePen } from "lucide-react";
import { useEffect } from "react";
import { runDetached } from "../../../shared/detached";
import { hasMoreArchive, loadArchiveForReadyDomains, useListsState } from "../data/lists-state";
import { live } from "../data/live";
import { useT } from "../i18n";
import { NavRow } from "../nav/NavRow";
import { useRows } from "../rows";
import { SettingsNav } from "../settings/SettingsPage";
import { SIZE, scopeOf } from "../shared";
import type { Module } from "../state";
import { useStore } from "../store";
import { TasksSidebar } from "../tasks/TasksSidebar";
import { TopicsSidebar } from "../topics/TopicsSidebar";
import { Icon } from "../ui/Icon";
import { IconButton } from "../ui/IconButton";
import { ResizeHandle } from "../ui/ResizeHandle";
import { RepoFilter } from "./RepoFilter";
import { SEARCH_ID, SearchRow } from "./SearchRow";
import { SessionTree, TREE_ID } from "./SessionTree";
import { SidebarHead, type SidebarVariant } from "./SidebarHead";

/**
 * The sidebar, beside the icon rail (feedback 6); its content follows the module: the topics with who sent out whom
 * in the one on screen (topics §2), the sessions (search, New
 * Session, the list, “Archive N”), the automations (modules §2) or the settings groups.
 * docked: beside the main area (240 by default, draggable 200–320); overlay: called over the main area
 * at medium width; page: the whole window in the one-column layout. Docked and overlay start under the
 * window controls' row (the controls and the fold button are drawn over it by the window, App.tsx).
 */
export function Sidebar({ variant }: { variant: SidebarVariant }) {
  const t = useT();
  const tier = useStore((s) => s.tier);
  const module = useStore((s) => s.module);
  const sidebarWidth = useStore((s) => s.sidebarWidth);
  const width = variant === "page" ? "w-full" : tier === "medium" ? "w-sidebar-narrow" : "";
  const resizable = variant === "docked" && tier === "wide";
  const label = t(LABELS[module] ?? "settings.title");

  useEffect(() => {
    if (variant === "overlay" && module === "sessions") document.getElementById(TREE_ID)?.focus({ preventScroll: true });
  }, [variant, module]);

  return (
    <nav aria-label={label} style={resizable ? { width: sidebarWidth } : undefined} className={`side-panel sidebar-panel relative flex h-full min-h-0 shrink-0 flex-col ${width}`}>
      {variant !== "page" && <div className="drag h-bar shrink-0" />}
      {module === "topics" && <TopicsSidebar variant={variant} />}
      {module === "sessions" && <SessionsSidebar variant={variant} />}
      {module === "tasks" && <TasksSidebar variant={variant} />}
      {module === "settings" && <SettingsNav variant={variant} />}
      {resizable && <SidebarEdge />}
    </nav>
  );
}

const LABELS: Partial<Record<Module, string>> = { sessions: "sidebar.sessions", topics: "nav.topics", tasks: "tasks.title" };

/**
 * Sessions: “Sessions” and the search icon at the right, which opens the search field under it; New Session; which
 * repository the list is about; the list (components §1); “Archive N” alone at the bottom.
 */
function SessionsSidebar({ variant }: { variant: SidebarVariant }) {
  const t = useT();
  const searching = useStore((s) => s.searchOpen || s.query !== "");
  const newOpen = useStore((s) => s.module === "sessions" && (s.detail.kind === "new" || s.detail.kind === "empty"));
  const { newSession, setSearchOpen } = useStore.getState();
  return (
    <>
      <SidebarHead variant={variant}>
        <h1 className="m-0 min-w-0 flex-1 truncate px-1 text-title text-text">{t("nav.sessions")}</h1>
        <span className="flex-1" />
        <IconButton
          icon={Search}
          label={t("sidebar.search")}
          onClick={() => {
            if (!searching) setSearchOpen(true);
            requestAnimationFrame(() => document.getElementById(SEARCH_ID)?.focus());
          }}
        />
      </SidebarHead>
      <div className="flex shrink-0 flex-col pb-1">
        {searching && <SearchRow />}
        <NavRow icon={SquarePen} label={t("sidebar.new")} selected={newOpen} onClick={() => newSession(null)} />
      </div>
      <RepoFilter />
      <SessionTree />
      <ArchiveRow />
    </>
  );
}

/** The sidebar's right edge: between sidebar-min and sidebar-max, double-click for the default. */
function SidebarEdge() {
  const t = useT();
  const width = useStore((s) => s.sidebarWidth);
  const setWidth = useStore((s) => s.setSidebarWidth);
  return <ResizeHandle label={t("sidebar.resize")} side="right" width={width} min={SIZE["sidebar-min"]} max={SIZE["sidebar-max"]} reset={SIZE.sidebar} onWidth={setWidth} />;
}

/** “Archive N” alone at the foot of the sessions sidebar: opens the archive at the end of the list and scrolls to it. */
function ArchiveRow() {
  const t = useT();
  const { nav } = useRows();
  const open = useStore((s) => s.archiveOpen);
  const setArchiveOpen = useStore((s) => s.setArchiveOpen);
  const archiveState = useListsState((s) => s.archive);
  const count = nav.archived.length;
  const scope = useStore((s) => scopeOf(s.snap.domains, s.scope));
  const more = live !== null && hasMoreArchive(archiveState, scope);
  if (count === 0 && !more) return null;
  return (
    <div className="flex shrink-0 items-center px-1 py-1">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={TREE_ID}
        onClick={() => {
          const next = !open;
          setArchiveOpen(next);
          if (next && live) runDetached("archive.open", loadArchiveForReadyDomains(false, scope));
        }}
        className={`no-drag flex h-hit items-center gap-1 rounded-item px-1 text-small outline-none focus-visible:inset-ring focus-visible:inset-ring-ring ${open ? "bg-sel text-text" : "text-text2 hover:bg-fill hover:text-text"}`}
      >
        <Icon icon={Archive} className="text-text3" />
        <span>{t("sidebar.archive")}</span>
        <span className="text-caption text-text3 tabular-nums">{more ? `${count}+` : count}</span>
      </button>
    </div>
  );
}
