// `_cove/update/start`, `_cove/update/retry`, hub-boot reconciliation, node `update_status` consumption, and
// reconnect auto-upgrade for older offline nodes (docs/architecture/api.md §3.5, §6, boundary.md “All-updates”).
import type { OpParams, OpResult, UpdateRound } from "../../ops/index.js";
import type { HubToNode, NodeToHub } from "../../ops/node-control.js";
import type { SqlRunner } from "../../platform/db.js";
import { releaseTarget } from "../../shared/release.js";
import { hubDevice } from "../db/repos/devices.js";
import { deleteJobByKey, insertJob } from "../db/repos/jobs.js";
import {
  finishUpdateRound,
  getLatestUpdate,
  getRunningUpdate,
  getUpdateTargets,
  insertUpdateRound,
  listActiveNodesWithDevice,
  reconcileFailedNode,
  recordDispatch,
  updateTargetState,
} from "../db/repos/updates.js";
import { JOB_KINDS } from "../jobs/kinds.js";
import { type Outcome, ok, Refused, refusal, refuse } from "../outcome.js";
import { type ReleaseStore, verifyStoredRelease } from "../updates/releases.js";
import {
  type AvailableUpdate,
  decideRoundCompletion,
  type OnlineNodeTarget,
  type PlannedRound,
  planUpdateRetry,
  planUpdateStart,
  reconcileHubStart,
  shouldAutoUpgradeNode,
  summarizeRound,
  type UpdateRow,
  type UpdateTargetRow,
} from "../updates/round.js";
import { commitTx, type Effects, type Handled, type HandlerDeps, jsonObject } from "./context.js";

export type NodeUpdateFrame = Extract<HubToNode, { type: "update" }>;

export interface UpdateHandlerDeps extends HandlerDeps {
  readonly restartHub?: (() => void) | undefined;
  readonly releases?: ReleaseStore | undefined;
  readonly releasePublicKeyPem?: string | undefined;
  /** Dispatches an `update` control frame to an online node. */
  readonly dispatchToNode?: ((deviceId: string, frame: NodeUpdateFrame) => void) | undefined;
  /** Stages the new hub and runs its migrations. It takes effect when this hub stops; `{ ok: false, error }` leaves this one in place. */
  readonly upgradeHub?: ((version: string) => Promise<{ readonly ok: true } | { readonly ok: false; readonly error: string }>) | undefined;
  /** Nobody waits for `upgradeHub`: what it threw, or the name it was refused with, is reported here. */
  readonly onUpgradeError?: ((error: unknown) => void) | undefined;
}

export interface NodeUpdateReportResult {
  readonly standalone: boolean;
  readonly round?: UpdateRound | undefined;
  readonly effects: Effects;
}

/** Loads the latest update round summarized as `UpdateRound`, if any exists. */
export async function loadLatestUpdateRound(deps: HandlerDeps): Promise<UpdateRound | undefined> {
  const latest = await getLatestUpdate(deps.db);
  if (latest === undefined) return undefined;
  const targets = await getUpdateTargets(deps.db, latest.id);
  return summarizeRound(latest, targets);
}

async function gatherPlanningContext(deps: UpdateHandlerDeps): Promise<{
  readonly running: boolean;
  readonly latestRound: UpdateRow | undefined;
  readonly hubDeviceId: string | undefined;
  readonly onlineNodes: readonly OnlineNodeTarget[];
}> {
  const [runningRow, latestRound, hubDev, allActiveNodes] = await Promise.all([getRunningUpdate(deps.db), getLatestUpdate(deps.db), hubDevice(deps.db), listActiveNodesWithDevice(deps.db)]);
  const onlineNodes = allActiveNodes.filter((n) => deps.live.node(n.device_id)?.online === true);
  return { running: runningRow !== undefined, latestRound, hubDeviceId: hubDev?.id, onlineNodes };
}

