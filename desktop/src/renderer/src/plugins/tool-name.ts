// A step that called a plugin's tool, in the plugin's words.
import { useStore } from "../store";
import { usePlugins } from "./api";
import { pluginToolName } from "./text";

/** The name to show for a step; undefined when the agent's own title stays. */
export const usePluginToolName = (mcp: Parameters<typeof pluginToolName>[1]) => pluginToolName(usePlugins(useStore((s) => s.domain) ?? ""), mcp);
