// The `cove plugin` commands, as the reference shows them (`cli-commands.ts`).
import type { CommandGuide } from "./cli-commands.js";
import { PLUGIN_OPS } from "./plugin.js";

export const APPROVAL_HELP = "Tools with confirm wait for the owner in the App. On Approval pending, do not repeat the call. The result returns to the session or Inbox.";
export const PLUGIN_NEW_USAGE = "cove plugin new <folder> [--id id] [--name name]";
export const PLUGIN_INSTALL_USAGE = "cove plugin install <folder|repository-url> [--plugin id] [--as short-name] [--request-id <id>]";
export const PLUGIN_EVENTS_USAGE = "cove plugin events <plugin> [--account name-or-id] [--type type] [--source name-or-id] [--key key] [--event id] [--limit N] [--after cursor]";
export const PLUGIN_CALL_USAGE = "cove plugin call <plugin> <tool> [json-arguments] [--account name-or-id] [--request-id <id>]";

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
      "Install a plugin on the hub from a folder on this device or a repository. One the hub cannot read, such as a private one, is cloned with this device's own git sign-in. A plugin that is installed already is upgraded to the given version. With several plugins in the source, name one with --plugin. Use --as for conflicting plugin names. Add accounts in the App. Signing in is left to a person, in the App. The plugin runs on the hub as the hub's own user, so install only code you trust.",
    output: "The plugin and its state.",
    errors: ["invalid_params", ...PLUGIN_OPS["plugin/install"].errors],
  },
  {
    usage: "cove plugin list [plugin]",
    summary:
      "See which plugins are installed, their state and what is wrong with them. Naming one also lists accounts and their status, its tools with their arguments, its event types and its settings.",
    output: "Page of plugins, or one plugin with its manifest.",
    errors: ["not_found", "module_disabled"],
  },
  {
    usage: "cove plugin inbox <plugin> <type> on|off [--account name-or-id] [--source name-or-id]... [--request-id id]",
    summary: "Set the owner’s Inbox rule for future events.",
    output: "Updated plugin.",
    errors: ["not_found", "conflict"],
  },
  { usage: "cove plugin test <plugin> <type> [--account name-or-id] [--request-id id]", summary: "Send a sample through Inbox and automation rules.", output: "Test event.", errors: ["not_found"] },
  {
    usage: PLUGIN_EVENTS_USAGE,
    summary: "Read events with Inbox and delivery status. Use --event for one full event. " + APPROVAL_HELP,
    output: "Page of events.",
    errors: ["not_found", "invalid_params"],
  },
  {
    usage: "cove plugin logs <plugin> [--account name-or-id]",
    summary: "Read what a plugin wrote since the hub started, the last 500 lines.",
    output: "Log lines with their time.",
    errors: ["not_found"],
  },
  {
    usage: PLUGIN_CALL_USAGE,
    summary:
      "Call a plugin's tool. For multiple accounts pass --account with a provider ID or a unique name. Ask if the intended account is unclear. Sessions started by Cove already have these tools as MCP tools named <plugin>__<tool>; use this command where they are missing. For file fields give local paths, absolute or relative to the session directory. After a write timeout check the result first. " +
      APPROVAL_HELP,
    output: "The tool's result.",
    errors: ["not_found", ...PLUGIN_OPS["plugin/call_tool"].errors, "result_unknown"],
  },
];
