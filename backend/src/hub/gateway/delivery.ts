import { isJsonObject } from "@agent-bridge/protocol";
import { isErrorName, type OpParams } from "../../ops/index.js";
import { ok, refuse } from "../outcome.js";
import type { Gateway } from "./gateway.js";
import type { OpContext } from "./ops.js";

/** Re-enter the normal gateway for permission checks, progress, idempotency and session side effects. */
export async function deliverEvents(c: OpContext, p: OpParams<"plugin/deliver">, gateway: Gateway) {
  if (c.actor.kind !== "device" || !c.actor.client) return refuse("forbidden");
  const deliveries = c.deps.plugins?.deliveries;
  if (!deliveries) return refuse("module_disabled", { module: "plugins" });
  const principal = { kind: "client" as const, device: c.actor.device, client: c.actor.client };
  const result = await deliveries.deliver(c.caller.scope, p, async (method, params) => {
    if (method === "session/prompt") {
      const { reply, effects } = await gateway.callCli(principal, method, params, () => true, String(params.input_id));
      await gateway.applyEffects(effects);
      if (reply.ok) return ok(String(params.session));
      const name = reply.error.name;
      return refuse(typeof name === "string" && isErrorName(name) ? name : "internal");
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
    const id = isJsonObject(outcome.value) && isJsonObject(outcome.value.session) && outcome.value.session.id;
    return typeof id === "string" ? ok(id) : refuse("internal");
  });
  return result.ok ? ok({ result: result.value }) : result;
}
