// Pick a service now, switch before forwarding a later prompt. No process/network waits inside a DB transaction.
import { isJsonObject, type Session, SessionResultSchema, SubscribeResultSchema } from "@agent-bridge/protocol";

import { type OpParams, type OpResult, PendingSwitchSchema, ReportedSwitchReason, type ServiceSwitchReason, type ServiceSwitchReceipt } from "../../ops/index.js";
import { pageById, readPageToken } from "../../ops/page-token.js";
import { PAGE_DEFAULT_LIMIT } from "../../shared/constants.js";
import { type SessionLocation, sessionLocation } from "../db/repos/session-location.js";
import { finishSwitch, markPendingSwitch, switchHistory } from "../db/repos/session-services.js";
import { type Outcome, ok, refuse } from "../outcome.js";
import { archiveEnded } from "../sessions/archive.js";
import { commitOf, type SessionDeps } from "../sessions/deps.js";
import { agentConfig, launchSelectionExt, releaseShellPatch, type ServiceSelection, selectionPatch, sessionSummary, validateSelection } from "../sessions/model.js";
import type { SwitchCoordinator } from "../sessions/switch-coordinator.js";
import { type Effects, type Handled, jsonObject, type NodeAnswer } from "./context.js";
import { nodeOutcome } from "./worktrees.js";

export interface SwitchServiceDeps extends SessionDeps {
  readonly switchCoordinator: SwitchCoordinator;
}

export function sessionSwitchService(deps: SwitchServiceDeps, params: OpParams<"session/switch_service">): Promise<Outcome<Handled<OpResult<"session/switch_service">>>> {
  return deps.switchCoordinator.withLock(params.session, async () => {
    const loc = await sessionLocation(deps.db, params.session);
    if (loc === undefined || loc.purpose !== null) return refuse("not_found");
    if (loc.archived_at !== null) return refuse("archived");
    const summary = await sessionSummary(deps.db, loc.id);
    if (summary?.state.presence !== "live") return refuse("not_resumable");
    const { session: _, ...pending } = params;
    const valid = await validateSelection(deps.db, summary.agent.id, pending);
    if (!valid.ok) return valid;
    if (!(await commitOf(deps)((tx) => markPendingSwitch(tx, loc.id, valid.value, deps.clock.now())))) return refuse("archived");
    return ok({ result: { pending }, effects: { sessions: [loc.id] } });
  });
}

export async function sessionSwitchHistory(deps: SessionDeps, params: OpParams<"session/switch_history">): Promise<Outcome<Handled<OpResult<"session/switch_history">>>> {
  const limit = params.limit ?? PAGE_DEFAULT_LIMIT;
  const after = params.after === undefined ? [] : readPageToken(params.after, 1);
  if (after === null) return refuse("invalid_params");
  const rows = await switchHistory(deps.db, params.session, after[0], limit + 1);
  return ok({ result: pageById(rows, limit) });
}

type SwitchContext = { readonly location: SessionLocation; readonly agent: string; readonly input: string };
interface Continued {
  readonly session: Session;
  readonly launch: string;
}

async function resume(deps: SwitchServiceDeps, context: SwitchContext, selection: ServiceSelection): Promise<Outcome<Continued>> {
  const { id, device, subdir } = context.location;
  const launch = deps.newId();
  deps.launches.add({ id: launch, device, session: id, subdir, ...selection, agent: context.agent, refs: [] });
  try {
    const result = nodeOutcome(
      SessionResultSchema,
      await deps.abp.call("session/resume", jsonObject({ session: id, idempotency_key: launch, ext: launchSelectionExt(selection, launch), config: agentConfig(selection) })),
    );
    return result.ok ? ok({ launch, session: result.value.session }) : result;
  } finally {
    deps.launches.remove(launch);
  }
}

async function currentRun(deps: SwitchServiceDeps, session: string): Promise<Outcome<Session>> {
  const params = jsonObject({ session });
  const out = nodeOutcome(SubscribeResultSchema, await deps.abp.call("session/subscribe", { ...params, tail_turns: 0 }));
  if (!out.ok) return out;
  await deps.abp.call("session/unsubscribe", params);
  if (out.value.mode !== "snapshot") return refuse("internal");
  return ok(out.value.snapshot.session);
}

function closeFailure(closed: NodeAnswer): ServiceSwitchReason | undefined {
  if (closed.kind === "ok" || (closed.kind === "error" && closed.name === "not_live")) return undefined;
  return closed.kind === "error" ? ReportedSwitchReason.parse(closed.name) : "host_unreachable";
}

interface SwitchResult {
  readonly outcome: Outcome<ServiceSwitchReceipt>;
  readonly effects?: Effects;
}

function switchOutcome(record: ServiceSwitchReceipt): Outcome<ServiceSwitchReceipt> {
  return record.outcome === "switched" ? ok(record) : refuse("service_switch_failed", { service: record.target.service ?? "subscription", reason: record.reason ?? "internal" });
}

