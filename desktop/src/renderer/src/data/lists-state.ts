// Reactive store for App-mode archive pagination, server-backed search results, and archived-session
// resume previews. Kept separate from `store.ts` so there are no import cycles.

import type { CoveSession } from "@cove/backend/ops";
import { create } from "zustand";
import { recordWriteFailure } from "./actions";
import { CoveError } from "./link";
import { ARCHIVE_PAGE_LIMIT, listArchivedPage, previewResumeSession, type ResumeOptions, type ResumePreviewResult, resumeArchivedSession, searchDomainSessions } from "./lists-ops";
import { feed, live } from "./live";
import { useOpsState } from "./ops-state";
import { scoped, unscoped } from "./view";

export interface DomainArchive {
  readonly items: readonly CoveSession[];
  readonly next?: string;
  readonly loading: boolean;
  readonly loaded: boolean;
  readonly error?: string;
}

export interface SearchState {
  readonly query: string;
  readonly active: Readonly<Record<string, readonly CoveSession[]>>;
  readonly archived: Readonly<Record<string, readonly CoveSession[]>>;
  readonly loading: boolean;
  readonly seq: number;
}

export interface ResumePreviewState {
  readonly loading: boolean;
  readonly preview?: ResumePreviewResult;
  readonly locationRequiredBranch?: string;
  readonly restoring?: boolean;
  readonly error?: string;
}

interface ListsState {
  readonly archive: Readonly<Record<string, DomainArchive>>;
  readonly search: SearchState;
  readonly resumePreviews: Readonly<Record<string, ResumePreviewState>>;
  setArchive(hubId: string, entry: DomainArchive): void;
  removeArchived(hubId: string, sessionId: string): void;
  setSearch(patch: Partial<SearchState>): void;
  setResumePreview(sessionKey: string, state: ResumePreviewState): void;
  clearResumePreview(sessionKey: string): void;
  clearDomain(hubId: string): void;
  reset(): void;
}

const EMPTY_SEARCH: SearchState = { query: "", active: {}, archived: {}, loading: false, seq: 0 };

export const useListsState = create<ListsState>()((set) => ({
  archive: {},
  search: EMPTY_SEARCH,
  resumePreviews: {},
  setArchive: (hubId, entry) => set((s) => ({ archive: { ...s.archive, [hubId]: entry } })),
  removeArchived: (hubId, sessionId) =>
    set((s) => {
      const cur = s.archive[hubId];
      if (!cur) return s;
      return { archive: { ...s.archive, [hubId]: { ...cur, items: cur.items.filter((x) => x.summary.id !== sessionId) } } };
    }),
  setSearch: (patch) => set((s) => ({ search: { ...s.search, ...patch } })),
  setResumePreview: (sessionKey, state) => set((s) => ({ resumePreviews: { ...s.resumePreviews, [sessionKey]: state } })),
  clearResumePreview: (sessionKey) =>
    set((s) => {
      if (!(sessionKey in s.resumePreviews)) return s;
      const { [sessionKey]: _gone, ...resumePreviews } = s.resumePreviews;
      return { resumePreviews };
    }),
  clearDomain: (hubId) =>
    set((s) => {
      const { [hubId]: _a, ...archive } = s.archive;
      const { [hubId]: _sa, ...active } = s.search.active;
      const { [hubId]: _sr, ...archived } = s.search.archived;
      const prefix = scoped(hubId, "");
      const resumePreviews = Object.fromEntries(Object.entries(s.resumePreviews).filter(([k]) => !k.startsWith(prefix)));
      return { archive, search: { ...s.search, active, archived }, resumePreviews };
    }),
  reset: () => set({ archive: {}, search: EMPTY_SEARCH, resumePreviews: {} }),
}));

function mergeUnique(prev: readonly CoveSession[], incoming: readonly CoveSession[]): CoveSession[] {
  const byId = new Map<string, CoveSession>();
  for (const item of prev) byId.set(item.summary.id, item);
  for (const item of incoming) byId.set(item.summary.id, item);
  return [...byId.values()];
}

function archiveEntry(items: readonly CoveSession[], next: string | undefined, flags: { loading: boolean; loaded: boolean; error?: string }): DomainArchive {
  return { items, ...(next ? { next } : {}), loading: flags.loading, loaded: flags.loaded, ...(flags.error ? { error: flags.error } : {}) };
}

function errorMessage(error: unknown): string {
  if (error instanceof CoveError) return error.name;
  return error instanceof Error ? error.message : String(error);
}

/** Loads the first page (or next cursor page when `more` is true) of archived sessions for `hubId`. */
export async function loadArchiveForHub(hubId: string, more = false): Promise<void> {
  if (!live?.link(hubId)?.ready) return;
  const cur = useListsState.getState().archive[hubId];
  if (cur?.loading || (more && !cur?.next) || (!more && cur?.loaded)) return;
  const after = more ? cur?.next : undefined;
  useListsState.getState().setArchive(hubId, archiveEntry(cur?.items ?? [], cur?.next, { loading: true, loaded: cur?.loaded ?? false }));
  try {
    const page = await listArchivedPage(live, hubId, { ...(after ? { after } : {}), limit: ARCHIVE_PAGE_LIMIT });
    const latest = useListsState.getState().archive[hubId];
    const items = more ? mergeUnique(latest?.items ?? [], page.items) : page.items;
    useListsState.getState().setArchive(hubId, archiveEntry(items, page.next, { loading: false, loaded: true }));
  } catch (error) {
    const latest = useListsState.getState().archive[hubId];
    useListsState.getState().setArchive(hubId, archiveEntry(latest?.items ?? [], latest?.next, { loading: false, loaded: latest?.loaded ?? false, error: errorMessage(error) }));
  }
}

