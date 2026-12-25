// Agent display names and CLI alias table (docs/architecture/agent-comms.md).
// Code never branches on agent names; adding a new agent means adding one entry here.

import { ENV_PROFILE, type ModelProfile, TOML_PROFILE } from "./model-profile.js";

export interface AgentAliasEntry {
  readonly id: string;
  readonly displayName: string;
  readonly aliases: readonly string[];
  readonly provider?: ModelProfile;
}

export const BUILTIN_AGENTS = {
  "claude-code": { displayName: "Claude Code", aliases: ["claude", "claude-code"], provider: ENV_PROFILE },
  codex: { displayName: "Codex", aliases: ["codex"], provider: TOML_PROFILE },
  agy: { displayName: "agy", aliases: ["agy"] },
  shell: { displayName: "Shell", aliases: ["shell"] },
} as const satisfies Record<string, Omit<AgentAliasEntry, "id">>;

/** A plain terminal. A task that opens one has a command for its message. */
export const TERMINAL_AGENT = "shell" satisfies keyof typeof BUILTIN_AGENTS;

export const AGENT_ALIASES: readonly AgentAliasEntry[] = Object.entries(BUILTIN_AGENTS).map(([id, entry]) => ({ id, ...entry }));

const PICKER_ORDER = new Map(AGENT_ALIASES.map((entry, index) => [entry.id, index]));

/** The same presentation order on device snapshots and updates. Additional agents follow the built-ins. */
export function agentsInPickerOrder<T extends { agent: string }>(agents: readonly T[]): T[] {
  const rank = (id: string) => PICKER_ORDER.get(id) ?? PICKER_ORDER.size;
  return [...agents].sort((a, b) => rank(a.agent) - rank(b.agent) || a.agent.localeCompare(b.agent));
}

const ALIAS_TO_ID: ReadonlyMap<string, string> = new Map(AGENT_ALIASES.flatMap((entry) => entry.aliases.map((alias) => [alias.toLowerCase(), entry.id] as const)));

/** Resolves a CLI agent alias (case-insensitive) to its ABP agent id; unknown names pass through untouched. */
export function resolveAgentAlias(input: string): string {
  return ALIAS_TO_ID.get(input.toLowerCase()) ?? input;
}

export function modelProfile(agent: string): ModelProfile | undefined {
  return AGENT_ALIASES.find((entry) => entry.id === agent)?.provider;
}