async function recordSwitch(
  deps: SwitchServiceDeps,
  session: string,
  input: string,
  target: ServiceSelection,
  failure?: { reason: ServiceSwitchReason; restored: ServiceSelection | undefined },
): Promise<ServiceSwitchReceipt> {
  const record: ServiceSwitchReceipt = {
    id: deps.newId(),
    at: deps.clock.now().toISOString(),
    input_id: input,
    target: PendingSwitchSchema.parse(target),
    ...(failure ? { outcome: "failed", reason: failure.reason } : { outcome: "switched" }),
    ...(failure?.restored && { restored: PendingSwitchSchema.parse(failure.restored) }),
  };
  await commitOf(deps)((tx) => finishSwitch(tx, session, target, record));
  return record;
}

/** Called under the prompt's lock. The normal gateway still stamps and forwards the prompt on success. */
export async function executePendingServiceSwitch(deps: SwitchServiceDeps, session: string, input: string, pending: ServiceSelection | ServiceSwitchReceipt): Promise<SwitchResult> {
  if ("outcome" in pending) return { outcome: switchOutcome(pending) };
  const loc = await sessionLocation(deps.db, session);
  if (loc === undefined || loc.purpose !== null) return { outcome: refuse("not_found") };
  if (loc.archived_at !== null) return { outcome: refuse("archived") };

  const failed = async (target: ServiceSelection, reason: ServiceSwitchReason, restored?: ServiceSelection, archive = false): Promise<SwitchResult> => {
    const record = await recordSwitch(deps, session, input, target, { reason, restored });
    const archived = archive ? await archiveEnded(deps, session) : undefined;
    return { outcome: switchOutcome(record), effects: archived?.effects ?? { sessions: [session] } };
  };
  const old = await currentRun(deps, session);
  if (!old.ok) return failed(pending, ReportedSwitchReason.parse(old.error));
  const ext = old.value.ext?._cove;
  const previous = {
    service: loc.service_id,
    model: loc.service_id === null ? old.value.config?.find((c) => c.id === "model")?.value : undefined,
    model_id: loc.model_id ?? undefined,
    effort: loc.service_id === null ? old.value.config?.find((c) => c.id === "effort")?.value : (loc.model_effort ?? undefined),
  };
  // Keep the historical label for display. A provider rollback must still resolve the stable model id.
  const priorLabel = loc.service_id !== null && isJsonObject(ext) && typeof ext.model === "string" ? { ...previous, model: ext.model } : previous;
  const valid = await validateSelection(deps.db, old.value.agent.id, pending);
  if (!valid.ok) return failed(pending, ReportedSwitchReason.parse(valid.error), old.value.state.presence === "live" ? priorLabel : undefined);
  if (old.value.state.presence !== "live" || old.value.native?.id === undefined) return failed(valid.value, "not_resumable");
  const exit = deps.switchCoordinator.begin(session, loc.device);
  let changed: Awaited<ReturnType<typeof switchRun>>;
  try {
    changed = await switchRun(deps, { location: loc, agent: old.value.agent.id, input }, valid.value, previous, exit);
  } finally {
    deps.switchCoordinator.end(session);
  }
  if (changed.ok) return { outcome: ok(changed.record), effects: { sessions: [session] } };
  return failed(valid.value, changed.reason, changed.restored ? priorLabel : undefined, changed.archive);
}

async function switchRun(
  deps: SwitchServiceDeps,
  context: SwitchContext,
  pending: ServiceSelection,
  previous: ServiceSelection,
  exit: Promise<boolean>,
): Promise<{ readonly ok: true; readonly record: ServiceSwitchReceipt } | { readonly ok: false; readonly reason: ServiceSwitchReason; readonly archive?: boolean; readonly restored?: boolean }> {
  const { id } = context.location;
  const closed = await deps.abp.call("session/close", { session: id, mode: "terminate" });
  const failure = closeFailure(closed);
  if (failure !== undefined) return { ok: false, reason: failure };
  // Either the program's exit arrives or the node goes away / the injected deadline expires.
  if (!(await exit)) return { ok: false, reason: "exit_unconfirmed" };

  const live = deps.switchCoordinator.untilLive(id, context.location.device);
  const started = await resume(deps, context, pending);
  if (!started.ok) {
    const reason = ReportedSwitchReason.parse(started.error);
    const rolledBack = await resume(deps, context, previous);
    if (rolledBack.ok) {
      const ext = releaseShellPatch(rolledBack.value.session);
      if (ext) await deps.abp.call("session/set_meta", jsonObject({ session: id, idempotency_key: rolledBack.value.launch, ext }));
      return { ok: false, reason, restored: await live };
    }
    // A definite rollback failure left the old process stopped. Archive it so the user can choose a service
    // again. A lost answer is not a definite exit: that rollback may still be running on the node.
    return { ok: false, reason, archive: isDefiniteLaunchFailure(rolledBack.error) };
  }
  const { session, launch } = started.value;
  await deps.abp.call("session/set_meta", jsonObject({ session: session.id, idempotency_key: launch, ext: selectionPatch(session, pending) }));
  const record = await recordSwitch(deps, id, context.input, pending);
  // An acknowledgement of the launch is authoritative if the store link is slow or unavailable. While it
  // catches up, don't let a delayed exit summary archive the replacement process.
  await live;
  return { ok: true, record };
}

function isDefiniteLaunchFailure(error: string): boolean {
  return error === "launch_failed" || error === "not_resumable" || error === "agent_unavailable";
}
