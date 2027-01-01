// Tools: which ones there are now, and one call (docs/architecture/plugins.md §4).
import type { JsonObject } from "@agent-bridge/protocol";
import * as z from "zod";

import { type CoveActor, type PluginTool, type PluginToolEntry, type PluginToolResult, PluginToolResultSchema } from "../../../ops/index.js";
import type { SqlRunner } from "../../../platform/db.js";
import { PLUGIN_RESULT_MAX_BYTES } from "../../../shared/constants.js";
import { getDevice } from "../../db/repos/devices.js";
import type { PluginRow } from "../../db/repos/plugins.js";
import { sessionLocation } from "../../db/repos/session-location.js";
import { sessionWorkspace } from "../../db/repos/workspaces.js";
import { type Outcome, ok, refuse } from "../../outcome.js";
import type { RpcReply } from "./rpc.js";

export function selector(tool: PluginTool) {
  const properties = tool.input_schema.properties;
  let name = "account";
  while (properties && typeof properties === "object" && Object.hasOwn(properties, name)) name = "_" + name;
  return name;
}

export function toolEntries(row: PluginRow, rows: PluginRow[] = []): PluginToolEntry[] {
  const accounts = rows.flatMap((r) => r.account ?? []);
  return row.manifest.tools.map((tool) => {
    const base = { ...tool, plugin: row.id, plugin_key: row.key, plugin_name: row.manifest.name };
    const first = accounts[0] ?? row.account;
    if (accounts.length < 2) return { ...base, ...(first && { account: first.name }) };
    const schema = tool.input_schema;
    const name = selector(tool);
    const values = accounts.flatMap((a) => [a.id, ...(a.name !== a.id && accounts.filter((b) => b.name === a.name).length === 1 ? [a.name] : [])]);
    const description = accounts.map((a) => a.name + " (" + a.id + ")").join(", ");
    return {
      ...base,
      description: tool.description + " " + name + ": " + description,
      input_schema: {
        ...schema,
        properties: { ...(typeof schema.properties === "object" ? schema.properties : {}), [name]: { type: "string", enum: [...new Set(values)], description } },
        required: [...(Array.isArray(schema.required) ? schema.required : []), name],
      },
    };
  });
}

/** Who calls, for the plugin: ids and names, nothing of what the session says. */
export async function toolCaller(db: SqlRunner, actor: CoveActor): Promise<JsonObject> {
  const session = actor.kind === "agent" ? await sessionLocation(db, actor.session) : undefined;
  const id = actor.kind === "device" ? actor.device : session?.device;
  const device = id === undefined ? undefined : await getDevice(db, id);
  const workspace = session && (await sessionWorkspace(db, session.id));
  return {
    ...(session && { session: session.id }),
    ...(device && { device: device.name }),
    ...(workspace?.kind === "git" && { repo: { id: workspace.repo?.identity ?? workspace.id, name: workspace.repo?.name ?? workspace.name } }),
  };
}

/** What is wrong with the arguments, for whoever wrote them. A confirmed call requires a schema the hub can check. */
export function argumentProblem(tool: PluginTool, args: JsonObject): string | undefined {
  let schema: z.ZodType;
  try {
    schema = z.fromJSONSchema(tool.input_schema);
  } catch {
    return tool.confirm ? "The hub cannot validate this tool schema." : undefined;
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
