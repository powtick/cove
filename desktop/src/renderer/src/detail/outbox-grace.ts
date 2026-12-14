import { expireOutgoing, subscribeOutgoing, waitingHubs } from "../data/outbox";
import type { Snapshot } from "../shared";
import { useStore } from "../store";
import { type Problem, waitLeft } from "./connection";

/*
 * The grace of a hub that went, for what was sent from here in it (states.md §2): once the problem is
 * said, what still waits for that hub did not get through and shows as unsent. connection.ts keeps the
 * clock; data/outbox.ts the messages, and sends them if the link comes back first.
 */

/** The domain's problem, if its hub is out of reach or cannot be used. */
function domainProblem(snap: Snapshot, hubId: string): Problem | null {
  const hub = snap.domains.find((d) => d.id === hubId)?.hub;
  if (hub === "unreachable") return { kind: "unreachable", domain: hubId };
  if (hub === "client_outdated") return { kind: "clientOutdated", domain: hubId };
  return hub === "hub_outdated" ? { kind: "hubOutdated", domain: hubId } : null;
}

let timer = 0;

function settle(): void {
  window.clearTimeout(timer);
  const { snap } = useStore.getState();
  let next = Number.POSITIVE_INFINITY;
  for (const hubId of waitingHubs()) {
    const problem = domainProblem(snap, hubId);
    if (!problem) continue;
    const left = waitLeft(problem);
    if (left > 0) next = Math.min(next, left);
    else expireOutgoing(hubId);
  }
  if (next < Number.POSITIVE_INFINITY) timer = window.setTimeout(settle, next);
}

useStore.subscribe((s, prev) => {
  if (s.snap !== prev.snap) settle();
});
subscribeOutgoing(settle);
