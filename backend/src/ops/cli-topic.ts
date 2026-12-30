// `cove topic`: sessions and the shared list of projects.
import type { CommandGuide } from "./cli-commands.js";

export const TOPIC_COMMANDS: readonly CommandGuide[] = [
  {
    usage: "cove topic ls [--limit N] [--after cursor]",
    summary:
      "List the domain's topics. A topic is a main session together with every session it sent out, directly or not, under a name the user gave it. The user makes and changes topics in the App.",
    output: "Page of topics with the main session and how many sessions are open, wait for the user or are closed.",
    errors: ["module_disabled", "invalid_params"],
  },
  {
    usage: "cove topic get [topic]",
    summary:
      "See which sessions a topic has, who sent out whom and what each is doing, to tell how far the work is. Omit the topic in its sessions. Includes home and repository notes. Follow up with cove read on the sessions that matter.",
    output: "The topic and its sessions in order, each after the one that sent it out, closed ones included.",
    errors: ["not_found", "conflict"],
  },
  {
    usage: "cove topic repo add <path> [--on device] [--note text] [--topic topic]",
    summary: "Import the project if needed and add it to the topic. Use an absolute path on another device.",
    output: "Updated topic.",
    errors: ["not_found", "conflict", "host_unreachable"],
  },
  {
    usage: "cove topic repo rm <repository> [--topic topic]",
    summary: "Remove a project by name, path or workspace ID from the list. Files stay on disk.",
    output: "Updated topic.",
    errors: ["not_found", "conflict"],
  },
];
