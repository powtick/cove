import { installedOn, placed, startFrom } from "../new-from";
import { useSettings } from "../settings/store";
import { AGENT_ORDER, type Agent, firstAgent, needsInstall, type Snapshot, type Target, UI_AGENTS } from "../shared";
import type { NewFrom } from "../state";
import { attached, drafts, keptPlaces } from "./drafts";

/*
 * Where the new-session page starts and what it keeps (components §11 “Defaults”, leaving and coming back), in the samples and on a hub
 * alike. The page itself only shows and changes it.
 */

/** The agent of the last session made on the page (“Last used”). */
let lastAgent: Agent = "claude";

/** A session made: its agent is the one the page starts with next time. */
export function madeWith(agent: Agent) {
  lastAgent = agent;
}

export function defaultAgent(): Agent {
  const preferred = useSettings.getState().agent;
  return preferred === "last" ? lastAgent : preferred;
}

/** Where the page is and with which agent, for when it is left with something written. */
export function keep(draftKey: string, target: Target, agent: Agent) {
  keptPlaces.set(draftKey, { target, agent });
}

/** Whether something is written on the page: text, or a file. */
export const written = (draftKey: string) => (drafts.get(draftKey) ?? "").trim() !== "" || (attached.get(draftKey) ?? []).length > 0;

/**
 * Where the page opens (§11 “Defaults”): written on and opened again without a place to start from, as it was left (while
 * that place is still there); else where the place it was opened from says (new-from.ts; a session's “New Session Here”
 * brings that session's agent). The agent: the one used last, or the settings' choice.
 */
export function startOf(snap: Snapshot, from: NewFrom | null, last: string | null, draftKey: string): { target: Target; agent: Agent } {
  const left = keptPlaces.get(draftKey);
  if (!from && left && written(draftKey) && placed(snap, left.target)) return left;
  const start = startFrom(snap, from, last);
  // Opened from a row: what was written stays, and so does the agent picked for it, unless the row is a session.
  return { target: start.target, agent: start.agent ?? (left && written(draftKey) ? left.agent : defaultAgent()) };
}

/** Choices in menu order, including the terminal. Until the node reports its installations all choices are available. */
export function useAgentsOn(machine: string): readonly Agent[] {
  const installed = installedOn(
    useSettings((s) => s.data.machines),
    machine,
  );
  return installed === null ? UI_AGENTS : UI_AGENTS.filter((agent) => !needsInstall(agent) || installed.includes(agent));
}

/** New tasks prefer the configured agent. Switching devices always picks the first installed one. */
export function startAgent(machine: string, preferred?: Agent): Agent {
  const installed: readonly Agent[] = installedOn(useSettings.getState().data.machines, machine) ?? AGENT_ORDER;
  return preferred && (!needsInstall(preferred) || installed.includes(preferred)) ? preferred : firstAgent(installed);
}
