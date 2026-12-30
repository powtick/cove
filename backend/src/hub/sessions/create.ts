// `_cove/session/create` (docs/architecture/api.md §3.2, boundary.md “Creating a session”): where the session runs (an existing
// worktree, a new one the node makes first, or a plain directory), a launch noted in flight, then ABP's
// `session/create` through the aggregator with `ext._cove` stamped and the request id as its idempotency key. The
// first successful reply or live summary records the session and completes the request.
//
// A new worktree is made with its own step id (`<request_id>/worktree`), which the node remembers: retrying the same
// request after `worktree_created_session_failed` gets the same worktree back instead of a second one, and that step
// never settles the request itself when the hub asks the node about lost answers. One the caller did not name gets
// two words picked by the request id, so a retry names it the same. When the session then fails to start, the node
// takes the worktree away again if nothing has touched it (`worktree/discard`): the request leaves nothing behind and
// answers the start's own error. A touched one stays, with `worktree_created_session_failed`.
import { automaticTitle } from "@agent-bridge/bridge";
import { type CommandParams, inputText, type JsonObject, SessionResultSchema } from "@agent-bridge/protocol";
import type * as z from "zod";
import { OPS, type OpResult, worktreeNameFor } from "../../ops/index.js";
import { type Checkout, checkoutOf } from "../../ops/types/checkout.js";
import { fullAccess } from "../../shared/agent-modes.js";
import { WorktreeDiscardResultSchema } from "../../shared/schemas/node.js";
import type { Worktree } from "../../shared/schemas/workspace.js";
import { getNode } from "../db/repos/nodes.js";
import { markDispatched, markUnknown } from "../db/repos/requests.js";
import { reserveSessionName } from "../db/repos/session-names.js";
import { findWorktree, workspacePath } from "../db/repos/workspaces.js";
import { checkAttachments } from "../files/access.js";
import { type CallRequest, type Handled, jsonObject } from "../handlers/context.js";
import { nodeOutcome } from "../handlers/worktrees.js";
import { type Outcome, ok, refuse } from "../outcome.js";
import { stampExt } from "../stamp.js";
import type { TopicIntent } from "../topics/started.js";
import { planDelegation } from "./delegations.js";
import { commitOf, type SessionCaller, type SessionDeps } from "./deps.js";
import { authoredInput } from "./letter.js";
import { agentConfig, modelInput, type ServiceSelection, serviceFields, validateLaunch } from "./model.js";
import { type CreateStamp, recordStarted, reportField } from "./started.js";

type Params = z.output<(typeof OPS)["session/create"]["params"]>;
type Result = OpResult<"session/create">;
type InitialTitle = Pick<CommandParams<"session/create">, "title" | "title_source">;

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

/** `topic`: what a topic becomes once the session is there (topics/started.ts). */
export async function sessionCreate(deps: SessionDeps, caller: SessionCaller, params: Params, request?: CallRequest, topic?: TopicIntent): Promise<Outcome<Handled<Result>>> {
  const { request_id, agent } = params;
  deps.launchProgress?.({ request_id, stage: "creating_session" });
  const node = await getNode(deps.db, params.device);
  if (node === undefined || node.removed_at !== null) return refuse("not_found");
  const valid = await validateLaunch(deps.db, params.device, params.agent, { service: params.service ?? null, model: params.config?.model, effort: params.config?.effort });
  if (!valid.ok) return valid;
  const selection = valid.value;
  if (!(await reserveSessionName(deps.db, params.name, request))) return refuse("name_taken");
  const refs = await checkAttachments(deps.db, { parts: params.first_input?.parts ?? [] }, deps.clock.now());
  if (!refs.ok) return refs;
  const home = topic?.home;
  const placed: Outcome<Placed> =
    home && "workspace" in params.place && params.place.workspace === home.workspace
      ? ok({ workspace: home.workspace, checkout: checkoutOf(home.workspace, home.path) })
      : await place(deps, params, request);
  if (!placed.ok) return placed;
  const where = placed.value;
  const launch = deps.newId();
  deps.launches.add({ topic, id: launch, device: params.device, workspace: where.checkout.workspace, subdir: params.subdir ?? null, ...selection, agent: params.agent, refs: refs.value });
  if (request !== undefined) await markDispatched(deps.db, request.scope, request.request_id, params.device, deps.clock.now());
  const title = initialTitle(caller, params);
  if (params.first_input) params = { ...params, first_input: await authoredInput(deps.db, caller.actor, modelInput(params.first_input, selection.image_input)) };
  const delegation = await initialDelegation(deps, caller, params);
  const stamp = {
    delegation,
    launch,
    request_id,
    created_by: caller.actor,
    checkout: where.checkout,
    worktree: where.worktree,
    subdir: params.subdir,
    model_id: selection.model_id,
    effort: selection.effort,
    name: params.name,
    topic,
    ...serviceFields(selection),
  };
  const create = abpCreate(params, { host: node.host_id, where, stamp, selection, title });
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
  const result: Result = {
    session,
    ...reportField(stamp),
    ...(receipt === undefined ? {} : { first_input: receipt }),
    ...(where.created === undefined ? {} : { worktree: where.created.worktree }),
  };
  await commitOf(deps)((tx) => recordStarted(tx, deps, { stamp, device: params.device, refs: refs.value, result }));
  deps.launches.remove(launch);
  return ok({ result, effects: createEffects(session.id, delegation) });
}

function createEffects(session: string, delegation: CreateStamp["delegation"]) {
  return { sessions: [session], ...(delegation?.input && { jobs: true as const }) };
}

function initialDelegation(deps: SessionDeps, caller: SessionCaller, params: Params) {
  return caller.actor.kind === "agent" ? planDelegation(deps.db, caller.actor.session, params.first_input?.input_id, params.report ?? true, params.report_wait) : undefined;
}

/** Derive a peer's fallback title before authoredInput wraps the task for delivery. */
function initialTitle(caller: SessionCaller, params: Params): InitialTitle {
  if (params.title !== undefined) return { title: params.title, title_source: "user" };
  if (caller.actor.kind === "agent" && params.first_input) return { title: automaticTitle(inputText(params.first_input.parts)) };
  return {};
}

/** ABP `session/create` as the hub sends it: the node's host, the resolved workspace, `ext._cove` stamped. */
function abpCreate(params: Params, on: { readonly host: string; readonly where: Placed; readonly stamp: CreateStamp; readonly selection: ServiceSelection; readonly title: InitialTitle }): JsonObject {
  const { service } = on.selection;
  const mode = params.config?.mode ?? fullAccess(params.agent);
  const config = agentConfig(on.selection, mode === undefined ? params.config : { ...params.config, mode });
  return jsonObject({
    agent: params.agent,
    host: on.host,
    workspace: on.where.workspace,
    ...on.title,
    ...(params.form === undefined ? {} : { form: params.form }),
    ...(config === undefined ? {} : { config }),
    ...(service === null ? {} : { external_auth: true }),
    ...(params.first_input === undefined ? {} : { first_input: params.first_input }),
    idempotency_key: params.request_id,
    ext: stampExt(undefined, ["session", "launch"], { session: on.stamp, launch: on.stamp.launch }) ?? {},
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
