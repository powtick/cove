// `cove topic` subcommands.
import { type CliAction, errorAction } from "./actions.js";
import type { CliGlobalMeta } from "./flags.js";
import { parsePagedList, validatedOpCall } from "./validate.js";

export function parseTopic(args: readonly string[], meta: CliGlobalMeta): CliAction {
  const [sub = "", ...rest] = args;
  if (sub === "ls" || sub === "list") return parsePagedList("topic/list", rest, meta);
  if (sub !== "get") return errorAction("usage: cove topic <ls|get> ...");
  // A name of several words needs no quotes.
  const topic = rest.join(" ").trim();
  if (topic === "" || rest[0]?.startsWith("-")) return errorAction("usage: cove topic get <topic>");
  return validatedOpCall("topic/get", { topic }, meta);
}
