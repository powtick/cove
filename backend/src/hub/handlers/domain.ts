// `_cove/domain/get|rename|update_settings` and `_cove/backup/run` (docs/architecture/api.md §3.4, §3.5).
import type { Domain, OpParams, OpResult } from "../../ops/index.js";
import type { SqlRunner } from "../../platform/db.js";
import { latestFinished, runningBackup } from "../db/repos/backups.js";
import { readSettings, updateSetting } from "../db/repos/settings.js";
import { getLatestUpdate, getUpdateTargets } from "../db/repos/updates.js";
import { backupProblem, domainName } from "../domain/settings.js";
import { domainView } from "../domain/view.js";
import { type Outcome, ok, refuse } from "../outcome.js";
import { summarizeRound } from "../updates/round.js";
import { type Handled, type HandlerDeps, jsonObject } from "./context.js";

/** The domain as clients see it; the hub is not set up when there are no settings yet. */
export async function loadDomain(deps: HandlerDeps, db: SqlRunner = deps.db): Promise<Domain> {
  const settings = await readSettings(db);
  if (settings === undefined) throw new Error("the domain is not set up");
  const running = await runningBackup(db);
  const latestUpdate = await getLatestUpdate(db);
  const round = latestUpdate === undefined ? undefined : summarizeRound(latestUpdate, await getUpdateTargets(db, latestUpdate.id));
  const available = deps.availableUpdate?.();
  const checkError = deps.releasePull?.status.check_error;
  const update: Domain["update"] = {
    ...(checkError && { check_error: checkError }),
    ...(available === undefined ? {} : { available }),
    ...(round === undefined ? {} : { round }),
  };
  return domainView({
    hub_id: deps.hub.id,
    hub_version: deps.hub.version,
    install: deps.hub.install,
    addrs: deps.hub.addrs,
    fingerprint: deps.hub.fingerprint,
    name: settings.name.value.name,
    backup: settings.backup,
    connection: settings.connection,
    automations: settings.automations,
    recovery_method: settings.recovery.value.method,
    backup_running: running !== undefined,
    last_backup: await latestFinished(db),
    update,
  });
}

export async function domainGet(deps: HandlerDeps): Promise<Outcome<Handled<OpResult<"domain/get">>>> {
  deps.releasePull?.request();
  const cursor = deps.cursor("domain");
  return ok({ result: { domain: await loadDomain(deps), cursor } });
}

export async function domainRename(deps: HandlerDeps, params: OpParams<"domain/rename">): Promise<Outcome<Handled<OpResult<"domain/rename">>>> {
  const name = domainName(params.name);
  if (name === undefined) return refuse("invalid_params");
  await updateSetting(deps.db, { key: "name", value: { name }, version: undefined }, deps.clock.now());
  return ok({ result: { domain: await loadDomain(deps) }, effects: { domain: true } });
}

export async function domainUpdateSettings(deps: HandlerDeps, params: OpParams<"domain/update_settings">): Promise<Outcome<Handled<OpResult<"domain/update_settings">>>> {
  if (params.key === "backup") {
    const problem = backupProblem(params.value, process.platform);
    if (problem !== undefined) return refuse(problem.error, { field: problem.field });
    if (!(await deps.dirWritable(params.value.path))) return refuse("dir_unwritable", { field: "path" });
  }
  const now = deps.clock.now();
  const version = await writeSetting(deps, params, now);
  const domain = await loadDomain(deps);
  if (version === undefined) return refuse("conflict", { current: jsonObject(domain) });
  return ok({ result: { domain }, effects: { domain: true, ...(params.key === "automations" && { automations: true }) } });
}

function writeSetting(deps: HandlerDeps, { key, value, version }: OpParams<"domain/update_settings">, now: Date): Promise<number | undefined> {
  if (key === "backup") return updateSetting(deps.db, { key, value, version }, now);
  if (key === "connection") return updateSetting(deps.db, { key, value, version }, now);
  return updateSetting(deps.db, { key, value, version }, now);
}

/** Starts a backup now; the result comes on the `domain` topic when it ends. */
export async function backupRun(deps: HandlerDeps): Promise<Outcome<Handled<OpResult<"backup/run">>>> {
  if ((await deps.backups.start("manual")) === "in_progress") return refuse("backup_in_progress");
  return ok({ result: { domain: await loadDomain(deps) }, effects: { domain: true } });
}
