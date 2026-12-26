// Tools: which ones there are now, and one call (docs/architecture/plugins.md §4).
import type { JsonObject } from "@agent-bridge/protocol";
import * as z from "zod";

import { type PluginTool, type PluginToolEntry, type PluginToolResult, PluginToolResultSchema } from "../../../ops/index.js";
import { PLUGIN_RESULT_MAX_BYTES } from "../../../shared/constants.js";
import type { PluginRow } from "../../db/repos/plugins.js";
import { type Outcome, ok, refuse } from "../../outcome.js";
import type { RpcReply } from "./rpc.js";

export function toolEntries(row: PluginRow): PluginToolEntry[] {
  return row.manifest.tools.map((tool) => ({ ...tool, plugin: row.id, plugin_key: row.key, plugin_name: row.manifest.name, ...(row.account && { account: row.account.name }) }));
}

/** What is wrong with the arguments, for whoever wrote them. A schema zod cannot read is left to the plugin. */
export function argumentProblem(tool: PluginTool, args: JsonObject): string | undefined {
  let schema: z.ZodType;
  try {
    schema = z.fromJSONSchema(tool.input_schema);
  } catch {
    return undefined;
  }
  const issue = schema.safeParse(args).error?.issues[0];
  return issue && [issue.path.join("."), issue.message].filter((part) => part !== "").join(": ");
}

function failed(text: string): Outcome<PluginToolResult> {
  return ok({ content: [{ type: "text", text }], isError: true });
}

/** The plugin's answer as a result. What it refuses is a result too: the agent reads why. */
export function toolResult(reply: RpcReply): Outcome<PluginToolResult> {
  if (!reply.ok) {
    if (reply.reason === "timeout") return refuse("plugin_timeout");
    return reply.reason === "closed" ? refuse("plugin_not_running", { reason: "stopped" }) : failed(reply.message);
  }
  const parsed = PluginToolResultSchema.safeParse(reply.result);
  if (!parsed.success) return failed("The plugin returned a result Cove cannot read.");
  if (Buffer.byteLength(JSON.stringify(parsed.data)) > PLUGIN_RESULT_MAX_BYTES) return failed("The result is larger than 1 MB. Ask for less.");
  return ok(parsed.data);
}
