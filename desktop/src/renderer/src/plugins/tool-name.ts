// A step that called a plugin's tool, in the plugin's words.
import { useStore } from "../store";
import { usePlugins } from "./api";
import { pluginTool } from "./text";
export function usePluginTool(mcp: Parameters<typeof pluginTool>[1]) {
  const domain = useStore((s) => s.domain) ?? "";
  const match = pluginTool(usePlugins(domain), mcp);
  return match && { ...match, domain };
}
