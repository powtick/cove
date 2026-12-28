// `cove topic`: looking only. Topics are made and changed in the App.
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
    usage: "cove topic get <topic>",
    summary:
      "See which sessions a topic has, who sent out whom and what each is doing, to tell how far the work is. Name the topic or give its ID. Follow up with cove read on the sessions that matter.",
    output: "The topic and its sessions in order, each after the one that sent it out, closed ones included.",
    errors: ["not_found", "conflict"],
  },
];
