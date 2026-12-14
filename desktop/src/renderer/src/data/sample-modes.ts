import modes from "@design/fixtures/permissions.json";
import type { Agent } from "../shared";

/** The sample's option ids also occur in its transcripts and scheduled tasks. */
export function sampleModes(agent: Agent) {
  return modes[agent];
}

export function sampleLaunchMode(agent: Agent) {
  const choices = sampleModes(agent);
  return choices.find((c) => c.full_access)?.value ?? choices[0]?.value ?? "";
}

export function sampleModeLabel(agent: Agent, value: string) {
  return sampleModes(agent).find((c) => c.value === value)?.label ?? value;
}
