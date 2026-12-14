import type { Agent } from "@design/tokens/marks.js";

/** ABP agent ids → the marks the screens know. */
export const AGENTS: Readonly<Record<string, Agent>> = { "claude-code": "claude", codex: "codex", agy: "agy", shell: "shell" };

/** A notification omits the icon if the source is absent or has no known mark. */
export const knownAgent = (id: string | undefined): Agent | undefined => (id && Object.hasOwn(AGENTS, id) ? AGENTS[id] : undefined);

/** The mark of an agent; one the screens have no mark for shows as a terminal until they do (D2). */
export const agentOf = (id: string): Agent => knownAgent(id) ?? "shell";

/** The ABP id of an agent the screens show by its mark (a new session is made with it). */
export const agentIdOf = (agent: Agent): string => Object.keys(AGENTS).find((id) => AGENTS[id] === agent) ?? agent;
