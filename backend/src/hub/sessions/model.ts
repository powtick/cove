// Selection for a session run. The session row is authoritative for the selected service, the hosted ABP
// summary keeps the third-party model id and carries these public stamps back to clients.
import { type Ext, type InputPart, isJsonObject, type JsonObject, type Session, type SessionSummary, SessionSummarySchema } from "@agent-bridge/protocol";

import type { SqlRunner } from "../../platform/db.js";
import { agentUnavailableReasons } from "../../shared/schemas/device.js";
import { agentsOf } from "../db/repos/agents.js";
import { first, flag, json } from "../db/repos/row.js";
import { type Outcome, ok, refuse } from "../outcome.js";
import { getModel, selectedModel } from "../services/models-repo.js";
import { getProvider } from "../services/repo.js";
import { COVE_EXT } from "../stamp.js";

export interface ServiceSelection {
  readonly service: string | null;
  readonly model?: string | undefined;
  readonly model_id?: string | undefined;
  readonly effort?: string | undefined;
  readonly image_input?: boolean | undefined;
}

/** Only a positive probe failure blocks a launch. Missing or unknown login state leaves the decision to Bridge. */
export async function validateLaunch(db: SqlRunner, device: string, agent: string | undefined, selection: ServiceSelection): Promise<Outcome<ServiceSelection>> {
  if (agent !== undefined) {
    const probe = (await agentsOf(db, [device])).get(device)?.find((entry) => entry.agent === agent);
    if (probe) {
      const reasons = agentUnavailableReasons(probe, selection.service !== null);
      if (reasons.length) return refuse("agent_unavailable", { agent, device, reasons });
    }
  }
  return validateSelection(db, agent, selection);
}

export async function validateSelection(db: SqlRunner, agent: string | undefined, selection: ServiceSelection): Promise<Outcome<ServiceSelection>> {
  if (selection.service === null) return ok(selection);
  const provider = await getProvider(db, selection.service);
  if (!provider) return refuse("not_found");
  if (provider.removed_at !== null) return refuse("service_removed");
  if (provider.agent !== agent) return refuse("service_not_for_agent");
  const model = selection.model_id ? await getModel(db, selection.model_id) : await selectedModel(db, provider.id, selection.model);
  if (!model || model.provider !== provider.id) return refuse(selection.model_id ? "service_removed" : "invalid_params");
  const effort = selection.effort ?? model.default_effort;
  if (effort && !model.efforts.includes(effort)) return refuse("invalid_params");
  return ok({ service: provider.id, model: model.name, model_id: model.id, image_input: model.image_input, ...(effort ? { effort } : {}) });
}

/** Agents without vision receive the staged path as an ordinary attachment. */
export function modelInput<T extends { parts: InputPart[] }>(input: T, imageInput: boolean | undefined): Omit<T, "parts"> & { parts: InputPart[] } {
  if (imageInput !== false) return input;
  return { ...input, parts: input.parts.map((part) => (part.type === "image" ? { ...part, type: "attachment" as const, name: part.name ?? part.ref } : part)) };
}

export async function sessionImages(db: SqlRunner, session: string): Promise<boolean | undefined> {
  const row = first((await db.query("select m.image_input from sessions s join provider_models m on m.id = s.model_id where s.id = $1", [session])).rows);
  return row === undefined ? undefined : flag(row, "image_input");
}

export async function sessionSummary(db: SqlRunner, id: string): Promise<SessionSummary | undefined> {
  const row = first((await db.query("select summary from abp_summaries where session = $1", [id])).rows);
  if (row === undefined) return undefined;
  const parsed = SessionSummarySchema.safeParse(json(row, "summary"));
  return parsed.success ? parsed.data : undefined;
}

/** On a third-party launch the app's model is not an ABP subscription option. */
export function agentConfig(selection: ServiceSelection, other?: Record<string, string>): Record<string, string> | undefined {
  const { model: _model, effort: _effort, ...config } = other ?? {};
  if (selection.service === null && selection.model !== undefined) config.model = selection.model;
  if (selection.service === null && selection.effort !== undefined) config.effort = selection.effort;
  return Object.keys(config).length === 0 ? undefined : config;
}

export function serviceFields(selection: ServiceSelection): JsonObject {
  if (selection.service === null) return {};
  return { service: selection.service, ...(selection.model === undefined ? {} : { model: selection.model }), ...(selection.effort === undefined ? {} : { effort: selection.effort }) };
}

export function launchSelectionExt(selection: ServiceSelection, launch: string): Ext {
  return { [COVE_EXT]: { launch, ...serviceFields(selection) } };
}

/** A resumed process no longer shares the original terminal, even when it keeps its service. */
export function releaseShellPatch(session: Session): Ext | undefined {
  const ext = session.ext?.[COVE_EXT];
  if (!isJsonObject(ext) || !ext.shell_session) return;
  const { shell_session: _shellSession, ...unchanged } = ext;
  return { [COVE_EXT]: unchanged };
}

/** ABP resume ext goes to launch only. Persist the new namespace, preserving the original location. */
export function selectionPatch(session: Session, selection: ServiceSelection, dropName = false): Ext {
  const ext = (releaseShellPatch(session) ?? session.ext)?.[COVE_EXT];
  const { launch: _launch, model_id: _modelId, service: _service, model: _model, effort: _effort, ...unchanged } = isJsonObject(ext) ? ext : {};
  if (dropName) delete unchanged.name;
  return { [COVE_EXT]: { ...unchanged, ...serviceFields(selection) } };
}
