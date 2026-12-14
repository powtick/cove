// The same adapters supply the file installation plans and identify events arriving on stdin.

import type { AgentDefinition, HookSource } from "@agent-bridge/adapter";
import { isJsonObject, parseJson } from "@agent-bridge/protocol";
import { DEFAULT_AGENT_ADAPTERS } from "./agent-adapters.js";

export function agentHooks(adapters: readonly AgentDefinition[]): ReadonlyMap<string, HookSource> {
  const sources = new Map<string, HookSource>();
  for (const adapter of adapters) {
    const hooks = adapter.forms.terminal?.sources.hooks;
    if (hooks) sources.set(adapter.id, hooks);
  }
  return sources;
}

export const AGENT_HOOKS = agentHooks(DEFAULT_AGENT_ADAPTERS);

export function hookRule(agent: string, body: string, sources = AGENT_HOOKS) {
  const hooks = sources.get(agent);
  if (!hooks) return;
  const parsed = parseJson(body);
  if (!parsed.ok || !isJsonObject(parsed.value)) return;
  const identity = hooks.identify(parsed.value);
  return hooks.required.find((h) => h.event === identity?.event);
}
