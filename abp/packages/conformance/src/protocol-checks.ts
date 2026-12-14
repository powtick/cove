/**
 * Static checks of adapters: no running bridge needed.
 */
import type { AgentDefinition } from "@agent-bridge/adapter";

/**
 * Problems with an adapter's hook configuration: an agent that only runs
 * command hooks must never get an `http` entry in a file (one voids the
 * whole file), and every installed entry must carry the adapter's marker so
 * uninstalling finds it.
 */
export function hookConfigProblems(agent: AgentDefinition): string[] {
  const hooks = agent.forms.terminal?.sources.hooks;
  if (!hooks) return [];
  const problems: string[] = [];
  const endpoint = { url: "http://127.0.0.1:1/hooks", token: "t", file: "/path/to/user/endpoint" };
  for (const target of hooks.targets({ facts: { home: "/path/to/user" } })) {
    if (target.scope === "launch" || target.path === undefined) continue;
    const plan = hooks.install(undefined, endpoint, target);
    if (!plan.ok) {
      problems.push(`${agent.id}: install into ${target.path} failed: ${plan.error}`);
      continue;
    }
    if (/"type"\s*:\s*"http"/.test(plan.value.after) && target.format === "json" && hooks.required.every((h) => h.event !== "")) {
      const config = JSON.stringify(hooks.config(endpoint));
      if (!/"type"\s*:\s*"http"/.test(config)) problems.push(`${agent.id}: an http entry in ${target.path}`);
    }
    const again = hooks.install(plan.value.after, endpoint, target);
    if (!again.ok || again.value.changed) problems.push(`${agent.id}: installing twice into ${target.path} changes it`);
    const removed = hooks.uninstall(plan.value.after, target);
    if (!removed.ok || (removed.value.after.trim() !== "{}" && removed.value.after.trim() !== ""))
      problems.push(`${agent.id}: uninstalling from ${target.path} leaves ${removed.ok ? removed.value.after.trim() : removed.error}`);
  }
  return problems;
}
