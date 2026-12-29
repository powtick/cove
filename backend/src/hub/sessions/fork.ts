// ABP `session/fork` through the gateway (docs/architecture/api.md §3.1): the new session is the caller's and runs
// where the parent ran (its node, worktree and working directory). Before the confirming call goes on, `prepareFork`
// checks the first input's attachments, notes the launch in flight and gives the stamp; when the answer is a new
// session, `recordFork` writes its `sessions` row and `file_uses`. A preview launches nothing and records nothing.
import { type FirstInput, type JsonValue, SessionResultSchema } from "@agent-bridge/protocol";

import { recordUses } from "../db/repos/files.js";
import { sessionLocation } from "../db/repos/session-location.js";
import { insertSession, topicOfSession } from "../db/repos/session-writes.js";
import { checkAttachments } from "../files/access.js";
import type { Handled } from "../handlers/context.js";
import { type Outcome, ok, refuse } from "../outcome.js";
import type { SessionStamp } from "../stamp.js";
import { recordedCheckout } from "./checkout.js";
import { commitOf, type SessionCaller, type SessionDeps } from "./deps.js";
import { type ServiceSelection, serviceFields, sessionSummary, validateLaunch } from "./model.js";

/** What the gateway stamps on a confirming fork and hands back to `recordFork` with the answer. */
export interface ForkPlan {
  readonly parent: string;
  readonly device: string;
  readonly workspace: string | undefined;
  readonly worktree: string | null;
  readonly subdir: string | null;
  readonly selection: ServiceSelection;
  readonly refs: readonly string[];
  /** `ext._cove.launch`. */
  readonly launch: string;
  /** `ext._cove` of the new session. */
  readonly stamp: SessionStamp;
}

/** `undefined` for a preview: it goes on unstamped by a launch. */
export async function prepareFork(
  deps: SessionDeps,
  caller: SessionCaller,
  req: { readonly parent: string; readonly preview?: boolean | undefined; readonly first_input?: FirstInput | undefined; readonly launch?: string },
): Promise<Outcome<ForkPlan | undefined>> {
  if (req.preview === true) return ok(undefined);
  const parent = await sessionLocation(deps.db, req.parent);
  if (parent === undefined) return refuse("not_found");
  const refs = await checkAttachments(deps.db, { session: req.parent, parts: req.first_input?.parts ?? [] }, deps.clock.now());
  if (!refs.ok) return refs;
  const launch = req.launch ?? deps.newId();
  const service = parent.service_id;
  const summary = await sessionSummary(deps.db, parent.id);
  const valid = await validateLaunch(deps.db, parent.device, summary?.agent.id, { service, model_id: parent.model_id ?? undefined, effort: parent.model_effort ?? undefined });
  if (!valid.ok) return valid;
  const selection = valid.value;
  const checkout = recordedCheckout(summary);
  const workspace = parent.workspace_id ?? checkout?.workspace;
  deps.launches.add({
    id: launch,
    device: parent.device,
    subdir: parent.subdir,
    workspace,
    worktree: parent.worktree_id ?? undefined,
    ...selection,
    agent: summary?.agent.id,
    refs: refs.value,
  });
  const stamp: SessionStamp = {
    created_by: caller.actor,
    checkout,
    ...(parent.worktree_id === null ? {} : { worktree: parent.worktree_id }),
    ...serviceFields(selection),
  };
  return ok({ parent: req.parent, device: parent.device, workspace, worktree: parent.worktree_id, subdir: parent.subdir, selection, refs: refs.value, launch, stamp });
}

/**
 * The fork's answer came back. A new session gets its row; an error, or an answer that is not a session, only drops
 * the launch note. The gateway passes the answer to the client as it came.
 */
export async function recordFork(deps: SessionDeps, caller: SessionCaller, plan: ForkPlan, answer: { readonly result?: JsonValue }): Promise<Handled<undefined>> {
  const started = answer.result === undefined ? undefined : SessionResultSchema.safeParse(answer.result);
  if (started === undefined || !started.success) {
    deps.launches.remove(plan.launch);
    return { result: undefined };
  }
  const session = started.data.session.id;
  const now = deps.clock.now();
  await commitOf(deps)(async (tx) => {
    await insertSession(
      tx,
      {
        id: session,
        device: plan.device,
        created_by: caller.actor,
        workspace_id: plan.workspace,
        worktree_id: plan.worktree ?? undefined,
        subdir: plan.subdir ?? undefined,
        topic_id: await topicOfSession(tx, plan.parent),
        ...plan.selection,
      },
      now,
    );
    await recordUses(tx, { session, refs: plan.refs, newId: deps.newId }, now);
  });
  deps.launches.remove(plan.launch);
  return { result: undefined, effects: { sessions: [session] } };
}
