import { isJsonObject, type JsonObject } from "@agent-bridge/protocol";
import { mapPluginFiles, OPS, type PluginToolEntry, pluginFileFields } from "../ops/index.js";
import { MAX_ATTACHMENTS_PER_MESSAGE } from "../shared/constants.js";
import type { CliClientResult } from "./client.js";

type Call = (op: string, params: JsonObject, files?: readonly string[]) => Promise<CliClientResult>;

export function pathSchema(schema: JsonObject) {
  const properties = schema.properties;
  if (!isJsonObject(properties)) return schema;
  const copy = { ...properties };
  for (const [key, many] of pluginFileFields(schema)) {
    const prop = properties[key];
    if (!isJsonObject(prop)) continue;
    const hint = (many ? "Local file paths" : "A local file path") + ", absolute or relative to the session directory. Supply paths only, never file contents.";
    copy[key] = { ...prop, description: [prop.description, hint].filter(Boolean).join(" ") };
  }
  return { ...schema, properties: copy };
}

export async function callWithFiles(call: Call, params: JsonObject, tool?: PluginToolEntry): Promise<CliClientResult> {
  if (!tool) {
    const listed = await call("plugin/tools", {});
    if (!listed.ok) return listed;
    const parsed = OPS["plugin/tools"].result.safeParse(listed.result);
    tool = parsed.success ? parsed.data.tools.find((t) => (t.plugin === params.plugin || t.plugin_key === params.plugin) && t.name === params.tool) : undefined;
  }
  if (!tool || !isJsonObject(params.arguments)) return { ok: false, error: { name: "not_found", message: "Check the plugin and tool with cove plugin list.", retryable: false } };
  const files: string[] = [];
  let args: JsonObject;
  try {
    args = mapPluginFiles(tool.input_schema, params.arguments, (path, index) => {
      if (index >= MAX_ATTACHMENTS_PER_MESSAGE) throw new Error("Choose at most " + MAX_ATTACHMENTS_PER_MESSAGE + " files per call.");
      files.push(path);
      return String(index);
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Check the file paths.";
    return { ok: false, error: { name: "invalid_arguments", message, reason: message, retryable: false } };
  }
  if (!files.length) return call("plugin/call_tool", params);
  return call("plugin/call_tool", { ...params, arguments: args }, files);
}
