// The `cove plugin` commands, as the reference shows them (`cli-commands.ts`).
import type { CommandGuide } from "./cli-commands.js";
import { PLUGIN_OPS } from "./plugin.js";

export const PLUGIN_NEW_USAGE = "cove plugin new <folder> [--id id] [--name name]";
export const PLUGIN_INSTALL_USAGE = "cove plugin install <folder|repository-url> [--plugin id] [--as short-name] [--request-id <id>]";
export const PLUGIN_EVENTS_USAGE = "cove plugin events <plugin> [--type type] [--limit N] [--after cursor]";
export const PLUGIN_CALL_USAGE = "cove plugin call <plugin> <tool> [json-arguments] [--request-id <id>]";

export const PLUGIN_COMMANDS: readonly CommandGuide[] = [
  {
    usage: PLUGIN_NEW_USAGE,
    summary: "Write a plugin library with one example plugin into a new or empty folder. In a folder that already is a library, add another plugin to it.",
    output: "The files written.",
    errors: ["invalid_params"],
  },
  {
    usage: PLUGIN_INSTALL_USAGE,
    summary:
      "Install a plugin on the hub from a folder on this device or a repository. One the hub cannot read, such as a private one, is cloned with this device's own git sign-in. A plugin that is installed already is upgraded to the given version. With several plugins in the source, name one with --plugin. --as installs another account next to the first. Signing in is left to a person, in the App. The plugin runs on the hub as the hub's own user, so install only code you trust.",
    output: "The plugin and its state.",
    errors: ["invalid_params", ...PLUGIN_OPS["plugin/install"].errors],
  },
  {
    usage: "cove plugin list [plugin]",
    summary: "See which plugins are installed, their state and what is wrong with them. Naming one also shows its tools with their arguments, its event types and its settings.",
    output: "Page of plugins, or one plugin with its manifest.",
    errors: ["not_found", "module_disabled"],
  },
  { usage: PLUGIN_EVENTS_USAGE, summary: "Read the events a plugin received, newest first.", output: "Page of events.", errors: ["not_found", "invalid_params"] },
  { usage: "cove plugin logs <plugin>", summary: "Read what a plugin wrote since the hub started, the last 500 lines.", output: "Log lines with their time.", errors: ["not_found"] },
  {
    usage: PLUGIN_CALL_USAGE,
    summary:
      "Call a plugin's tool. Sessions started by Cove already have these tools as MCP tools named <plugin>__<tool>; use this command where they are missing. After a timeout of a tool that writes, check what happened before calling it again.",
    output: "The tool's result.",
    errors: ["not_found", ...PLUGIN_OPS["plugin/call_tool"].errors, "result_unknown"],
  },
];