/** `_cove/update/start`: starts an all-device update round (hub first if older, then every online node older than target). */
export async function updateStart(deps: UpdateHandlerDeps, params: OpParams<"update/start">): Promise<Outcome<Handled<OpResult<"update/start">>>> {
  const ctx = await gatherPlanningContext(deps);
  if (ctx.hubDeviceId === undefined) return refuse("internal");
  const planned = planUpdateStart({
    requestedVersion: params.version,
    available: deps.availableUpdate?.(),
    running: ctx.running,
    hubDeviceId: ctx.hubDeviceId,
    hubVersion: deps.hub.version,
    onlineNodes: ctx.onlineNodes,
  });
  if (!planned.ok) {
    return planned.error === "version_changed" ? refuse("version_changed", { available: planned.available }) : refuse(planned.error);
  }
  return beginPlannedRound(deps, planned.plan, ctx.hubDeviceId, ctx.onlineNodes);
}

/** `_cove/update/retry`: opens a new round for all online devices not yet at target version, skipping the hub if already updated. */
export async function updateRetry(deps: UpdateHandlerDeps, _params: OpParams<"update/retry">): Promise<Outcome<Handled<OpResult<"update/retry">>>> {
  const ctx = await gatherPlanningContext(deps);
  if (ctx.hubDeviceId === undefined) return refuse("internal");
  const planned = planUpdateRetry({
    available: deps.availableUpdate?.(),
    latestRound: ctx.latestRound,
    running: ctx.running,
    hubDeviceId: ctx.hubDeviceId,
    hubVersion: deps.hub.version,
    onlineNodes: ctx.onlineNodes,
  });
  if (!planned.ok) {
    return planned.error === "version_changed" ? refuse("version_changed", { available: planned.available }) : refuse(planned.error);
  }
  return beginPlannedRound(deps, planned.plan, ctx.hubDeviceId, ctx.onlineNodes);
}

async function beginPlannedRound(
  deps: UpdateHandlerDeps,
  plan: PlannedRound,
  hubDeviceId: string,
  onlineNodes: readonly OnlineNodeTarget[],
): Promise<Outcome<Handled<{ readonly round: UpdateRound }>>> {
  const now = deps.clock.now();
  const roundId = deps.newId();
  const created = await refusal(() =>
    commitTx(deps)(async (tx) => {
      const inserted = await insertUpdateRound(tx, { id: roundId, version: plan.version, targets: plan.targets }, now);
      if (!inserted.ok) throw new Refused("update_in_progress");
      if (plan.includeHub) {
        await updateTargetState(tx, { update_id: roundId, device_id: hubDeviceId, role: "hub", state: "updating" }, now);
      }
      await insertJob(tx, { id: deps.newId(), kind: JOB_KINDS.update_round, dedupe_key: roundId, params: jsonObject({ update_id: roundId, version: plan.version }), run_at: now }, now);
      return ok(inserted.update);
    }),
  );
  if (!created.ok) return created;

  const affectedDevices = new Set<string>(plan.targets.map((t) => t.device_id));
  // Never push nodes while the hub itself has not successfully upgraded and booted at the target version.
  if (!plan.includeHub) {
    const nodeIds = plan.targets.filter((t) => t.role === "node").map((t) => t.device_id);
    await dispatchNodesForRound(deps, roundId, plan.version, nodeIds, onlineNodes);
  }

  const latest = (await getRunningUpdate(deps.db)) ?? (await getLatestUpdate(deps.db));
  const targets = await getUpdateTargets(deps.db, roundId);
  const round = summarizeRound(latest?.id === roundId ? latest : created.value, targets);
  return ok({
    result: { round },
    effects: { domain: true, devices: [...affectedDevices].sort(), ...(plan.includeHub && { upgrade_hub: { round: roundId, device: hubDeviceId, version: plan.version } }) },
  });
}

