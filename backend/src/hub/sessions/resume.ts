// `_cove/session/resume_preview` and `_cove/session/resume` (docs/architecture/api.md §3.2, boundary.md “Closing, switching service, resuming, scheduled tasks”):
// an archived session continues on its node, in its old working directory, as a new run of the same session. The
// answer in, the row is opened again (no longer archived, `opened_at` now) and ABP's archive mark is taken off.
import { isJsonObject, mergeExt, type Session, SessionResultSchema } from "@agent-bridge/protocol";

import type { OpParams, OpResult } from "../../ops/index.js";
import { OpenSessionResultSchema } from "../../ops/session.js";
import { recordUses } from "../db/repos/files.js";
import { getNode } from "../db/repos/nodes.js";
import { markDispatched, markUnknown } from "../db/repos/requests.js";
import { type SessionLocation, sessionLocation } from "../db/repos/session-location.js";
import { reserveSessionName } from "../db/repos/session-names.js";
import { reopenSession } from "../db/repos/session-writes.js";
import { checkAttachments } from "../files/access.js";
import { type CallRequest, type Handled, jsonObject } from "../handlers/context.js";
import { nodeOutcome } from "../handlers/worktrees.js";
import { type Outcome, ok, refuse } from "../outcome.js";
import { getModel } from "../services/models-repo.js";
import { getProvider } from "../services/repo.js";
import { COVE_EXT } from "../stamp.js";
import { type ResumePlace, resolveResumePlace, resumePlace } from "./checkout.js";
import { commitOf, type SessionDeps } from "./deps.js";
import { agentConfig, launchSelectionExt, modelInput, releaseShellPatch, type ServiceSelection, selectionPatch, sessionSummary, validateLaunch } from "./model.js";

export async function sessionResumePreview(
  deps: SessionDeps & { readonly online: (device: string) => boolean },
  params: OpParams<"session/resume_preview">,
): Promise<Outcome<Handled<OpResult<"session/resume_preview">>>> {
  const loc = await sessionLocation(deps.db, params.session);
  if (loc === undefined) return refuse("not_found");
  if (loc.archived_at === null) return refuse("already_live");
  const where = await resumePlace(deps, loc, { preview: true, offline: !deps.online(loc.device) });
  if (!where.ok) return where;
  const selected = loc.service_id === null ? undefined : await getProvider(deps.db, loc.service_id);
  const base = { device_online: deps.online(loc.device), service_removed: selected?.removed_at != null || (loc.model_id !== null && !(await getModel(deps.db, loc.model_id))) };
  return ok({ result: { needs: where.value.needs, ...(where.value.needs !== "ready" && where.value.branch ? { branch: where.value.branch } : {}), ...base } });
}

/** The archived session, on a node still there, in a place it can continue in. */
async function resumable(deps: SessionDeps, session: string): Promise<Outcome<SessionLocation>> {
  const loc = await sessionLocation(deps.db, session);
  if (loc === undefined || loc.purpose !== null) return refuse("not_found");
  // Close can be acknowledged before the hub sees the process exit and archives the session.
  if (loc.archived_at === null) return refuse("already_live");
  const node = await getNode(deps.db, loc.device);
  return node === undefined || node.removed_at !== null ? refuse("not_resumable") : ok(loc);
}

async function resumeSelection(
  deps: SessionDeps,
  loc: SessionLocation,
  params: OpParams<"session/resume">,
): Promise<Outcome<{ readonly selection: ServiceSelection; readonly agent?: string | undefined }>> {
  const service = params.service === undefined ? loc.service_id : params.service;
  const summary = await sessionSummary(deps.db, loc.id);
  const keep = service !== null && service === loc.service_id && params.config?.model === undefined;
  const selection = {
    service,
    model: params.config?.model,
    model_id: keep ? (loc.model_id ?? undefined) : undefined,
    effort: params.config?.effort ?? (keep ? (loc.model_effort ?? undefined) : undefined),
  };
  const agent = summary?.agent.id;
  const valid = await validateLaunch(deps.db, loc.device, agent, selection);
  return valid.ok ? ok({ selection: valid.value, agent }) : valid;
}

