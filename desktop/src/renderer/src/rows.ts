import { useMemo } from "react";
import { useListsState } from "./data/lists-state";
import { live } from "./data/live";
import { scoped } from "./data/view";
import { branchKey, buildTree, conversationsOf, filterTree, groupKey, type Navigation, type NavRow, navigationOf, navRows, type Snapshot } from "./shared";
import { useLayout } from "./sidebar/layout";
import { useStore } from "./store";

/** Builds a snapshot whose sessions/archived come from every hub's real `_cove/session/list` search results. */
function searchSnapshot(snap: Snapshot, query: string): Snapshot {
  const { search } = useListsState.getState();
  // List responses identify the hits, but subscriptions own the current title, status and lifecycle.
  // Do not render an old copy of a renamed (or just archived) row while the search is still open.
  const hits = new Set<string>();
  for (const [hubId, active] of Object.entries(search.active)) {
    for (const result of [...active, ...(search.archived[hubId] ?? [])]) hits.add(scoped(hubId, result.summary.id));
  }
  const sessions = snap.sessions.filter((session) => hits.has(session.id));
  const archived = snap.archived.filter((session) => hits.has(session.id));
  const needle = query.toLocaleLowerCase();
  const hitBranches = new Set(sessions.map((s) => branchKey(s)));
  const worktrees = snap.worktrees.filter((w) => hitBranches.has(branchKey(w)) || w.main);
  const hitProjects = new Set(sessions.map(groupKey));
  const projects = snap.projects?.filter((p) => hitProjects.has(groupKey(p)) || p.name.toLocaleLowerCase().includes(needle)) ?? [];
  return { ...snap, projects, worktrees, sessions, archived };
}

/**
 * The list as shown (components §1): every joined domain's conversations in this window's order and pins, filtered by
 * the search, flattened into rows. The archive's own row is in the list only while it is open (or a search reaches into it);
 * closed, it is the “Archive N” button at the sidebar's foot.
 */
export function useRows(): { nav: Navigation; rows: NavRow[]; searching: boolean; searchLoading: boolean } {
  const snap = useStore((s) => s.snap);
  const query = useStore((s) => s.query);
  const expanded = useStore((s) => s.expanded);
  const archiveOpen = useStore((s) => s.archiveOpen);
  const search = useListsState((s) => s.search);
  const layout = useLayout((s) => s.layout);
  return useMemo(() => {
    const trimmed = query.trim();
    const searching = trimmed !== "";
    const searchLoading = live !== null && searching && (search.loading || search.query !== trimmed);
    const base = live !== null && searching ? searchSnapshot(snap, trimmed) : snap;
    const tree = buildTree(conversationsOf(base));
    const nav = navigationOf(base, searching && live === null ? filterTree(tree, query) : tree, layout, searching);
    const rows = navRows(nav, { expanded, archiveOpen, searching }).filter((r) => r.kind !== "archive" || r.open);
    return { nav, rows, searching, searchLoading };
  }, [snap, query, expanded, archiveOpen, search, layout]);
}

export const rowDomId = (key: string) => `row-${key.replace(/[^\w-]/g, "_")}`;