/** After the call was answered: a migration can take minutes, and this hub goes on serving until it restarts. */
export async function upgradeHubForRound(deps: UpdateHandlerDeps, { round, device, version }: NonNullable<Effects["upgrade_hub"]>, apply: (effects: Effects) => Promise<void>): Promise<void> {
  if (deps.upgradeHub === undefined) return;
  try {
    const refused: unknown = await deps.upgradeHub(version).then(
      (result) => (result.ok ? undefined : result.error),
      (thrown: unknown) => thrown ?? "internal",
    );
    if (refused === undefined) return await apply({ restart_hub: true });
    deps.onUpgradeError?.(refused);
    await failHubAndRound(deps, round, device, typeof refused === "string" ? refused : "internal", deps.clock.now());
    await apply({ domain: true, devices: [device] });
  } catch (error) {
    deps.onUpgradeError?.(error);
  }
}

async function failHubAndRound(deps: UpdateHandlerDeps, roundId: string, hubDeviceId: string, errorName: string, now: Date): Promise<void> {
  // Lock order: updates → update_targets → jobs.
  await deps.db.transaction(async (tx) => {
    await finishUpdateRound(tx, roundId, "failed", now);
    await updateTargetState(tx, { update_id: roundId, device_id: hubDeviceId, role: "hub", state: "failed", error_name: errorName }, now);
    await deleteJobByKey(tx, JOB_KINDS.update_round, roundId);
  });
}

async function dispatchNodesForRound(deps: UpdateHandlerDeps, roundId: string, version: string, nodeDeviceIds: readonly string[], knownNodes: readonly OnlineNodeTarget[]): Promise<void> {
  const byId = new Map(knownNodes.map((n) => [n.device_id, n]));
  const now = deps.clock.now();
  const signed = new Map<string, Awaited<ReturnType<typeof buildSignedUpdateFrame>>>();
  const frames = new Map<string, NodeUpdateFrame>();
  const targets: { device: string; error?: string }[] = [];
  for (const device of nodeDeviceIds) {
    const node = byId.get(device);
    const platform = node?.arch && releaseTarget(node.platform, node.arch);
    let frame = platform ? signed.get(platform) : undefined;
    if (!frame && platform && node) {
      frame = await buildSignedUpdateFrame(deps, version, node.platform, node.arch, roundId);
      signed.set(platform, frame);
    }
    if (frame?.ok) {
      targets.push({ device });
      frames.set(device, frame.frame);
    } else targets.push({ device, error: frame?.error ?? "release_unavailable" });
  }
  const pending = await deps.db.transaction((tx) => recordDispatch(tx, roundId, targets, now));
  for (const [device, frame] of frames) if (pending.has(device)) deps.dispatchToNode?.(device, frame);
  await closeRoundIfFinished(deps, roundId, now);
}

async function buildSignedUpdateFrame(
  deps: UpdateHandlerDeps,
  version: string,
  platform: string,
  arch: string | null,
  roundId: string | undefined,
): Promise<{ readonly ok: true; readonly frame: Extract<HubToNode, { type: "update" }> } | { readonly ok: false; readonly error: "release_unavailable" | "signature_invalid" }> {
  const target = arch === null ? undefined : releaseTarget(platform, arch);
  if (target === undefined || deps.releases === undefined || deps.releasePublicKeyPem === undefined) {
    return { ok: false, error: "release_unavailable" };
  }
  const verified = await verifyStoredRelease(deps.releases, version, target, deps.releasePublicKeyPem);
  if (!verified.ok) return verified;
  return {
    ok: true,
    frame: { type: "update", ...(roundId === undefined ? {} : { round: roundId }), version, sha256: verified.sha256 },
  };
}

