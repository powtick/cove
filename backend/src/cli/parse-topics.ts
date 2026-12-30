// `cove topic` subcommands.
import { type CliAction, errorAction, type ParseCliOptions } from "./actions.js";
import { type CliGlobalMeta, parseFlags } from "./flags.js";
import { parsePagedList, validatedOpCall } from "./validate.js";

export function parseTopic(args: readonly string[], meta: CliGlobalMeta, opts: ParseCliOptions): CliAction {
  const [sub = "", ...rest] = args;
  if (sub === "ls" || sub === "list") return parsePagedList("topic/list", rest, meta);
  if (sub === "repo" && ["add", "rm"].includes(rest[0] ?? "")) {
    return parseRepoEdit(rest, meta, opts);
  }
  if (sub !== "get") return errorAction("usage: cove topic <ls|get|repo> ...");
  // A name of several words needs no quotes.
  const topic = rest.join(" ").trim();
  if (!topic && opts.sessionId) return { kind: "call", op: "topic/get", params: {}, meta };
  if (topic === "" || rest[0]?.startsWith("-")) return errorAction("usage: cove topic get <topic>");
  return validatedOpCall("topic/get", { topic }, meta);
}

function parseRepoEdit(rest: string[], meta: CliGlobalMeta, opts: ParseCliOptions): CliAction {
  const add = rest[0] === "add";
  const flags = parseFlags(rest.slice(1), { valueFlags: add ? ["--topic", "--on", "--note"] : ["--topic"] });
  if (!flags.ok) return errorAction(flags.message);
  const ref = flags.positionals[0],
    device = flags.values["--on"],
    topic = flags.values["--topic"];
  if (!ref || flags.positionals.length !== 1 || (!topic && !opts.sessionId)) return errorAction("Use cove topic repo add <path> or rm <repository>, with --topic outside a session.");
  return { kind: "topic_repo", topic, ref: add && !device ? opts.resolveCwd(ref) : ref, add, device, note: flags.values["--note"], meta };
}
