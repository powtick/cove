// Renderer-only state and wrappers around `settings-ops.ts` bound to Electron `bridge` and `live`.

import { create, useStore as useZustand } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { bridge } from "../platform/electron";
import { useStore } from "../store";
import { recordWriteFailure } from "./actions";
import { type HubData, NO_HUB } from "./hub";
import { live } from "./live";
import { useOpsState } from "./ops-state";
import { type DomainNotice, domainNoticeOf, domainsWith, fetchNotifyPrefsOp, leaveDomainOp, type NotifyPrefs, setNotifyPrefsOp } from "./settings-ops";

const DEFAULT_PREFS: NotifyPrefs = { pending: true, done: true, error: true, sound: true };

interface NotifyPrefsState {
  readonly byHub: Readonly<Record<string, NotifyPrefs>>;
  readonly loading: Readonly<Record<string, boolean>>;
  setPrefs(hubId: string, prefs: NotifyPrefs): void;
  setLoading(hubId: string, loading: boolean): void;
  clearDomain(hubId: string): void;
  reset(): void;
}

export const useNotifyPrefsState = create<NotifyPrefsState>()((set) => ({
  byHub: {},
  loading: {},
  setPrefs: (hubId, prefs) => set((s) => ({ byHub: { ...s.byHub, [hubId]: prefs } })),
  setLoading: (hubId, loading) => set((s) => ({ loading: { ...s.loading, [hubId]: loading } })),
  clearDomain: (hubId) =>
    set((s) => {
      if (!(hubId in s.byHub) && !(hubId in s.loading)) return s;
      const { [hubId]: _p, ...byHub } = s.byHub;
      const { [hubId]: _l, ...loading } = s.loading;
      return { byHub, loading };
    }),
  reset: () => set({ byHub: {}, loading: {} }),
}));

/** Loads `_cove/client/notify_prefs` for `hubId` when connected. */
export async function loadNotifyPrefsOnHub(hubId: string): Promise<void> {
  if (!live?.link(hubId)?.ready) return;
  const state = useNotifyPrefsState.getState();
  if (state.loading[hubId]) return;
  state.setLoading(hubId, true);
  try {
    const prefs = await fetchNotifyPrefsOp(live, hubId);
    useNotifyPrefsState.getState().setPrefs(hubId, prefs);
  } catch (error) {
    recordWriteFailure(`notify:${hubId}`, { hubId, op: "_cove/client/notify_prefs", error });
  } finally {
    useNotifyPrefsState.getState().setLoading(hubId, false);
  }
}

/** Updates one notification switch on `hubId` via `_cove/client/set_notify_prefs` with rollback on error. */
export async function updateNotifyPrefOnHub(hubId: string, key: keyof NotifyPrefs, value: boolean): Promise<boolean> {
  if (!live) return false;
  const opKey = `notify:${hubId}`;
  useOpsState.getState().clearError(opKey);
  const state = useNotifyPrefsState.getState();
  if (state.loading[hubId]) return false;
  const prev = state.byHub[hubId] ?? DEFAULT_PREFS;
  const next: NotifyPrefs = { ...prev, [key]: value };
  state.setLoading(hubId, true);
  state.setPrefs(hubId, next);
  try {
    const confirmed = await setNotifyPrefsOp(live, hubId, next);
    useNotifyPrefsState.getState().setPrefs(hubId, confirmed);
    return true;
  } catch (error) {
    useNotifyPrefsState.getState().setPrefs(hubId, prev);
    recordWriteFailure(opKey, { hubId, op: "_cove/client/set_notify_prefs", error });
    return false;
  } finally {
    useNotifyPrefsState.getState().setLoading(hubId, false);
  }
}

/** Leaves `hubId` on this device only: calls `hub.leave`, drops local cache, and closes the device drawer. */
export async function leaveDomainOnHub(hubId: string): Promise<boolean> {
  const hubBridge = bridge()?.hub;
  if (!live || !hubBridge) return false;
  const opKey = `domain:${hubId}`;
  useOpsState.getState().clearError(opKey);
  const res = await leaveDomainOp(hubBridge, live, hubId);
  if (!res.ok) {
    recordWriteFailure(opKey, { hubId, op: "hub/leave", error: new Error(res.error.name) });
    return false;
  }
  useStore.setState((s) => (s.domain === hubId ? { drawer: null } : {}));
  return true;
}

/** Retries connecting a domain immediately by bouncing its main-process connection. */
export function retryDomainConnectionOnHub(hubId: string): void {
  const hubBridge = bridge()?.hub;
  if (!hubBridge) return;
  hubBridge.close(hubId);
  hubBridge.open(hubId);
}

/** Reactive notice (`outdated`, `hub_outdated`, `credential_revoked`, `wrong_hub`) for one domain. */
export function useDomainNotice(hubId: string | undefined): DomainNotice | null {
  return useZustand(
    live?.store ?? NO_HUB,
    useShallow((s) => {
      if (!hubId) return null;
      const entry = s.domains[hubId];
      return entry ? domainNoticeOf(entry) : null;
    }),
  );
}

/** Whether `hubId` currently has a ready ABP link. */
/** The domains the notification settings list; null in a browser tab, whose samples list them all. */
export function usePushDomains(): readonly string[] | null {
  const domains = useZustand(
    live?.store ?? NO_HUB,
    useShallow((hub: HubData) => domainsWith(hub, "push")),
  );
  return live ? domains : null;
}

export function useDomainReady(hubId: string | undefined): boolean {
  return useZustand(live?.store ?? NO_HUB, (s) => (hubId ? s.domains[hubId]?.ready === true : false));
}