/** Ensures the first archive page (or, `more`, the next one) is loaded for every ready domain. */
export async function loadArchiveForReadyDomains(more = false, only: string | null = null): Promise<void> {
  if (!live) return;
  const hub = live.store.getState();
  const targets = hub.order.filter((id) => hub.domains[id]?.ready && (only === null || id === only));
  await Promise.all(targets.map((id) => loadArchiveForHub(id, more)));
}

/** Whether any domain (or the `only` one shown) still has another page of archived sessions to fetch. */
export function hasMoreArchive(archive: Readonly<Record<string, DomainArchive>>, only: string | null = null): boolean {
  return Object.entries(archive).some(([hubId, entry]) => entry.next !== undefined && (only === null || hubId === only));
}

/**
 * Queries `_cove/session/list` across ready domains for active + archived matches. A domain that cannot answer is left
 * out of the result, so the list searches its cache instead (`searchSnapshot`).
 */
export async function runHubSearch(query: string): Promise<void> {
  const runtime = live;
  if (!runtime) return;
  const trimmed = query.trim();
  const nextSeq = useListsState.getState().search.seq + 1;
  if (!trimmed) {
    useListsState.getState().setSearch({ query: "", active: {}, archived: {}, loading: false, seq: nextSeq });
    return;
  }
  // The last query's hits don't answer this one: until the hubs do, each domain searches its cache.
  useListsState.getState().setSearch({ query: trimmed, active: {}, archived: {}, loading: true, seq: nextSeq });
  const hub = runtime.store.getState();
  const targets = hub.order.filter((id) => hub.domains[id]?.ready);
  const results = await Promise.all(
    targets.map(async (hubId): Promise<{ hubId: string; active: readonly CoveSession[]; archived: readonly CoveSession[] } | null> => {
      try {
        const res = await searchDomainSessions(runtime, hubId, trimmed);
        return { hubId, ...res };
      } catch {
        return null;
      }
    }),
  );
  if (useListsState.getState().search.seq !== nextSeq) return;
  const active: Record<string, readonly CoveSession[]> = {};
  const archived: Record<string, readonly CoveSession[]> = {};
  for (const r of results) {
    if (!r) continue;
    active[r.hubId] = r.active;
    archived[r.hubId] = r.archived;
  }
  useListsState.getState().setSearch({ query: trimmed, active, archived, loading: false, seq: nextSeq });
}

/** Loads `_cove/session/resume_preview` for an archived session shown on screen. */
export async function fetchResumePreviewOnHub(sessionKey: string): Promise<void> {
  if (!live || !unscoped(sessionKey)) return;
  const prev = useListsState.getState().resumePreviews[sessionKey];
  useListsState.getState().setResumePreview(sessionKey, { ...prev, loading: true });
  try {
    const preview = await previewResumeSession(live, sessionKey);
    useListsState.getState().setResumePreview(sessionKey, { loading: false, preview });
  } catch (error) {
    const reason = error instanceof CoveError ? error.name : error instanceof Error ? error.message : String(error);
    useListsState.getState().setResumePreview(sessionKey, { loading: false, error: reason });
  }
}

export type ResumeOutcome = { readonly ok: true; readonly scopedId: string } | { readonly ok: false; readonly locationRequired?: string };

/** Resumes an archived session (`_cove/session/resume`), handling `location_required` and `result_unknown`. */
export async function resumeSessionOnHub(sessionKey: string, options: ResumeOptions = {}): Promise<ResumeOutcome> {
  if (!live) return { ok: false };
  const parsed = unscoped(sessionKey);
  if (!parsed) return { ok: false };
  const listed = live.store.getState().domains[parsed.hub]?.data.sessions[parsed.id];
  if (listed && !listed.archived_at) {
    useOpsState.getState().setError(sessionKey, "already_live");
    return { ok: false };
  }
  useOpsState.getState().clearError(sessionKey);
  const prev = useListsState.getState().resumePreviews[sessionKey];
  useListsState.getState().setResumePreview(sessionKey, { loading: false, ...prev, restoring: true });
  const requestId = crypto.randomUUID();
  try {
    const { scopedId } = await resumeArchivedSession(live, sessionKey, { ...options, requestId });
    // The archived conversation can still be subscribed to its old run.
    const open = feed?.store.getState().open;
    if (open?.hubId === parsed.hub && open.id === parsed.id) feed?.resubscribe();
    useListsState.getState().removeArchived(parsed.hub, parsed.id);
    useListsState.getState().clearResumePreview(sessionKey);
    useOpsState.getState().expectOpen(scopedId);
    return { ok: true, scopedId };
  } catch (error) {
    useListsState.getState().setResumePreview(sessionKey, { loading: false, ...prev, restoring: false });
    if (error instanceof CoveError && error.name === "service_removed") await fetchResumePreviewOnHub(sessionKey);
    if (error instanceof CoveError && error.name === "location_required") {
      const branch = typeof error.data.branch === "string" ? error.data.branch : "";
      useListsState.getState().setResumePreview(sessionKey, {
        loading: false,
        ...(prev?.preview ? { preview: prev.preview } : {}),
        locationRequiredBranch: branch,
        restoring: false,
      });
      return { ok: false, locationRequired: branch };
    }
    recordWriteFailure(sessionKey, {
      hubId: parsed.hub,
      op: "_cove/session/resume",
      error,
      requestId,
      onDone: () => {
        useListsState.getState().removeArchived(parsed.hub, parsed.id);
        useOpsState.getState().expectOpen(sessionKey);
      },
    });
    return { ok: false };
  }
}
