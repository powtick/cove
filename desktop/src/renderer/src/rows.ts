import { useMemo } from "react";
import { type SearchState, useListsState } from "./data/lists-state";
import { live } from "./data/live";
import { scoped, unscoped } from "./data/view";
import { type SearchHits, searchSnapshot } from "./search";
import { buildTree, conversationsOf, filterTree, type Navigation, type NavRow, navigationOf, navRows } from "./shared";
import { useLayout } from "./sidebar/layout";
import { useStore } from "./store";

/** The hubs' answers to the search on screen, as `searchSnapshot` reads them. */
function hitsOf(search: SearchState): SearchHits {
  const ids = new Set<string>();
  for (const [hubId, active] of Object.entries(search.active)) {
    for (const result of [...active, ...(search.archived[hubId] ?? [])]) ids.add(scoped(hubId, result.summary.id));
  }
  return { searched: new Set(Object.keys(search.active)), ids, domainOf: (id) => unscoped(id)?.hub };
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
    // Subscriptions own each session's current title, status and lifecycle; the hubs' answers only pick which, and
    // only for the query they answered: until then every domain searches what it has.
    const hits = search.query === trimmed ? hitsOf(search) : { searched: new Set<string>(), ids: new Set<string>() };
    const base = live !== null && searching ? searchSnapshot(snap, trimmed, hits) : snap;
    const tree = buildTree(conversationsOf(base));
    const nav = navigationOf(base, searching && live === null ? filterTree(tree, query, base) : tree, layout, searching);
    const rows = navRows(nav, { expanded, archiveOpen, searching }).filter((r) => r.kind !== "archive" || r.open);
    return { nav, rows, searching, searchLoading };
  }, [snap, query, expanded, archiveOpen, search, layout]);
}

export const rowDomId = (key: string) => `row-${key.replace(/[^\w-]/g, "_")}`;
