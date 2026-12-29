import { readFile, realpath } from "node:fs/promises";
import { join } from "node:path";
import type { AgentDefinition } from "@agent-bridge/adapter";
import { envValue } from "../shared/env.js";
import type { NodeRuntimeOptions } from "./runtime-builders.js";

/** Codex reports physical rollout paths, including when CODEX_HOME is reached through a symlink. */
export async function adapterPathFacts(options: NodeRuntimeOptions, adapters: readonly AgentDefinition[]): Promise<Record<string, string>> {
  const configured = options.baseEnv === undefined ? undefined : envValue(options.baseEnv, "CODEX_HOME", options.platform ?? process.platform);
  const dir = configured || join(options.homeDir, ".codex");
  const facts: Record<string, string> = { codex_home: await realpath(dir).catch(() => dir) };
  for (const { settings } of adapters) {
    if (!settings) continue;
    const contents = await readFile(settings.path(options.homeDir), "utf8").catch(() => "");
    Object.assign(facts, settings.facts(contents));
  }
  return facts;
}
