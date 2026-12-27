// How the plugins' tools and skills reach an agent Cove starts: the tools as the MCP server `cove mcp`
// (docs/architecture/plugins.md §4).
import { ABP_SESSION_ENV } from "@agent-bridge/adapter";
import type { JsonObject } from "@agent-bridge/protocol";

import { PLUGIN_TOOL_SERVER, type PluginSkill } from "../../ops/index.js";
import { AGENT_TOOL_TIMEOUT_S, NODE_DIR_ENV } from "../../shared/constants.js";
import type { AgentDescriptor } from "./catalog.js";

export const TOOL_SERVER_COMMAND = "mcp";

export interface ToolServer {
  readonly command: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
}

/** The server for one session, or for every session of a device when an agent only reads it from a file. */
export function toolServer(self: readonly string[], nodeDir: string, session?: string): ToolServer {
  const [command = "", ...args] = self;
  return { command, args: [...args, TOOL_SERVER_COMMAND], env: { [NODE_DIR_ENV]: nodeDir, ...(session !== undefined && { [ABP_SESSION_ENV]: session }) } };
}

export function toolServerJson({ command, args, env }: ToolServer): JsonObject {
  return { command, args: [...args], env: { ...env } };
}

/** With `=` the flag takes one value; apart from it, it would also take the words after it. */
export function claudeToolArgs(server: ToolServer): string[] {
  return [`--mcp-config=${JSON.stringify({ mcpServers: { [PLUGIN_TOOL_SERVER]: toolServerJson(server) } })}`];
}

export function codexToolArgs({ command, args, env }: ToolServer): string[] {
  const values = { command, args, tool_timeout_sec: AGENT_TOOL_TIMEOUT_S, ...Object.fromEntries(Object.entries(env).map(([name, value]) => [`env.${name}`, value])) };
  return Object.entries(values).flatMap(([key, value]) => ["-c", `mcp_servers.${PLUGIN_TOOL_SERVER}.${key}=${JSON.stringify(value)}`]);
}

export interface ToolWiring {
  /** How to start this program; absent leaves the tools out. */
  readonly self: readonly string[] | undefined;
  readonly nodeDir: string;
  /** Enters the server in the file, below the home directory, of an agent that has no argument for it. It reports its own failures. */
  readonly addToFile?: ((file: string, server: ToolServer) => Promise<void>) | undefined;
  /** Has an agent know the skills of the domain's plugins, and no others of theirs. It reports its own failures. */
  readonly syncSkills?: ((agent: string, skills: readonly PluginSkill[]) => Promise<void>) | undefined;
}

/** Gives an agent about to start what the domain's plugins have for it; the arguments it needs for that. */
export async function pluginArgs(
  given: { readonly tools?: true | undefined; readonly skills?: readonly PluginSkill[] | undefined },
  agent: { readonly id: string; readonly tools: AgentDescriptor["tools"] },
  session: string,
  wiring: ToolWiring,
): Promise<readonly string[]> {
  if (given.skills) await wiring.syncSkills?.(agent.id, given.skills);
  return given.tools ? toolArgs(agent.tools, session, wiring) : [];
}

/** Gives an agent the tools; the arguments it needs for them. */
async function toolArgs(tools: AgentDescriptor["tools"], session: string, { self, nodeDir, addToFile }: ToolWiring): Promise<readonly string[]> {
  if (tools === undefined || self === undefined) return [];
  if ("args" in tools) return tools.args(toolServer(self, nodeDir, session));
  await addToFile?.(tools.file, toolServer(self, nodeDir));
  return [];
}
