// Pure state machine for all-device update rounds (docs/architecture/api.md §3.5, boundary.md “All-updates”,
// tables.md §3.2 `updates` / `update_targets`):
// - `UpdateRound.total / done / failed` count ONLY `role = "node"` targets (hub is reported separately in `hub`).
// - The hub's own device can have both a `hub` row and a `node` row in the same round.
// - If the new hub fails to start and rolls back, the old hub marks the hub row and the round `failed` and
//   pushes ZERO nodes.
// - `update/retry` opens a new round targeting every online device not yet on the target version, skipping the hub
//   when the hub is already on that version.
// - Offline nodes reconnecting older than the hub auto-upgrade standalone (no `round`).
import type { UpdateRound } from "../../ops/index.js";
import type { UpdateTargetState } from "../../shared/schemas/device.js";
import { olderThan } from "../../shared/version.js";

export type UpdateRole = "hub" | "node";
export type UpdateRoundState = "running" | "done" | "failed";

export interface AvailableUpdate {
  readonly version: string;
  readonly notes_url?: string | undefined;
}

export interface UpdateRow {
  readonly id: string;
  readonly version: string;
  readonly state: UpdateRoundState;
  readonly started_at: string;
  readonly finished_at: string | null;
}

/** One round, as far as the hub itself is concerned. */
export interface HubUpgrade {
  readonly started_at: string;
  readonly finished_at: string | null;
  readonly done: boolean;
}

export interface UpdateTargetRow {
  readonly update_id: string;
  readonly device_id: string;
  readonly role: UpdateRole;
  readonly state: UpdateTargetState;
  readonly error_name: string | null;
}

export interface PlannedTarget {
  readonly device_id: string;
  readonly role: UpdateRole;
}

export interface OnlineNodeTarget {
  readonly device_id: string;
  readonly version: string;
  readonly platform: string;
  readonly arch: string | null;
}

export interface PlannedRound {
  readonly version: string;
  readonly includeHub: boolean;
  readonly targets: readonly PlannedTarget[];
}

export type PlanOutcome =
  | { readonly ok: true; readonly plan: PlannedRound }
  | { readonly ok: false; readonly error: "update_in_progress" | "no_update_available" }
  | { readonly ok: false; readonly error: "version_changed"; readonly available: string };

/** Projects `updates` + `update_targets` rows into the public `UpdateRound` summary (`total/done/failed` count ONLY nodes). */
export function summarizeRound(update: UpdateRow, targets: readonly UpdateTargetRow[]): UpdateRound {
  const hubTarget = targets.find((t) => t.role === "hub");
  const nodeTargets = targets.filter((t) => t.role === "node");
  let done = 0;
  let failed = 0;
  for (const target of nodeTargets) {
    if (target.state === "done") done++;
    else if (target.state === "failed") failed++;
  }
  return {
    id: update.id,
    version: update.version,
    state: update.state,
    ...(hubTarget === undefined ? {} : { hub: hubTarget.state }),
    total: nodeTargets.length,
    done,
    failed,
    started_at: update.started_at,
    ...(update.finished_at === null ? {} : { finished_at: update.finished_at }),
  };
}

function selectTargets(version: string, hubDeviceId: string, hubVersion: string, onlineNodes: readonly OnlineNodeTarget[]): PlannedRound {
  const includeHub = olderThan(hubVersion, version);
  const targets: PlannedTarget[] = [];
  if (includeHub) targets.push({ device_id: hubDeviceId, role: "hub" });
  const outdatedNodes = onlineNodes
    .filter((node) => olderThan(node.version, version))
    .map((node) => node.device_id)
    .sort();
  for (const deviceId of outdatedNodes) targets.push({ device_id: deviceId, role: "node" });
  return { version, includeHub, targets };
}