async function closeRoundIfFinished(deps: UpdateHandlerDeps, roundId: string, now: Date): Promise<UpdateTargetRow[]> {
  const targets = await getUpdateTargets(deps.db, roundId);
  const nextState = decideRoundCompletion(targets);
  if (nextState !== "running") {
    await deps.db.transaction(async (tx) => {
      await finishUpdateRound(tx, roundId, nextState, now);
      await deleteJobByKey(tx, JOB_KINDS.update_round, roundId);
    });
  }
  return targets;
}

/** A revoked target cannot reconnect to finish its part of the round. Lock the round before its targets. */
export async function removeUpdateTarget(tx: SqlRunner, device: string, now: Date): Promise<boolean> {
  const round = await getRunningUpdate(tx, true);
  if (!round || !(await updateTargetState(tx, { update_id: round.id, device_id: device, role: "node", state: "failed", error_name: "node_removed" }, now))) return false;
  const state = decideRoundCompletion(await getUpdateTargets(tx, round.id));
  if (state !== "running") {
    await finishUpdateRound(tx, round.id, state, now);
    await deleteJobByKey(tx, JOB_KINDS.update_round, round.id);
  }
  return true;
}

/**
 * Called on hub boot after a self-upgrade or rollback:
 * - Old hub restarted after rollback: marks hub & round `failed` and pushes ZERO nodes.
 * - New hub booted at target version: marks hub `done` and dispatches `update` to all pending node targets.
 */
export async function onHubStartedUpdates(deps: UpdateHandlerDeps): Promise<{ readonly round: UpdateRound; readonly effects: Effects } | undefined> {
  const running = await getRunningUpdate(deps.db);
  if (running === undefined) return undefined;
  const targets = await getUpdateTargets(deps.db, running.id);
  const action = reconcileHubStart(running, targets, deps.hub.version);
  if (action.kind === "noop") return undefined;

  const now = deps.clock.now();
  if (action.kind === "hub_failed") {
    await failHubAndRound(deps, running.id, action.hubDeviceId, action.error, now);
    const updated = (await getLatestUpdate(deps.db)) ?? { ...running, state: "failed" as const, finished_at: now.toISOString() };
    const afterTargets = await getUpdateTargets(deps.db, running.id);
    return { round: summarizeRound(updated, afterTargets), effects: { domain: true, devices: [action.hubDeviceId] } };
  }

  // Hub succeeded! Mark hub target done (lock order: updates → update_targets → jobs), then push currently online pending nodes;
  // targets still reconnecting after hub restart stay `pending` and receive their round-tagged `update` frame in `onNodeConnectedUpdates`.
  await deps.db.transaction(async (tx) => {
    if (action.finishRound !== undefined) {
      await finishUpdateRound(tx, running.id, action.finishRound, now);
    }
    await updateTargetState(tx, { update_id: running.id, device_id: action.hubDeviceId, role: "hub", state: "done" }, now);
    if (action.finishRound !== undefined) {
      await deleteJobByKey(tx, JOB_KINDS.update_round, running.id);
    }
  });
  const readyOnline = action.nodesToPush.filter((deviceId) => deps.live.node(deviceId)?.online === true);
  if (readyOnline.length > 0) {
    const allNodes = await listActiveNodesWithDevice(deps.db);
    await dispatchNodesForRound(deps, running.id, running.version, readyOnline, allNodes);
  }
  const latest = (await getRunningUpdate(deps.db)) ?? (await getLatestUpdate(deps.db)) ?? running;
  const afterTargets = await getUpdateTargets(deps.db, running.id);
  const devices = [...new Set([action.hubDeviceId, ...readyOnline])].sort();
  return { round: summarizeRound(latest, afterTargets), effects: { domain: true, devices } };
}

/**
 * Consumes a node's `update_status` message on `/node`.
 * - A successful standalone update can settle a node failure in the last finished round.
 * - With `round`: updates the matching node target row, closes the round if all targets are terminal, and emits `domain` + `devices` effects.
 */
