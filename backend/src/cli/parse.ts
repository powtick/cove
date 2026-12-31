// Pure CLI argument parser that maps user-facing subcommands and `cove call <op>` onto validated `cli_call` payloads.
import { type JsonValue, JsonValueSchema } from "@agent-bridge/protocol";

import { COVE_PREFIX } from "../ops/index.js";
import { type CliAction, errorAction, type ParseCliOptions } from "./actions.js";
import { getCliAbpParamsSchema, getOperationSpec, renderCommandHelp } from "./catalog.js";
import { type CliGlobalMeta, parseFlags, parsePositiveInt, stripGlobalFlags } from "./flags.js";
import { parsePlugin } from "./parse-plugins.js";
import { parseRegistration } from "./parse-registration.js";
import { parseAgent, parseAnswer, parseBackground, parseClose, parseCreate, parseInterrupt, parseRead, parseRename, parseResume, parseSend, parseWait } from "./parse-sessions.js";
import { parseTask } from "./parse-tasks.js";
import { parseTopic } from "./parse-topics.js";
import { parseRepo, parseWorktree } from "./parse-worktrees.js";
import { parsePagedList, validatedAbpCall, validatedCall, validatedOpCall } from "./validate.js";

export type { CliAction, CliGlobalMeta, ParseCliOptions } from "./actions.js";

function parseLs(args: readonly string[], meta: CliGlobalMeta): CliAction {
  const f = parseFlags(args, { valueFlags: ["--device", "--on", "--by", "--query", "--limit", "--after"], boolFlags: ["--all"] });
  if (!f.ok) return errorAction(f.message);
  if (f.positionals.length > 0) return errorAction(`unexpected arguments for ls: ${f.positionals.join(" ")}`);
  const limit = parsePositiveInt("--limit", f.values["--limit"]);
  if (!limit.ok) return errorAction(limit.message);
  const device = f.values["--device"] ?? f.values["--on"];
  const params: Record<string, unknown> = {
    ...(f.bools.has("--all") ? { include_archived: true } : {}),
    ...(f.values["--by"] === undefined ? {} : { by: f.values["--by"] }),
    ...(device === undefined ? {} : { device }),
    ...(f.values["--query"] === undefined ? {} : { query: f.values["--query"] }),
    ...(limit.value === undefined ? {} : { limit: limit.value }),
    ...(f.values["--after"] === undefined ? {} : { after: f.values["--after"] }),
  };
  return validatedOpCall("session/list", params, meta);
}

function parseDevice(args: readonly string[], meta: CliGlobalMeta): CliAction {
  const [sub, ...rest] = args;
  if (sub === "ls" || sub === "list") return parsePagedList("device/list", rest, meta);
  if (sub === "get") {
    const f = parseFlags(rest, {});
    if (!f.ok) return errorAction(f.message);
    const [device] = f.positionals;
    if (!device || f.positionals.length !== 1) return errorAction("usage: cove device get <device>");
    return validatedOpCall("device/get", { device }, meta);
  }
  return errorAction("usage: cove device <ls|get> ...");
}

function parseDomain(args: readonly string[], meta: CliGlobalMeta): CliAction {
  const [sub, ...rest] = args;
  if (sub === "get") return validatedOpCall("domain/get", {}, meta);
  if (sub === "rename") {
    const f = parseFlags(rest, {});
    if (!f.ok) return errorAction(f.message);
    const name = f.positionals.join(" ").trim();
    if (name.length === 0) return errorAction("usage: cove domain rename <name>");
    return validatedOpCall("domain/rename", { name }, meta);
  }
  return errorAction("usage: cove domain <get|rename> ...");
}

function parseUpdate(args: readonly string[], meta: CliGlobalMeta, opts: ParseCliOptions): CliAction {
  const [sub, ...rest] = args;
  if (sub === "start" || sub === "upgrade") {
    const f = parseFlags(rest, { valueFlags: ["--request-id"] });
    if (!f.ok) return errorAction(f.message);
    const [version] = f.positionals;
    if (!version) return errorAction("usage: cove hub upgrade <version> [--request-id <id>]");
    return validatedOpCall("update/start", { request_id: f.values["--request-id"] ?? opts.generateRequestId(), version }, meta);
  }
  if (sub === "retry") {
    const f = parseFlags(rest, { valueFlags: ["--request-id"] });
    if (!f.ok) return errorAction(f.message);
    return validatedOpCall("update/retry", { request_id: f.values["--request-id"] ?? opts.generateRequestId() }, meta);
  }
  return errorAction("usage: cove update <start|retry> ...");
}

function parseGenericCall(args: readonly string[], meta: CliGlobalMeta, opts: ParseCliOptions): CliAction {
  const [rawOp, jsonArg, ...extra] = args;
  if (!rawOp || extra.length > 0) return errorAction("usage: cove call <op> [json-params]");
  const op = rawOp.startsWith(COVE_PREFIX) ? rawOp.slice(COVE_PREFIX.length) : rawOp;
  let parsedJson: JsonValue = {};
  if (jsonArg !== undefined) {
    let raw: unknown;
    try {
      raw = JSON.parse(jsonArg);
    } catch {
      return errorAction("params must be valid JSON");
    }
    const checked = JsonValueSchema.safeParse(raw);
    if (!checked.success) return errorAction("params must be valid JSON");
    parsedJson = checked.data;
  }
  const spec = getOperationSpec(op);
  if (spec !== undefined) {
    if (parsedJson !== null && typeof parsedJson === "object" && !Array.isArray(parsedJson) && parsedJson.request_id === undefined) {
      const withId = { ...parsedJson, request_id: opts.generateRequestId() };
      if (spec.params.safeParse(withId).success && !spec.params.safeParse(parsedJson).success) {
        return validatedCall(op, spec.params, withId, meta);
      }
    }
    return validatedCall(op, spec.params, parsedJson, meta);
  }
  if (getCliAbpParamsSchema(op) !== undefined) return validatedAbpCall(op, parsedJson, meta);
  return errorAction(`unknown or non-CLI operation: ${rawOp}`);
}

