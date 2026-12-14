// `_cove/session/create` (docs/architecture/api.md §3.2, boundary.md “Creating a session”): where the session runs (an existing
// worktree, a new one the node makes first, or a plain directory), a launch noted in flight, then ABP's
// `session/create` through the aggregator with `ext._cove` stamped and the request id as its idempotency key. The
// answer in, one short transaction writes the `sessions` row and the first input's `file_uses`.
//
// A new worktree is made with its own step id (`<request_id>/worktree`), which the node remembers: retrying the same
// request after `worktree_created_session_failed` gets the same worktree back instead of a second one, and that step
// never settles the request itself when the hub asks the node about lost answers. One the caller did not name gets
// two words picked by the request id, so a retry names it the same. When the session then fails to start, the node
// takes the worktree away again if nothing has touched it (`worktree/discard`): the request leaves nothing behind and
// answers the start's own error. A touched one stays, with `worktree_created_session_failed`.
import { automaticTitle } from "@agent-bridge/bridge";
import { inputText, type JsonObject, SessionResultSchema } from "@agent-bridge/protocol";
import type * as z from "zod";
import { OPS, type OpResult, worktreeNameFor } from "../../ops/index.js";
import { type Checkout, checkoutOf } from "../../ops/types/checkout.js";
import { fullAccess } from "../../shared/agent-modes.js";
import { WorktreeDiscardResultSchema } from "../../shared/schemas/node.js";
import type { Worktree } from "../../shared/schemas/workspace.js";
import { recordUses } from "../db/repos/files.js";
import { getNode } from "../db/repos/nodes.js";
import { markDispatched, markUnknown } from "../db/repos/requests.js";
import { reserveSessionName } from "../db/repos/session-names.js";
import { insertSession } from "../db/repos/session-writes.js";
import { findWorktree, workspacePath } from "../db/repos/workspaces.js";
import { checkAttachments } from "../files/access.js";
import { type CallRequest, type Handled, jsonObject } from "../handlers/context.js";
import { nodeOutcome } from "../handlers/worktrees.js";
import { type Outcome, ok, refuse } from "../outcome.js";
import { stampExt } from "../stamp.js";
import { commitOf, type SessionCaller, type SessionDeps } from "./deps.js";
import { authoredInput } from "./letter.js";
import { agentConfig, modelInput, type ServiceSelection, serviceFields, validateSelection } from "./model.js";

type Params = z.output<(typeof OPS)["session/create"]["params"]>;
type Result = OpResult<"session/create">;

/** Where the session runs: the ABP workspace id the node resolves to a directory, and the worktree, if any. */
interface Placed {
  readonly checkout: Checkout;
  readonly workspace: string;
  readonly worktree?: string | undefined;
  /** Made for this session by the step `made_by`: a failure after it says so, and the answer carries it. */
  readonly created?: { readonly worktree: Worktree; readonly made_by: string } | undefined;
}

/** The suffix of a step's own id under a request id. */
const WORKTREE_STEP = "/worktree";

export async function sessionCreate(deps: SessionDeps, caller: SessionCaller, params: Params, request?: CallRequest): Promise<Outcome<Handled<Result>>> {
  const { request_id, agent } = params;
  deps.launchProgress?.({ request_id, stage: "creating_session" });
  if (!(await reserveSessionName(deps.db, params.name, request))) return refuse("name_taken");
  const valid = await validateSelection(deps.db, params.agent, { service: params.service ?? null, model: params.config?.model, effort: params.config?.effort });
  if (!valid.ok) return valid;
  const selection = valid.value;
  const node = await getNode(deps.db, params.device);
  if (node === undefined || node.removed_at !== null) return refuse("not_found");
  const refs = await checkAttachments(deps.db, { parts: params.first_input?.parts ?? [] }, deps.clock.now());
  if (!refs.ok) return refs;
  const placed = await place(deps, params, request);
  if (!placed.ok) return placed;
  const where = placed.value;
  const launch = deps.newId();
  deps.launches.add({ id: launch, device: params.device, workspace: where.checkout.workspace, subdir: params.subdir ?? null, ...selection, agent: params.agent, refs: refs.value });
  if (request !== undefined) await markDispatched(deps.db, request.scope, request.request_id, params.device, deps.clock.now());
  // Use the task text before authoredInput wraps it for delivery to the peer.
  const title = caller.actor.kind === "agent" && params.first_input ? automaticTitle(inputText(params.first_input.parts)) : undefined;
  if (params.first_input) params = { ...params, first_input: await authoredInput(deps.db, caller.actor, modelInput(params.first_input, selection.image_input)) };
  const create = abpCreate(params, { host: node.host_id, where, caller, launch, selection, title });
  const stop = deps.launches.onBind(launch, () => deps.launchProgress?.({ request_id, stage: "starting_agent", agent }));
  const answer = await deps.abp.call("session/create", create).finally(stop);
  if (answer.kind === "lost" && request !== undefined) await markUnknown(deps.db, request.scope, request.request_id, deps.clock.now());
  const started = nodeOutcome(SessionResultSchema, answer, request);
  if (!started.ok) {
    // The node may still launch after a lost answer: the note stays until it expires.
    if (answer.kind !== "lost") deps.launches.remove(launch);
    return failedStart(deps, params.device, where.created, started);
  }
  const { session, first_input: receipt } = started.value;
  const now = deps.clock.now();
  await commitOf(deps)(async (tx) => {
    await insertSession(
      tx,
      {
        id: session.id,
        device: params.device,
        created_by: caller.actor,
        name: params.name,
        request_id: params.request_id,
        workspace_id: where.checkout.workspace,
        worktree_id: where.worktree,
        subdir: params.subdir,
        ...selection,
      },
      now,
    );
    await recordUses(tx, { session: session.id, refs: refs.value, newId: deps.newId }, now);
  });
  deps.launches.remove(launch);
  const result: Result = { session, ...(receipt === undefined ? {} : { first_input: receipt }), ...(where.created === undefined ? {} : { worktree: where.created.worktree }) };
  return ok({ result, effects: { sessions: [session.id] } });
}