/** Plans `_cove/update/start`: checks version match and selects the hub (if older) plus every older online node. */
export function planUpdateStart(input: {
  readonly requestedVersion: string;
  readonly available: AvailableUpdate | undefined;
  readonly running: boolean;
  readonly hubDeviceId: string;
  readonly hubVersion: string;
  readonly onlineNodes: readonly OnlineNodeTarget[];
}): PlanOutcome {
  if (input.running) return { ok: false, error: "update_in_progress" };
  if (input.available === undefined) return { ok: false, error: "no_update_available" };
  if (input.requestedVersion !== input.available.version) {
    return { ok: false, error: "version_changed", available: input.available.version };
  }
  const plan = selectTargets(input.available.version, input.hubDeviceId, input.hubVersion, input.onlineNodes);
  if (plan.targets.length === 0) return { ok: false, error: "no_update_available" };
  return { ok: true, plan };
}

/** Plans `_cove/update/retry`: opens a new round for every online device still older than target version, skipping hub if updated. */
export function planUpdateRetry(input: {
  readonly available: AvailableUpdate | undefined;
  readonly latestRound: UpdateRow | undefined;
  readonly running: boolean;
  readonly hubDeviceId: string;
  readonly hubVersion: string;
  readonly onlineNodes: readonly OnlineNodeTarget[];
}): PlanOutcome {
  if (input.running) return { ok: false, error: "update_in_progress" };
  const targetVersion = pickRetryVersion(input.available?.version, input.latestRound?.version);
  if (targetVersion === undefined) return { ok: false, error: "no_update_available" };
  const plan = selectTargets(targetVersion, input.hubDeviceId, input.hubVersion, input.onlineNodes);
  if (plan.targets.length === 0) return { ok: false, error: "no_update_available" };
  return { ok: true, plan };
}

function pickRetryVersion(available: string | undefined, latest: string | undefined): string | undefined {
  if (available === undefined) return latest;
  if (latest === undefined) return available;
  return olderThan(latest, available) ? available : latest;
}

/** Derives the round state from all its targets: `"running"` while any target is pending/updating, else `"failed"` if any failed, else `"done"`. */
export function decideRoundCompletion(targets: readonly Pick<UpdateTargetRow, "state">[]): UpdateRoundState {
  let anyFailed = false;
  for (const target of targets) {
    if (target.state === "pending" || target.state === "updating") return "running";
    if (target.state === "failed") anyFailed = true;
  }
  return anyFailed ? "failed" : "done";
}

export type HubReconcileAction =
  | { readonly kind: "noop" }
  | { readonly kind: "hub_failed"; readonly hubDeviceId: string; readonly error: "hub_rollback" }
  | { readonly kind: "hub_done"; readonly hubDeviceId: string; readonly nodesToPush: readonly string[]; readonly finishRound: "done" | "failed" | undefined };

/**
 * Reconciles a `running` round when the hub starts up after self-upgrade or rollback:
 * - If the running hub is NOT at `update.version` (rolled back to old binary): mark hub & round `failed`, push ZERO nodes.
 * - If the running hub IS at `update.version`: mark hub `done` and push all pending node targets.
 */
export function reconcileHubStart(update: UpdateRow, targets: readonly UpdateTargetRow[], runningHubVersion: string): HubReconcileAction {
  if (update.state !== "running") return { kind: "noop" };
  const hubTarget = targets.find((t) => t.role === "hub");
  if (hubTarget === undefined || hubTarget.state === "done" || hubTarget.state === "failed") return { kind: "noop" };
  if (runningHubVersion !== update.version) {
    return { kind: "hub_failed", hubDeviceId: hubTarget.device_id, error: "hub_rollback" };
  }
  const nodesToPush = targets
    .filter((t) => t.role === "node" && t.state === "pending")
    .map((t) => t.device_id)
    .sort();
  const afterHub = targets.map((t) => (t.role === "hub" ? { ...t, state: "done" as const } : t));
  const nextState = decideRoundCompletion(afterHub);
  return {
    kind: "hub_done",
    hubDeviceId: hubTarget.device_id,
    nodesToPush,
    finishRound: nextState === "running" ? undefined : nextState,
  };
}

/** Whether a node reconnecting on `/node` is older than the hub and should auto-upgrade standalone (outside any round). */
export function shouldAutoUpgradeNode(nodeVersion: string, hubVersion: string): boolean {
  return olderThan(nodeVersion, hubVersion);
}
