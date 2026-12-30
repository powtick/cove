// The domain counts node targets only. The version row also counts the hub when it is a target.
import type { Domain } from "@cove/backend/ops";
import { DELAY } from "../shared";
import type { HubData, HubDataOptions, HubDataRuntime } from "./hub";
import type { DomainData } from "./sync";
import { scoped } from "./view";

/** Where one device is in an update round (modules §4“Update All”). */
export type Step = "updating" | "updated" | "failed";

/** One round of Update All in one domain: the hub first, then every node that was online. */
export interface Round {
  /** Null: the hub already runs the version. */
  hub: Step | null;
  nodes: Record<string, Step>;
  /** Why a node failed, by the name the hub gives it. */
  errors: Record<string, string>;
  /** The hub and the online nodes in the round. */
  total: number;
  done: number;
  failed: number;
  state: "running" | "done" | "failed";
}

/** How long “Updated” stays on the cards after a successful round (modules §4). */
export const UPDATED_MS = DELAY.update;

function stepOf(status: string | undefined): Step | null {
  if (status === "done") return "updated";
  return status === "updating" || status === "failed" ? status : null;
}

function progress(hubId: string, devices: DomainData["devices"], round: NonNullable<Domain["update"]["round"]>): Round {
  const hub = stepOf(round.hub);
  const nodes: Round["nodes"] = {};
  const errors: Round["errors"] = {};
  if (hub !== "failed") {
    for (const device of Object.values(devices)) {
      const key = scoped(hubId, device.id);
      const step = stepOf(device.node?.update);
      if (step) nodes[key] = step;
      if (step === "failed" && device.node?.update_error) errors[key] = device.node.update_error;
    }
  }
  return {
    hub,
    nodes,
    errors,
    done: round.done + Number(hub === "updated"),
    failed: round.failed + Number(hub === "failed"),
    total: round.total + Number(round.hub !== undefined),
    state: round.state === "done" ? "done" : round.state === "failed" ? "failed" : "running",
  };
}

/** Only subscriptions drive progress. A completed round remains in domain/get across restarts. */
export function watchRounds(runtime: HubDataRuntime, clock: HubDataOptions["clock"], put: (rounds: Record<string, Round>) => void) {
  let cancel: (() => void) | undefined;
  const show = (hub: HubData) => {
    cancel?.();
    const now = clock.now();
    const rounds: Record<string, Round> = {};
    let next = Infinity;
    for (const id of hub.order) {
      const data = hub.domains[id]?.data;
      const round = data?.domain?.update.round;
      if (!data || !round) continue;
      if (round.state === "done") {
        const left = round.finished_at ? Date.parse(round.finished_at) + UPDATED_MS - now : 0;
        if (left <= 0) continue;
        next = Math.min(next, left);
      }
      rounds[id] = progress(id, data.devices, round);
    }
    put(rounds);
    cancel = Number.isFinite(next) ? clock.after(next, () => show(runtime.store.getState())) : undefined;
  };
  show(runtime.store.getState());
  const off = runtime.store.subscribe((hub, prev) => {
    if (
      hub.order !== prev.order ||
      hub.order.some((id) => {
        const a = hub.domains[id]?.data;
        const b = prev.domains[id]?.data;
        return a?.domain?.update.round !== b?.domain?.update.round || a?.devices !== b?.devices;
      })
    )
      show(hub);
  });
  return () => {
    cancel?.();
    off();
  };
}
