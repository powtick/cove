import { useMemo } from "react";
import { useListsState } from "./data/lists-state";
import { live } from "./data/live";
import { scoped } from "./data/view";
import { branchKey, buildTree, filterTree, groupKey, type Row, type Snapshot, type Tree, visibleRows } from "./shared";
import { useStore } from "./store";

/** Builds a snapshot whose sessions/archived come from the hub's real `_cove/session/list` search results. */
function searchSnapshot(snap: Snapshot, domain: string | null, query: string): Snapshot {
  const { search } = useListsState.getState();
  // List responses identify the hits, but subscriptions own the current title, status and lifecycle.
  // Do not render an old copy of a renamed (or just archived) row while the search is still open.
  const hits = new Set<string>();
  for (const [hubId, active] of Object.entries(search.active)) {
    if (domain !== null && hubId !== domain) continue;
    for (const result of [...active, ...(search.archived[hubId] ?? [])]) hits.add(scoped(hubId, result.summary.id));
  }
  const sessions = snap.sessions.filter((session) => hits.has(session.id));
  const archived = snap.archived.filter((session) => hits.has(session.id));
  const needle = query.toLocaleLowerCase();
  const hitBranches = new Set(sessions.map((s) => branchKey(s)));
  const worktrees = snap.worktrees.filter((w) => hitBranches.has(branchKey(w)));
  const hitProjects = new Set(sessions.map(groupKey));
  const projects = snap.projects?.filter((p) => hitProjects.has(groupKey(p)) || p.name.toLocaleLowerCase().includes(needle)) ?? [];
  return { ...snap, projects, worktrees, sessions, archived };
}

/**
 * The list as shown: project order, filtered by the search, flattened into rows. The archive's own
 * row is in the list only while it is open (or a search reaches into it); closed, it is the
 * “Archive N” button beside the gear (addition 8: the gear and “Archive” sit in the same row).
 */
export function useRows(): { tree: Tree; rows: Row[]; searching: boolean; searchLoading: boolean } {
  const snap = useStore((s) => s.snap);
  const query = useStore((s) => s.query);
  const expanded = useStore((s) => s.expanded);
  const archiveOpen = useStore((s) => s.archiveOpen);
  const domain = useStore((s) => s.domain);
  const search = useListsState((s) => s.search);
  return useMemo(() => {
    const trimmed = query.trim();
    const searching = trimmed !== "";
    const searchLoading = live !== null && searching && (search.loading || search.query !== trimmed);
    let tree: Tree;
    if (live !== null && searching) {
      tree = buildTree(searchSnapshot(snap, domain, trimmed), { domain });
    } else {
      tree = buildTree(snap, { domain });
      if (searching) tree = filterTree(tree, query);
    }
    const rows = visibleRows(tree, { expanded, archiveOpen, searching }).filter((r) => r.kind !== "archive" || r.open);
    return { tree, rows, searching, searchLoading };
  }, [snap, query, expanded, archiveOpen, domain, search]);
}

export const rowDomId = (key: string) => `row-${key.replace(/[^\w-]/g, "_")}`;
