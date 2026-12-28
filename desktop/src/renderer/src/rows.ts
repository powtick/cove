import { useMemo } from "react";
import { type SearchState, useListsState } from "./data/lists-state";
import { live } from "./data/live";
import { scoped, unscoped } from "./data/view";
import { useT } from "./i18n";
import { type DomainHits, hitsElsewhere, type SearchHits, searchSnapshot } from "./search";
import { buildTree, listedSnapshot, type Navigation, type NavRow, navigation, navigationOf, navRows, onlyDomain, repoChoices, type Snapshot, scopeOf } from "./shared";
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

/** The domain a device belongs to by its id, also once it is gone. */
const hubOf = (machine: string) => unscoped(machine)?.hub;

/** The shown domains' part of the snapshot. */
function useShown() {
  const snap = useStore((s) => s.snap);
  const scope = useStore((s) => scopeOf(s.snap.domains, s.scope));
  return { snap, scope };
}

const narrowed = (snap: Snapshot, scope: string | null) => (scope === null ? snap : onlyDomain(snap, scope, hubOf));

/**
 * The list as shown (components §1): the shown domains' sessions in this window's order and pins, all repositories' or
 * the picked one's, filtered by the search (which looks in all of them), flattened into rows. `elsewhere`: what the
 * search found in the domains the filter hides. The archive's own row is in the list only while it is open (or a search
 * reaches into it); closed, it is the “Archive N” button at the sidebar's foot.
 */
export function useRows(): { nav: Navigation; rows: NavRow[]; searching: boolean; searchLoading: boolean; elsewhere: readonly DomainHits[] } {
  const t = useT();
  const { snap, scope } = useShown();
  const query = useStore((s) => s.query);
  const expanded = useStore((s) => s.expanded);
  const archiveOpen = useStore((s) => s.archiveOpen);
  const repo = useStore((s) => s.repo);
  const open = useStore((s) => (s.module === "sessions" && s.detail.kind === "session" ? s.detail.id : null));
  const search = useListsState((s) => s.search);
  const layout = useLayout((s) => s.layout);
  return useMemo(() => {
    const trimmed = query.trim();
    const searching = trimmed !== "";
    const searchLoading = live !== null && searching && (search.loading || search.query !== trimmed);
    // Subscriptions own each session's current title, status and lifecycle; the hubs' answers only pick which, and
    // only for the query they answered: until then every domain searches what it has.
    const hits = live !== null && search.query === trimmed ? hitsOf(search) : { searched: new Set<string>(), ids: new Set<string>() };
    const found = searching ? searchSnapshot(snap, trimmed, hits, t("agent.shell")) : null;
    const results = found && narrowed(found, scope);
    const nav = results ? navigationOf(results, buildTree(results), layout, { searching: true }) : navigation(narrowed(snap, scope), layout, { only: repo, whole: snap });
    const rows = navRows(nav, { expanded, archiveOpen, searching, open }).filter((r) => r.kind !== "archive" || r.open);
    const elsewhere = found && scope !== null ? hitsElsewhere(found, scope, hubOf) : [];
    return { nav, rows, searching, searchLoading, elsewhere };
  }, [snap, query, expanded, archiveOpen, repo, open, search, layout, scope, t]);
}

/** The shown domains' repositories, by device: what the list can be narrowed to (components §3). */
export function useRepos() {
  const { snap, scope } = useShown();
  const layout = useLayout((s) => s.layout);
  return useMemo(() => {
    const shown = listedSnapshot(narrowed(snap, scope));
    const tree = buildTree(shown);
    return repoChoices(navigationOf(shown, tree, layout), tree);
  }, [snap, scope, layout]);
}

export const rowDomId = (key: string) => `row-${key.replace(/[^\w-]/g, "_")}`;
