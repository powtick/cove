import { isJsonObject, type JsonObject, JsonValueSchema } from "@agent-bridge/protocol";
import { isErrorName, type OpParams } from "../../ops/index.js";
import { ok, refuse } from "../outcome.js";
import { resolveForward } from "./cli-events.js";
import type { Gateway } from "./gateway.js";
import type { OpContext } from "./ops.js";
import type { Principal } from "./policy/index.js";

/** Re-enter the normal gateway for permission checks, progress, idempotency and session side effects. */
export async function forwardEvents(c: OpContext, p: OpParams<"plugin/forward">, gateway: Gateway) {
  if (!c.device || (c.actor.kind !== "agent" && c.actor.kind !== "device")) return refuse("forbidden");
  const principal: Principal = c.actor.kind === "agent" ? { kind: "agent", session: c.actor.session, device: c.device } : { kind: "person", device: c.device };
  const ready = await resolveForward(c.deps.db, p);
  if (p.files?.some((part) => part.type === "text")) return refuse("invalid_params");
  return ready.ok ? dispatchEvents(c, { ...ready.value, files: p.files, report: p.report, report_wait: p.report_wait }, gateway, principal) : ready;
}

export async function deliverEvents(c: OpContext, p: OpParams<"plugin/deliver">, gateway: Gateway) {
  if (c.actor.kind !== "device" || !c.actor.client) return refuse("forbidden");
  return dispatchEvents(c, p, gateway, { kind: "client", device: c.actor.device, client: c.actor.client });
}

async function dispatchEvents(c: OpContext, p: OpParams<"plugin/deliver"> & Pick<OpParams<"plugin/forward">, "files" | "report" | "report_wait">, gateway: Gateway, principal: Principal) {
  const deliveries = c.deps.plugins?.deliveries;
  if (!deliveries) return refuse("module_disabled", { module: "plugins" });
  let report = false;
  const result = await deliveries.deliver(
    c.caller.scope,
    p,
    async (method, params) => {
      addFiles(params, p.files);
      addReport(method, params, p);
      if (method === "session/prompt") {
        const { reply, effects } = await gateway.callCli(principal, method, params, () => true, String(params.input_id));
        await gateway.applyEffects(effects);
        if (reply.ok) {
          report = isJsonObject(reply.result) && reply.result.report === true;
          return ok(String(params.session));
        }
        const { name, ...data } = reply.error;
        return refuse(typeof name === "string" && isErrorName(name) ? name : "internal", data);
      }
      const conn = c.connection;
      const connection = conn && {
        id: conn.id,
        isOpen: () => conn.isOpen(),
        launchProgress: (progress: Parameters<NonNullable<typeof conn.launchProgress>>[0]) => conn.launchProgress?.({ ...progress, request_id: p.request_id }),
      };
      const { outcome, effects } = await gateway.calls.call(principal, method, params, connection ? { connection } : {});
      await gateway.applyEffects(effects);
      if (!outcome.ok) return outcome;
      report = isJsonObject(outcome.value) && outcome.value.report === true;
      const id = isJsonObject(outcome.value) && isJsonObject(outcome.value.session) && outcome.value.session.id;
      return typeof id === "string" ? ok(id) : refuse("internal");
    },
    principal.kind !== "client",
  );
  return result.ok ? ok({ result: principal.kind === "client" ? result.value : { ...result.value, report } }) : result;
}

function addFiles(params: JsonObject, files: OpParams<"plugin/forward">["files"]) {
  if (!files?.length) return;
  const input = isJsonObject(params.first_input) ? params.first_input : params;
  if (Array.isArray(input.parts)) input.parts.push(...files.map((part) => JsonValueSchema.parse(part)));
}

function addReport(method: string, params: JsonObject, p: Pick<OpParams<"plugin/forward">, "report" | "report_wait">) {
  if (method === "session/prompt" || method === "session/create") {
    if (p.report !== undefined) params.report = p.report;
    if (p.report_wait !== undefined) params.report_wait = p.report_wait;
  }
}
