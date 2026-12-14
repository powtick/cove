import { AGENT_ID as agy, BYPASS_MODE_CHOICES as agyModes } from "@agent-bridge/adapter-agy";
import { AGENT_ID as claude, BYPASS_MODE_CHOICES as claudeModes } from "@agent-bridge/adapter-claude-code";
import { AGENT_ID as codex, MODE_CHOICES as codexModes } from "@agent-bridge/adapter-codex";
import type { ConfigOption } from "@agent-bridge/protocol";

const modes = new Map<string, NonNullable<ConfigOption["choices"]>>([
  [claude, claudeModes],
  [codex, codexModes],
  [agy, agyModes],
]);

export function fullAccess(agent: string) {
  return modes.get(agent)?.find((choice) => choice.full_access)?.value;
}

export function launchModes(agent: string): ConfigOption[] {
  const choices = modes.get(agent);
  const value = fullAccess(agent);
  if (!choices || !value) return [];
  return [{ id: "mode", category: "mode", label: "Mode", value, value_source: "launch", choices, settable: true, applies: "now" }];
}

export function cliLaunchMode(agent: string, mode: string | undefined) {
  return mode === "bypass" ? fullAccess(agent) : mode;
}
