// The local agent environment file: variables an agent needs that the dev
// tool's process does not have (for example what a shell alias sets: a
// model service address and its key). It lives in the git-ignored
// `.abp-dev/` directory. Its values are passed to the agent and nowhere else:
// not to the run directory, not to logs, not to the terminal.
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { ALIASES, type DevAgent } from "./agents.js";

/** `<repository>/.abp-dev/agent-env.json`. */
export const DEFAULT_ENV_FILE = join(import.meta.dir, "..", "..", "..", ".abp-dev", "agent-env.json");

export interface AgentEnv {
  readonly vars: Record<string, string>;
  /** Problems worth telling the user about (never containing values). */
  readonly warnings: string[];
}

/**
 * Reads the variables for `agent`: the object under its adapter id, then the
 * ones under its aliases (`claude` for `claude-code`), later keys winning.
 * A missing file means no variables. Throws (without quoting values) when
 * the file is not a JSON object of objects of strings.
 */
export function loadAgentEnv(path: string, agent: DevAgent): AgentEnv {
  if (!existsSync(path)) return { vars: {}, warnings: [] };
  const warnings: string[] = [];
  if (process.platform !== "win32" && (statSync(path).mode & 0o077) !== 0) {
    warnings.push(`${path} can be read by other users; consider chmod 600`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new Error(`${path} is not valid JSON`);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(`${path} must be a JSON object keyed by agent name`);
  }
  const names = [agent.adapter.id, ...Object.entries(ALIASES).flatMap(([alias, id]) => (id === agent.adapter.id ? [alias] : []))];
  const vars: Record<string, string> = {};
  for (const name of names) {
    const section = (parsed as Record<string, unknown>)[name];
    if (section === undefined) continue;
    if (typeof section !== "object" || section === null || Array.isArray(section)) throw new Error(`${path}: "${name}" must be an object`);
    for (const [key, value] of Object.entries(section)) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) throw new Error(`${path}: "${name}" has a bad variable name`);
      if (typeof value !== "string") throw new Error(`${path}: "${name}.${key}" must be a string`);
      vars[key] = value;
    }
  }
  return { vars, warnings };
}
