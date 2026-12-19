// Locate an archived conversation using the project and checkout recorded when it launched.
import type { SessionSummary } from "@agent-bridge/protocol";
import { type Checkout, CheckoutSchema, checkoutOf, RestoreCheckoutResult, workspaceForCheckout } from "../../ops/types/checkout.js";
import { samePathFor } from "../../shared/path-forms.js";
import { getDevice } from "../db/repos/devices.js";
import type { SessionLocation } from "../db/repos/session-location.js";
import { findWorktree, workspacesOf } from "../db/repos/workspaces.js";
import { type CallRequest, jsonObject } from "../handlers/context.js";
import { nodeOutcome } from "../handlers/worktrees.js";
import { type Outcome, ok, refuse } from "../outcome.js";
import { COVE_EXT } from "../stamp.js";
import type { SessionDeps } from "./deps.js";
import { sessionSummary } from "./model.js";

export function recordedCheckout(summary: SessionSummary | undefined): Checkout | undefined {
  const stamp = summary?.ext?.[COVE_EXT];
  return CheckoutSchema.safeParse(stamp && typeof stamp === "object" && "checkout" in stamp ? stamp.checkout : undefined).data;
}

export interface ResumePlace {
  readonly needs: "ready" | "checkout" | "location";
  readonly worktree: string | null;
  readonly checkout?: Checkout | undefined;
  readonly branch?: string | undefined;
}

export async function resumePlace(
  deps: SessionDeps,
  loc: SessionLocation,
  options: { preview: boolean; offline?: boolean; location?: string | undefined; request?: CallRequest | undefined },
): Promise<Outcome<ResumePlace>> {
  const summary = await sessionSummary(deps.db, loc.id);
  const checkout = recordedCheckout(summary);
  if (checkout && options.offline) {
    if (!loc.worktree_id) return ok({ needs: "ready", worktree: null });
    const platform = (await getDevice(deps.db, loc.device))?.platform ?? "linux";
    const ws = workspaceForCheckout(await workspacesOf(deps.db, loc.device), checkout, platform);
    const original = ws?.worktrees.find((tree) => samePathFor(platform, tree.path, checkout.path));
    if (original) return ok({ needs: "ready", worktree: original.id });
    const available = checkout.branch && ws?.local_branches?.includes(checkout.branch) && !ws.worktrees.some((tree) => tree.branch === checkout.branch);
    return ok({ needs: available ? "checkout" : "location", worktree: null, branch: checkout.branch });
  }
  if (!checkout) {
    if (!loc.worktree_id) return ok({ needs: "ready", worktree: null });
    const found = await findWorktree(deps.db, loc.device, loc.worktree_id);
    if (found) return ok({ needs: "ready", worktree: loc.worktree_id, checkout: checkoutOf(found.workspace.id, found.workspace.path, found.worktree) });
    return ok({ needs: "location", worktree: null, branch: summary?.workspace?.branch });
  }
  const step = options.request && { ...options.request, request_id: `${options.request.request_id}/checkout` };
  const answer = await deps.nodes.call(loc.device, "worktree/restore", jsonObject({ checkout, worktree: loc.worktree_id ?? undefined, preview: options.preview, location: options.location }), step);
  const out = nodeOutcome(RestoreCheckoutResult, answer, options.request);
  if (!out.ok) return out;
  if (out.value.needs !== "ready") return ok({ needs: out.value.needs, worktree: null, branch: checkout.branch });
  return ok({ needs: "ready", worktree: out.value.worktree ?? null, checkout: out.value.checkout });
}

/** Only a resolved directory can be handed to a launcher. */
export async function resolveResumePlace(deps: SessionDeps, loc: SessionLocation, location: unknown, request?: CallRequest): Promise<Outcome<ResumePlace>> {
  if (location !== undefined && location !== "main" && location !== "new_branch") return refuse("invalid_params");
  const outcome = await resumePlace(deps, loc, { preview: false, location, request });
  if (!outcome.ok || outcome.value.needs === "ready") return outcome;
  return location === undefined ? refuse("location_required", { branch: outcome.value.branch ?? "" }) : refuse("not_resumable");
}
