// How long a caller waits for the hub's answer, longer where the hub itself waits for a download or a plugin.
import { NODE_REQUEST_TIMEOUT_MS, PLUGIN_FETCH_TIMEOUT_MS, PLUGIN_PACKAGES_TIMEOUT_MS, PLUGIN_START_TIMEOUT_MS, PLUGIN_TOOL_WAIT_MS, TOPIC_LAUNCH_TIMEOUT_MS } from "../shared/constants.js";

/** The archive, the packages, the new version and, when that one fails, the old one again. */
const INSTALL_MS = 2 * PLUGIN_FETCH_TIMEOUT_MS + PLUGIN_PACKAGES_TIMEOUT_MS + 2 * PLUGIN_START_TIMEOUT_MS;
const SLOW: Readonly<Record<string, number>> = {
  "topic/start": TOPIC_LAUNCH_TIMEOUT_MS,
  "topic/replace": TOPIC_LAUNCH_TIMEOUT_MS,
  "plugin/library_add": NODE_REQUEST_TIMEOUT_MS + 3 * PLUGIN_FETCH_TIMEOUT_MS,
  "plugin/library_refresh": NODE_REQUEST_TIMEOUT_MS + 3 * PLUGIN_FETCH_TIMEOUT_MS,
  "plugin/install": NODE_REQUEST_TIMEOUT_MS + INSTALL_MS,
  "plugin/upgrade": NODE_REQUEST_TIMEOUT_MS + INSTALL_MS,
  "plugin/call_tool": PLUGIN_TOOL_WAIT_MS,
  // An answer may also wait for delivery of a late result to the originating session.
  "plugin/answer": PLUGIN_TOOL_WAIT_MS + NODE_REQUEST_TIMEOUT_MS,
};

export function callTimeoutMs(op: string): number {
  return SLOW[op] ?? NODE_REQUEST_TIMEOUT_MS;
}
