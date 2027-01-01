// `cove plugin` subcommands.
import { PLUGIN_CALL_USAGE, PLUGIN_EVENTS_USAGE, PLUGIN_INSTALL_USAGE, PLUGIN_NEW_USAGE } from "../ops/cli-plugin.js";
import { type CliAction, errorAction, type ParseCliOptions } from "./actions.js";
import { type CliGlobalMeta, parseFlags, parsePositiveInt } from "./flags.js";
import { parsePagedList, validatedOpCall } from "./validate.js";

const usage = (text: string) => errorAction(`usage: ${text}`);

function parseNew(args: readonly string[], meta: CliGlobalMeta, opts: ParseCliOptions): CliAction {
  const f = parseFlags(args, { valueFlags: ["--id", "--name"] });
  if (!f.ok) return errorAction(f.message);
  const [folder] = f.positionals;
  if (!folder || f.positionals.length !== 1) return usage(PLUGIN_NEW_USAGE);
  const { "--id": id, "--name": name } = f.values;
  return { kind: "plugin_new", folder: opts.resolveCwd(folder), ...(id !== undefined && { id }), ...(name !== undefined && { name }), meta };
}

/** An address has a scheme, a user and a host (`git@host:path`), or a host with a dot before its first slash; a folder that looks like one is written `./name`. */
function isAddress(source: string): boolean {
  return /^(?:[a-z][a-z0-9+.-]*:\/\/|[\w.-]+@[\w.-]+:)/i.test(source) || /^[a-z0-9-]+(?:\.[a-z0-9-]+)+\/[^/]/i.test(source);
}

function parseInstall(args: readonly string[], meta: CliGlobalMeta, opts: ParseCliOptions): CliAction {
  const f = parseFlags(args, { valueFlags: ["--plugin", "--as", "--request-id"] });
  if (!f.ok) return errorAction(f.message);
  const [source] = f.positionals;
  if (!source || f.positionals.length !== 1) return usage(PLUGIN_INSTALL_USAGE);
  const { "--plugin": plugin, "--as": key, "--request-id": requestId } = f.values;
  return {
    kind: "plugin_install",
    from: isAddress(source) ? { url: source } : { folder: opts.resolveCwd(source) },
    ...(plugin !== undefined && { plugin }),
    ...(key !== undefined && { key }),
    requestId: requestId ?? opts.generateRequestId(),
    meta,
  };
}

function parseList(args: readonly string[], meta: CliGlobalMeta): CliAction {
  const [plugin, ...rest] = args;
  if (plugin === undefined || plugin.startsWith("-")) return parsePagedList("plugin/list", args, meta);
  return rest.length > 0 ? usage("cove plugin list [plugin]") : validatedOpCall("plugin/get", { plugin }, meta);
}

function parsePluginEvents(args: readonly string[], meta: CliGlobalMeta): CliAction {
  const f = parseFlags(args, { valueFlags: ["--account", "--type", "--key", "--source", "--event", "--limit", "--after"] });
  if (!f.ok) return errorAction(f.message);
  const limit = parsePositiveInt("--limit", f.values["--limit"]);
  if (!limit.ok) return errorAction(limit.message);
  const { "--type": type, "--after": after, "--source": source, "--key": key, "--event": event } = f.values;
  if (f.positionals.length !== 1) return usage(PLUGIN_EVENTS_USAGE);
  return validatedOpCall(
    "plugin/events",
    {
      plugin: f.positionals[0],
      ...(f.values["--account"] && { account: f.values["--account"] }),
      ...(source && { source }),
      ...(key && { key }),
      ...(event && { event }),
      ...(type !== undefined && { type }),
      ...(after !== undefined && { after }),
      ...(limit.value !== undefined && { limit: limit.value }),
    },
    meta,
  );
}

function parseCall(args: readonly string[], meta: CliGlobalMeta, opts: ParseCliOptions): CliAction {
  const f = parseFlags(args, { valueFlags: ["--account", "--request-id"] });
  if (!f.ok) return errorAction(f.message);
  const [plugin, tool, given = "{}", ...extra] = f.positionals;
  if (!plugin || !tool || extra.length > 0) return usage(PLUGIN_CALL_USAGE);
  let json: unknown;
  try {
    json = JSON.parse(given);
  } catch {
    return errorAction(`the arguments must be one JSON object, for example '{"text":"hi"}'`);
  }
  return validatedOpCall(
    "plugin/call_tool",
    { request_id: f.values["--request-id"] ?? opts.generateRequestId(), plugin, tool, ...(f.values["--account"] && { account: f.values["--account"] }), arguments: json },
    meta,
  );
}

function eventChange(sub: "inbox" | "test", args: readonly string[], meta: CliGlobalMeta, opts: ParseCliOptions): CliAction {
  const f = parseFlags(args, { valueFlags: sub === "test" ? ["--account", "--request-id"] : ["--account", "--source", "--request-id"] });
  if (!f.ok) return errorAction(f.message);
  const [plugin, type, mode, ...extra] = f.positionals;
  const params = { plugin, type, ...(f.values["--account"] && { account: f.values["--account"] }), request_id: f.values["--request-id"] ?? opts.generateRequestId() };
  if (sub === "test") return !plugin || !type || mode ? usage("cove plugin test <plugin> <type>") : validatedOpCall("plugin/send_test", params, meta);
  const sources = f.repeated["--source"];
  if (!plugin || !type || extra.length || (mode !== "on" && mode !== "off")) return usage("cove plugin inbox <plugin> <type> on|off [--source name-or-id]...");
  return validatedOpCall("plugin/inbox", { ...params, enabled: mode === "on", ...(sources && { sources }) }, meta);
}

export function parsePlugin(args: readonly string[], meta: CliGlobalMeta, opts: ParseCliOptions): CliAction {
  const [sub = "", ...rest] = args;
  switch (sub) {
    case "new":
      return parseNew(rest, meta, opts);
    case "install":
      return parseInstall(rest, meta, opts);
    case "ls":
    case "list":
      return parseList(rest, meta);
    case "test":
    case "inbox":
      return eventChange(sub, rest, meta, opts);
    case "events":
      return parsePluginEvents(rest, meta);
    case "logs": {
      const f = parseFlags(rest, { valueFlags: ["--account"] });
      if (!f.ok) return errorAction(f.message);
      const [plugin, ...extra] = f.positionals;
      return !plugin || extra.length > 0 ? usage("cove plugin logs <plugin>") : validatedOpCall("plugin/logs", { plugin, ...(f.values["--account"] && { account: f.values["--account"] }) }, meta);
    }
    case "call":
      return parseCall(rest, meta, opts);
    default:
      return usage("cove plugin <new|install|list|events|inbox|test|logs|call> ...");
  }
}
