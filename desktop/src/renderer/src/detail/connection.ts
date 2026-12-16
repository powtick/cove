import { useEffect, useReducer } from "react";
import { live } from "../data/live";
import { retryDomainConnectionOnHub } from "../data/settings-web";
import { DELAY, type Snapshot, type Translate } from "../shared";
import type { State } from "../state";
import { useStore } from "../store";

/*
 * What keeps a session from sending (states.md §2): the domain's hub out of reach, a version this App or
 * the hub cannot use, the device offline. It is said once, in the session's bottom area (the terminal
 * face and the new-session page: one line under the terminal or the box), and nowhere else.
 *
 * A problem shows only once it has lasted: `delay.show`; a hub that drops is first given `delay.grace`
 * (`delay.grace-restart` when it said it is restarting), during which the page goes on as usual and
 * what is sent waits. The hub does not keep messages for a device that is off (api.md
 * `host_unreachable`): sent to one, a message did not get through at once. A problem the window already
 * knew when it opened has lasted long enough.
 */

export type Problem =
  | { kind: "unreachable"; domain: string }
  | { kind: "clientOutdated"; domain: string }
  | { kind: "hubOutdated"; domain: string }
  | { kind: "offline"; machine: string; name: string };

/** What keeps a domain's sessions from sending: its hub out of reach, or a version one side cannot use. */
function hubProblem(snap: Snapshot, domain: string): Problem | null {
  const hub = snap.domains.find((d) => d.id === domain)?.hub;
  if (hub === "unreachable") return { kind: "unreachable", domain };
  if (hub === "client_outdated") return { kind: "clientOutdated", domain };
  return hub === "hub_outdated" ? { kind: "hubOutdated", domain } : null;
}

/**
 * What, if anything, keeps the machine's sessions from sending, as the snapshot says. A page with no
 * machine yet (a domain without one) gives the domain it is in: its hub is what it waits on.
 */
export function problemOf(snap: Snapshot, machineId: string, domain?: string | null): Problem | null {
  const m = snap.machines.find((x) => x.id === machineId);
  if (!m) return (domain ? hubProblem(snap, domain) : null) ?? { kind: "offline", machine: machineId, name: machineId };
  return hubProblem(snap, m.domain) ?? (m.status === "offline" ? { kind: "offline", machine: m.id, name: m.name } : null);
}

/** The one sentence (the bottom area's placeholder, the terminal's and the new-session page's line). */
export function problemText(t: Translate, p: Problem): string {
  switch (p.kind) {
    case "unreachable":
      return t("detail.unreachableComposer");
    case "clientOutdated":
      return t("detail.appOutdatedComposer");
    case "hubOutdated":
      return t("detail.hubOutdatedComposer");
    case "offline":
      return t("detail.offlineComposer", { machine: p.name });
  }
}

/** Retry takes the send button's place where retrying can help. */
export const canRetry = (p: Problem): boolean => p.kind === "unreachable" || p.kind === "hubOutdated";

/** What button, if any, replaces send while a session cannot send (states.md §2). */
export function problemAction(t: Translate, p: Problem, canUpdateApp: boolean): { label: string; run: () => void } | null {
  if (canRetry(p)) return { label: t("conn.retry"), run: () => retryConnection(p) };
  if (p.kind === "clientOutdated" && canUpdateApp) {
    return { label: t("conn.updateApp"), run: () => useStore.getState().openSettings("about") };
  }
  return null;
}

const keyOf = (p: Problem) => (p.kind === "offline" ? `offline:${p.machine}` : `${p.kind}:${p.domain}`);

/** When each problem on screen started, and how long it waits before it is said. */
const known = new Map<string, { at: number; wait: number }>();

function scan(s: State, opening: boolean) {
  const seen = new Set<string>();
  for (const m of s.snap.machines) {
    const p = problemOf(s.snap, m.id);
    if (!p) continue;
    const key = keyOf(p);
    seen.add(key);
    if (known.has(key)) continue;
    const wait = p.kind === "unreachable" ? (s.connection === "restart" ? DELAY["grace-restart"] : DELAY.grace) : DELAY.show;
    known.set(key, { at: opening ? Number.NEGATIVE_INFINITY : Date.now(), wait });
  }
  for (const key of [...known.keys()]) if (!seen.has(key)) known.delete(key);
}

scan(useStore.getState(), true);
// A new sample (another dataset or language) is a window opening again; anything else is the problem starting now.
useStore.subscribe((s, prev) => {
  if (s.snap !== prev.snap) scan(s, s.dataset !== prev.dataset || s.lang !== prev.lang);
});

/** How long the problem waits still before it is said (0 once it is, or when it is not on screen). */
export function waitLeft(p: Problem): number {
  const since = known.get(keyOf(p));
  return since ? Math.max(0, since.at + since.wait - Date.now()) : 0;
}

/** The machine's problem once it is to be said; until then the page carries on as usual. */
export function useProblem(machineId: string, domain?: string | null): Problem | null {
  const snap = useStore((s) => s.snap);
  const problem = problemOf(snap, machineId, domain);
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const left = problem ? waitLeft(problem) : 0;
  useEffect(() => {
    if (left <= 0) return;
    const timer = window.setTimeout(rerender, left);
    return () => window.clearTimeout(timer);
  }, [left]);
  return left > 0 ? null : problem;
}

/** Retry: in the App, connect to the domain's hub again; in the preview, the dev panel's sample connections come back. */
export function retryConnection(p: Problem): void {
  if (p.kind === "offline") return;
  if (live) {
    retryDomainConnectionOnHub(p.domain);
    return;
  }
  useStore.getState().setConnection("sample");
}
