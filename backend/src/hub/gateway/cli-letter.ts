import { isJsonObject, type JsonObject, METHODS } from "@agent-bridge/protocol";
import { first } from "../db/repos/row.js";
import { planDelegation, recordDelegation, reportDefault } from "../sessions/delegations.js";
import type { CliCalled } from "./gateway.js";
import type { OpDeps } from "./ops.js";
import type { Principal } from "./policy/index.js";

// Persist before dispatch. A lost reply can still be matched to the hosted input.
export async function dispatchLetter(
  deps: Pick<OpDeps, "db" | "clock" | "newId" | "wakeJobs">,
  principal: Principal,
  params: JsonObject,
  send: (prompt: JsonObject) => Promise<CliCalled>,
): Promise<CliCalled> {
  const { report, report_wait, ...prompt } = params;
  const parsed = METHODS["session/prompt"].params.safeParse(prompt);
  if (!parsed.success || (report !== undefined && typeof report !== "boolean") || (report_wait !== undefined && typeof report_wait !== "boolean"))
    return { reply: { ok: false, error: { name: "invalid_params" } } };
  const { session, input_id } = parsed.data;
  let enabled = false;
  let inserted = false;
  if (principal.kind === "agent") {
    enabled = report ?? (await reportDefault(deps.db, session, principal.session));
    const plan = await planDelegation(deps.db, principal.session, input_id, enabled, report_wait);
    inserted = await deps.db.transaction((tx) => recordDelegation(tx, deps, session, plan));
    if (!inserted) {
      const row = first((await deps.db.query("select sender,jsonb_array_length(route)>0 as enabled from delegations where session_id=$1 and input_id=$2", [session, input_id])).rows);
      if (row?.sender !== principal.session) return { reply: { ok: false, error: { name: "invalid_params" } } };
      enabled = row.enabled === true;
    }
    deps.wakeJobs?.();
  }
  const result = await send(prompt);
  if (!result.reply.ok) {
    if (inserted && result.reply.error.name !== "result_unknown") {
      await deps.db.query("delete from delegations where session_id=$1 and input_id=$2 and turn_id is null", [session, input_id]);
    }
    return result;
  }
  return isJsonObject(result.reply.result) ? { ...result, reply: { ok: true, result: { ...result.reply.result, report: enabled } } } : result;
}
