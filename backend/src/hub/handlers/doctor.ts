import { OPS, type OpResult } from "../../ops/index.js";
import { type Outcome, ok } from "../outcome.js";
import type { Caller, Handled, HandlerDeps, NodeDeps } from "./context.js";
import { deviceGet } from "./devices.js";
import { loadDomain } from "./domain.js";
import { nodeOutcome } from "./worktrees.js";

export async function doctorRun(deps: HandlerDeps & NodeDeps, caller: Caller, device: string, fix: boolean): Promise<Outcome<Handled<OpResult<"doctor/run">>>> {
  const target = await deviceGet(deps, caller, { device });
  if (!target.ok) return target;
  const domain = await loadDomain(deps);
  const backup = domain.backup.last;
  const checks: OpResult<"doctor/run">["checks"] = [
    { scope: "hub", name: "database", ok: true },
    { scope: "hub", name: "backup", ok: backup?.ok !== false, ...(backup?.error ? { reason: backup.error } : {}) },
  ];
  const answer = await deps.nodes.call(device, "doctor/run", { fix });
  if (answer.kind === "unreachable" || answer.kind === "lost") {
    checks.push({ scope: device, name: "connection", ok: false, reason: "host_unreachable" });
  } else {
    const result = nodeOutcome(OPS["doctor/run"].result, answer);
    if (!result.ok) return result;
    checks.push({ scope: device, name: "connection", ok: true }, ...result.value.checks);
  }
  return ok({ result: { checks } });
}
