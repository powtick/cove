// Only the authenticated node for a hub-stamped launch can get that launch's credentials. An existing session
// row remains a fallback for the working directory of a subscription session, never for third-party secrets.
import type * as z from "zod";
import type { NODE_REQUESTS } from "../../ops/node-control.js";
import type { SecretBox } from "../../platform/crypto.js";
import type { SqlDatabase } from "../../platform/db.js";
import { sessionLocation } from "../db/repos/session-location.js";
import { type Outcome, ok, refuse } from "../outcome.js";
import { serviceLaunchParams } from "../services/launch.js";
import type { InFlightLaunches } from "./launches.js";

export type LaunchParamsRequest = z.infer<typeof NODE_REQUESTS.launch_params.params>;
export type LaunchParams = z.infer<typeof NODE_REQUESTS.launch_params.result>;

export interface LaunchParamsDeps {
  readonly db: SqlDatabase;
  readonly launches: InFlightLaunches;
  readonly secretBox: SecretBox;
  /** What the domain's plugins give every session. */
  readonly pluginParams?: (() => Promise<Pick<LaunchParams, "tools" | "skills">>) | undefined;
}

export async function launchParams(deps: LaunchParamsDeps, device: string, req: LaunchParamsRequest): Promise<Outcome<LaunchParams>> {
  const params = await paramsOf(deps, device, req);
  return params.ok ? ok({ ...params.value, ...(await deps.pluginParams?.()) }) : params;
}

async function paramsOf(deps: LaunchParamsDeps, device: string, req: LaunchParamsRequest): Promise<Outcome<LaunchParams>> {
  const launch = req.launch_id === undefined ? undefined : deps.launches.find(req.launch_id);
  if (launch === undefined) {
    const located = await sessionLocation(deps.db, req.session);
    if (located === undefined || located.device !== device || located.service_id !== null) return refuse("forbidden");
    return ok(withDirectory({}, located.subdir, located.worktree_id));
  }
  if (!deps.launches.bind(launch.id, device, req.session)) return refuse("forbidden");
  if (launch.service === null) return ok(withDirectory({}, launch.subdir, launch.worktree));
  const provider = launch.service;
  const params = await deps.db.transaction((tx) => serviceLaunchParams({ db: tx, secretBox: deps.secretBox }, provider, launch.agent, launch));
  return params.ok ? ok(withDirectory(params.value, launch.subdir, launch.worktree)) : params;
}

function withDirectory(params: Partial<LaunchParams>, subdir: string | null, worktree?: string | null): LaunchParams {
  return { env: {}, ...params, ...(worktree ? { worktree } : {}), ...(subdir === null ? {} : { subdir }) };
}