function parseEvents(rest: readonly string[], meta: CliGlobalMeta): CliAction {
  const f = parseFlags(rest, {});
  return f.ok ? { kind: "events", sessions: f.positionals, meta } : errorAction(f.message);
}

function parseGet(rest: readonly string[], meta: CliGlobalMeta, opts: ParseCliOptions): CliAction {
  const f = parseFlags(rest, {});
  if (!f.ok) return errorAction(f.message);
  const session = f.positionals[0] ?? opts.sessionId;
  if (!session || f.positionals.length > 1) return errorAction("usage: cove get [session] (supply a session outside a hosted terminal)");
  return validatedOpCall("session/get", { session }, meta);
}

function parseKeys(rest: readonly string[], meta: CliGlobalMeta, opts: ParseCliOptions): CliAction {
  const f = parseFlags(rest, { valueFlags: ["--request-id"] });
  if (!f.ok) return errorAction(f.message);
  const [session, ...keys] = f.positionals;
  return validatedOpCall("session/keys", { session, keys, request_id: f.values["--request-id"] ?? opts.generateRequestId() }, meta);
}

function parseCommand(command: string, rest: readonly string[], meta: CliGlobalMeta, opts: ParseCliOptions): CliAction {
  switch (command) {
    case "agent":
      return parseAgent(rest, meta, opts);
    case "bg":
      return parseBackground(rest, meta, opts);
    case "events":
      return parseEvents(rest, meta);
    case "get":
      return parseGet(rest, meta, opts);
    case "keys":
      return parseKeys(rest, meta, opts);
    case "ls":
      return parseLs(rest, meta);
    case "create":
      return parseCreate(rest, meta, opts);
    case "resume":
      return parseResume(rest, meta, opts);
    case "send":
      return parseSend(rest, meta, opts);
    case "read":
      return parseRead(rest, meta);
    case "answer":
      return parseAnswer(rest, meta, opts);
    case "rename":
      return parseRename(rest, meta, opts);
    case "interrupt":
      return parseInterrupt(rest, meta, opts);
    case "close":
      return parseClose(rest, meta, opts);
    case "wait":
      return parseWait(rest, meta);
    case "worktree":
      return parseWorktree(rest, meta, opts);
    case "repo":
      return parseRepo(rest, meta, opts);
    case "task":
      return parseTask(rest, meta, opts);
    case "topic":
      return parseTopic(rest, meta, opts);
    case "device":
      return parseDevice(rest, meta);
    case "provider":
    case "model":
      return parseRegistration(command, rest, meta, opts);
    case "plugin":
      return parsePlugin(rest, meta, opts);
    case "domain":
      return parseDomain(rest, meta);
    case "backup": {
      const [sub, ...tail] = rest;
      if (sub !== "run") return errorAction("usage: cove backup run [--request-id <id>]");
      const f = parseFlags(tail, { valueFlags: ["--request-id"] });
      if (!f.ok) return errorAction(f.message);
      return validatedOpCall("backup/run", { request_id: f.values["--request-id"] ?? opts.generateRequestId() }, meta);
    }
    case "hub":
    case "update":
      return parseUpdate(rest, meta, opts);
    case "request": {
      const [sub, id, ...extra] = rest;
      if (sub !== "get" || !id || extra.length > 0) return errorAction("usage: cove request get <request-id>");
      return validatedOpCall("request/get", { request_id: id }, meta);
    }
    case "audit":
      return parsePagedList("audit/list", rest, meta, ["--session", "--target"]);
    case "doctor": {
      const f = parseFlags(rest, { valueFlags: ["--device"], boolFlags: ["--fix"] });
      if (!f.ok) return errorAction(f.message);
      if (f.positionals.length) return errorAction("usage: cove doctor [--node-dir <dir>] [--device <id>] [--fix]");
      return validatedOpCall("doctor/run", { ...(f.values["--device"] === undefined ? {} : { device: f.values["--device"] }), ...(f.bools.has("--fix") ? { fix: true } : {}) }, meta);
    }
    case "call":
      return parseGenericCall(rest, meta, opts);
    default:
      return errorAction(`unknown command: ${command} (run "cove --help")`);
  }
}

const HELP_FLAGS: ReadonlySet<string> = new Set(["--help", "-h"]);

function parseHelp(words: readonly string[]): CliAction {
  const command = renderCommandHelp(words);
  return command === undefined ? errorAction(`no such command: ${words.join(" ")} (run "cove --help")`) : { kind: "help", command };
}

/** Parses CLI arguments (excluding `node`/`hub`/`exec`/`version` handled by the top-level dispatcher). */
export function parseCliArgs(argv: readonly string[], opts: ParseCliOptions): CliAction {
  const stripped = stripGlobalFlags(argv);
  if (!stripped.ok) return errorAction(stripped.message);
  const [command, ...rest] = stripped.rest;
  if (command === undefined || HELP_FLAGS.has(command)) return { kind: "help" };
  if (command === "help") return rest.length ? parseHelp(rest) : { kind: "help" };
  if (HELP_FLAGS.has(rest.at(-1) ?? "") && rest.slice(0, -1).every((word) => !word.startsWith("-"))) {
    const asked = parseHelp([command, ...rest.slice(0, -1)]);
    if (asked.kind === "help") return asked;
  }
  if (command === "--skill") return { kind: "skill" };
  return parseCommand(command, rest, stripped.meta, opts);
}
