// The `cove` entry in the file where an agent that takes no arguments for it looks up its MCP servers. Only an entry
// that starts this program is Cove's; any other `cove`, and everything else in the file, belongs to the user.
import { isJsonObject, type JsonObject, utf8DecodeStrict } from "@agent-bridge/protocol";

import { PLUGIN_TOOL_SERVER } from "../../ops/index.js";
import type { Clock } from "../../platform/clock.js";
import type { AgentFileStatus } from "../../shared/schemas/device.js";
import { TOOL_SERVER_COMMAND, type ToolServer, toolServerJson } from "../agents/tool-server.js";
import { replaceIfCurrent, snapshot } from "./files.js";
import { type ReconcileMode, validHookBinary } from "./plan.js";

const SERVERS = "mcpServers";

/** `add` writes the entry; the others look after one that is there. */
export type ToolFileMode = ReconcileMode | "add";
type Status = Pick<AgentFileStatus, "state" | "reason">;

function readServers(text: string): { readonly config: JsonObject; readonly servers: JsonObject } | undefined {
  let config: unknown = {};
  try {
    if (text.trim() !== "") config = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isJsonObject(config)) return undefined;
  const { [SERVERS]: servers = {} } = config;
  return isJsonObject(servers) ? { config, servers } : undefined;
}

function isOurs(entry: unknown, platform: NodeJS.Platform): boolean {
  if (!isJsonObject(entry) || typeof entry.command !== "string" || !Array.isArray(entry.args)) return false;
  const args = entry.args.filter((arg) => typeof arg === "string");
  return args.at(-1) === TOOL_SERVER_COMMAND && validHookBinary(entry.command, args.slice(0, -1), true, platform);
}

interface Wanted {
  readonly server: ToolServer;
  readonly mode: ToolFileMode;
  readonly platform: NodeJS.Platform;
}

/** What to do about the file: its new text, how it is, or undefined where there is nothing of Cove's to look after. */
function plan(text: string, { server, mode, platform }: Wanted): { readonly after: string } | Status | undefined {
  const adding = mode === "add";
  const read = readServers(text);
  if (read === undefined) return adding ? { state: "corrupt", reason: "not a JSON object" } : undefined;
  const { [PLUGIN_TOOL_SERVER]: present, ...others } = read.servers;
  if (present === undefined ? !adding : !isOurs(present, platform)) return adding ? { state: "conflict", reason: `the file has an MCP server ${PLUGIN_TOOL_SERVER} of its own` } : undefined;
  const wanted = toolServerJson(server);
  if (mode !== "uninstall" && JSON.stringify(present) === JSON.stringify(wanted)) return { state: "ok" };
  if (mode === "check") return { state: "needs_repair" };
  const servers = mode === "uninstall" ? others : { ...others, [PLUGIN_TOOL_SERVER]: wanted };
  return { after: `${JSON.stringify({ ...read.config, [SERVERS]: servers }, null, 2)}\n` };
}

export async function reconcileToolFile({ path, clock, ...wanted }: Wanted & { readonly path: string; readonly clock: Clock }): Promise<Status | undefined> {
  for (;;) {
    const before = await snapshot(path);
    if (before.bytes === undefined && wanted.mode !== "add") return undefined;
    const planned = plan(before.bytes === undefined ? "" : (utf8DecodeStrict(before.bytes) ?? "not text"), wanted);
    if (planned === undefined || "state" in planned) return planned;
    if (await replaceIfCurrent(path, before, planned.after, clock.now())) return { state: "repaired" };
  }
}