export async function sessionResume(deps: SessionDeps, params: OpParams<"session/resume">, request?: CallRequest): Promise<Outcome<Handled<OpResult<"session/resume">>>> {
  const found = await resumable(deps, params.session);
  if (!found.ok) return found;
  const loc = found.value;
  deps.launchProgress?.({ request_id: params.request_id, stage: "resuming_session" });
  const choice = await resumeSelection(deps, loc, params);
  if (!choice.ok) return choice;
  const keepName = await reserveSessionName(deps.db, loc.name, request);
  const { selection, agent } = choice.value;
  const config = agentConfig(selection, params.config);
  const refs = await checkAttachments(deps.db, { session: loc.id, parts: params.first_input?.parts ?? [] }, deps.clock.now());
  if (!refs.ok) return refs;
  const where = await resolveResumePlace(deps, loc, params.location, request);
  if (!where.ok) return where;
  const open = await openOnNode(deps, loc, agent, request);
  if (!open.ok) return open;
  const launch = deps.newId();
  const workspace = where.value.checkout?.workspace ?? loc.workspace_id ?? undefined;
  deps.launches.add({ id: launch, device: loc.device, session: loc.id, subdir: loc.subdir, workspace, worktree: where.value.worktree ?? workspace, ...selection, agent, refs: refs.value });
  if (request !== undefined) await markDispatched(deps.db, request.scope, request.request_id, loc.device, deps.clock.now());
  const answer = await deps.abp.call(
    "session/resume",
    jsonObject({
      session: loc.id,
      ...(config === undefined ? {} : { config }),
      ...(params.first_input === undefined ? {} : { first_input: modelInput(params.first_input, selection.image_input) }),
      idempotency_key: params.request_id,
      ext: launchSelectionExt(selection, launch),
    }),
  );
  if (answer.kind === "lost" && request !== undefined) await markUnknown(deps.db, request.scope, request.request_id, deps.clock.now());
  const resumed = nodeOutcome(SessionResultSchema, answer, request);
  if (!resumed.ok) {
    if (answer.kind !== "lost") deps.launches.remove(launch);
    return resumed;
  }
  const now = deps.clock.now();
  await commitOf(deps)(async (tx) => {
    await reopenSession(tx, loc.id, { workspace, worktree: where.value.worktree, ...selection, name: keepName ? loc.name : null }, now);
    await recordUses(tx, { session: loc.id, refs: refs.value, newId: deps.newId }, now);
  });
  deps.launches.remove(launch);
  const { session, first_input: receipt } = resumed.value;
  const patch = resumedMetadata(session, where.value, loc.service_id, selection, keepName);
  await deps.abp.call("session/set_meta", jsonObject({ session: loc.id, archived: false, ext: patch, idempotency_key: `unarchive/${loc.id}/${launch}` }));
  const opened = { ...session, archived_at: undefined, ...(patch === undefined ? {} : { ext: mergeExt(session.ext, patch) }) };
  return ok({
    result: { session: opened, ...(!keepName && loc.name !== null ? { dropped_name: loc.name } : {}), ...(receipt === undefined ? {} : { first_input: receipt }) },
    effects: { sessions: [loc.id] },
  });
}

/** Brings the archived session back into the node's bridge: a restart forgets sessions that are not running. */
async function openOnNode(deps: SessionDeps, loc: SessionLocation, agent: string | undefined, request?: CallRequest): Promise<Outcome<undefined>> {
  // Without its summary the hub has no agent to open the session with; ABP still answers if the node has it open.
  if (agent === undefined) return ok(undefined);
  const step = request === undefined ? undefined : { ...request, request_id: `${request.request_id}/open` };
  const answer = await deps.nodes.call(loc.device, "session/open", jsonObject({ session: loc.id, agent }), step);
  const opened = nodeOutcome(OpenSessionResultSchema, answer, request);
  return opened.ok ? ok(undefined) : opened;
}

function resumedMetadata(session: Session, place: ResumePlace, previousService: string | null, selection: ServiceSelection, keepName: boolean) {
  if (!place.checkout && previousService === null && selection.service === null && keepName) return releaseShellPatch(session);
  const patch = selectionPatch(session, selection, !keepName);
  if (place.checkout) patch[COVE_EXT] = { ...(isJsonObject(patch[COVE_EXT]) ? patch[COVE_EXT] : {}), ...(place.worktree && { worktree: place.worktree }), checkout: jsonObject(place.checkout) };
  return patch;
}