/** ABP `session/create` as the hub sends it: the node's host, the resolved workspace, `ext._cove` stamped. */
function abpCreate(
  params: Params,
  on: { readonly host: string; readonly where: Placed; readonly caller: SessionCaller; readonly launch: string; readonly selection: ServiceSelection; readonly title: string | undefined },
): JsonObject {
  const { service } = on.selection;
  const mode = params.config?.mode ?? fullAccess(params.agent);
  const config = agentConfig(on.selection, mode === undefined ? params.config : { ...params.config, mode });
  const stamp = {
    created_by: on.caller.actor,
    ...(params.name === undefined ? {} : { name: params.name }),
    checkout: on.where.checkout,
    ...(on.where.worktree === undefined ? {} : { worktree: on.where.worktree }),
    ...serviceFields(on.selection),
  };
  return jsonObject({
    agent: params.agent,
    host: on.host,
    workspace: on.where.workspace,
    ...(on.title === undefined ? {} : { title: on.title }),
    ...(params.form === undefined ? {} : { form: params.form }),
    ...(config === undefined ? {} : { config }),
    ...(service === null ? {} : { external_auth: true }),
    ...(params.first_input === undefined ? {} : { first_input: params.first_input }),
    idempotency_key: params.request_id,
    ext: stampExt(undefined, ["session", "launch"], { session: stamp, launch: on.launch }) ?? {},
  });
}

async function place(deps: SessionDeps, params: Params, request?: CallRequest): Promise<Outcome<Placed>> {
  const p = params.place;
  if ("worktree" in p) {
    const found = await findWorktree(deps.db, params.device, p.worktree);
    return found === undefined ? refuse("not_found") : ok(placedCheckout(found.workspace.id, found.workspace.path, found.worktree));
  }
  const workspace = "workspace" in p ? p.workspace : p.new_worktree.workspace;
  const root = await workspacePath(deps.db, params.device, workspace);
  if (root === undefined) return refuse("not_found");
  if ("workspace" in p) {
    return ok({ workspace, checkout: checkoutOf(workspace, root) });
  }
  const wanted = p.new_worktree;
  const step = { scope: request?.scope ?? "", request_id: `${params.request_id}${WORKTREE_STEP}` };
  const make = { ...wanted, request_id: step.request_id, name: wanted.name ?? worktreeNameFor(params.request_id) };
  deps.launchProgress?.({ request_id: params.request_id, stage: "creating_worktree", worktree_name: make.name });
  const made = nodeOutcome(OPS["worktree/create"].result, await deps.nodes.call(params.device, "worktree/create", jsonObject(make), step));
  if (!made.ok) return made;
  return ok({ ...placedCheckout(workspace, root, made.value.worktree), created: { worktree: made.value.worktree, made_by: step.request_id } });
}

function placedCheckout(workspace: string, root: string, tree: Worktree): Placed {
  return { workspace: tree.id, worktree: tree.id, checkout: checkoutOf(workspace, root, tree) };
}

type Refusal = Extract<Outcome<unknown>, { ok: false }>;

/**
 * A start that failed in a worktree made for it: the node takes the worktree away when nothing has touched it, and the
 * request answers the start's own error; a touched one stays and the answer carries it. Not after a lost answer, as
 * the node may still start; when the node cannot say, the worktree stays.
 */
async function failedStart(deps: SessionDeps, device: string, made: Placed["created"], started: Refusal): Promise<Refusal> {
  if (made === undefined || started.error === "result_unknown") return started;
  const answer = nodeOutcome(WorktreeDiscardResultSchema, await deps.nodes.call(device, "worktree/discard", { made_by: made.made_by }));
  return answer.ok && answer.value.discarded ? started : refuse("worktree_created_session_failed", { worktree: jsonObject(made.worktree) });
}