export async function onNodeUpdateStatus(deps: UpdateHandlerDeps, deviceId: string, message: Extract<NodeToHub, { type: "update_status" }>): Promise<NodeUpdateReportResult> {
  if (message.round === undefined) {
    const repaired = message.state === "done" && (await deps.db.transaction((tx) => reconcileFailedNode(tx, deviceId, message.version, deps.clock.now())));
    return { standalone: true, effects: { ...(repaired && { domain: true }), devices: [deviceId] } };
  }
  const running = await getRunningUpdate(deps.db);
  if (running === undefined || running.id !== message.round || running.version !== message.version || running.version !== deps.hub.version) {
    return { standalone: false, effects: {} };
  }
  const now = deps.clock.now();
  const updated = await deps.db.transaction((tx) => updateTargetState(tx, { update_id: running.id, device_id: deviceId, role: "node", state: message.state, error_name: message.error ?? null }, now));
  if (!updated) {
    return { standalone: false, effects: {} };
  }
  const targets = await closeRoundIfFinished(deps, running.id, now);
  const row = (await getRunningUpdate(deps.db)) ?? (await getLatestUpdate(deps.db)) ?? running;
  return { standalone: false, round: summarizeRound(row, targets), effects: { domain: true, devices: [deviceId] } };
}

/**
 * Called when a node connects on `/node` (`hello`):
 * - If this node has a `pending` target in a `running` round whose hub step has finished (e.g. reconnecting right
 *   after a hub self-upgrade restart), marks the target `updating` and returns `{ type: "update", round, ... }`;
 * - Otherwise, if its version is older than the hub, returns a standalone `{ type: "update", version, sha256 }`
 *   WITHOUT `round` so it upgrades itself immediately
 *   without joining any round or restarting running programs.
 */
export async function onNodeConnectedUpdates(
  deps: UpdateHandlerDeps,
  node: { readonly device_id: string; readonly version: string; readonly platform: string; readonly arch: string | null },
  publish?: (effects: Effects) => Promise<void>,
): Promise<NodeUpdateFrame | undefined> {
  const running = await getRunningUpdate(deps.db);
  if (running !== undefined) {
    const targets = await getUpdateTargets(deps.db, running.id);
    const hubTarget = targets.find((t) => t.role === "hub");
    const hubReady = hubTarget === undefined || hubTarget.state === "done";
    if (!hubReady) return undefined;
    const target = targets.find((t) => t.role === "node" && t.device_id === node.device_id);
    if (target?.state === "failed" || target?.state === "done") return undefined;
    if (target) {
      if (node.version === running.version) {
        const completed = await onNodeUpdateStatus(deps, node.device_id, { type: "update_status", round: running.id, version: node.version, state: "done" });
        await publish?.(completed.effects);
        return undefined;
      }
      const now = deps.clock.now();
      const signed = await buildSignedUpdateFrame(deps, running.version, node.platform, node.arch, running.id);
      if (!signed.ok) {
        await deps.db.transaction((tx) => updateTargetState(tx, { update_id: running.id, device_id: node.device_id, role: "node", state: "failed", error_name: signed.error }, now));
        await closeRoundIfFinished(deps, running.id, now);
        await publish?.({ domain: true, devices: [node.device_id] });
        return undefined;
      }
      await deps.db.transaction((tx) => updateTargetState(tx, { update_id: running.id, device_id: node.device_id, role: "node", state: "updating" }, now));
      await publish?.({ domain: true, devices: [node.device_id] });
      return signed.frame;
    }
  } else if (await deps.db.transaction((tx) => reconcileFailedNode(tx, node.device_id, node.version, deps.clock.now()))) {
    await publish?.({ domain: true, devices: [node.device_id] });
  }
  if (!shouldAutoUpgradeNode(node.version, deps.hub.version)) return undefined;
  const signed = await buildSignedUpdateFrame(deps, deps.hub.version, node.platform, node.arch, undefined);
  if (signed.ok) return signed.frame;
  return undefined;
}

export type { AvailableUpdate };
