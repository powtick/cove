import { modelProfile, resolveAgentAlias } from "../ops/agents.js";
import { type CliAction, errorAction, type ParseCliOptions } from "./actions.js";
import { type CliGlobalMeta, type ParsedFlags, parseFlags } from "./flags.js";
import { parsePagedList, validatedOpCall } from "./validate.js";

const resources = {
  provider: { fields: ["--name", "--env", "--toml", "--api-key"], parent: "--agent" },
  model: { fields: ["--name", "--context-window", "--efforts", "--default-effort", "--image-input", "--other"], parent: "--provider" },
} as const;
type Resource = keyof typeof resources;
type Fields = Record<string, unknown>;

function providerFields(values: ParsedFlags["values"]): Fields | undefined {
  const env = values["--env"];
  const toml = values["--toml"];
  const apiKey = values["--api-key"];
  if (env !== undefined && toml !== undefined) return undefined;
  const text = env ?? toml;
  if (text === "-" && apiKey === "-") return undefined;
  const fields: Fields = {};
  if (text !== undefined) fields.config_text = text;
  if (apiKey !== undefined) fields.api_key = apiKey;
  const rawAgent = values["--agent"];
  if (rawAgent !== undefined) {
    const agent = resolveAgentAlias(rawAgent);
    const format = modelProfile(agent)?.format;
    if (!format || (format === "env" && toml !== undefined) || (format === "toml" && env !== undefined)) return undefined;
    fields.agent = agent;
  }
  return fields;
}

function modelFields(values: ParsedFlags["values"], create: boolean): Fields | undefined {
  const fields: Fields = create ? { efforts: [], default_effort: null, image_input: false } : {};
  const image = values["--image-input"];
  if (image !== undefined) {
    if (image !== "true" && image !== "false") return undefined;
    fields.image_input = image === "true";
  }
  if (values["--provider"] !== undefined) fields.provider = values["--provider"];
  if (values["--context-window"] !== undefined) fields.context_window = Number(values["--context-window"]);
  if (values["--efforts"] !== undefined) fields.efforts = values["--efforts"] === "" ? [] : values["--efforts"].split(",");
  if (values["--default-effort"] !== undefined) fields.default_effort = values["--default-effort"] || null;
  if (values["--other"] !== undefined) fields.other = values["--other"];
  return fields;
}

function removeRegistration(kind: Resource, rest: readonly string[], meta: CliGlobalMeta): CliAction {
  const flags = parseFlags(rest, {});
  if (!flags.ok) return errorAction(flags.message);
  if (flags.positionals.length !== 1) return errorAction(`usage: cove ${kind} rm ID`);
  return validatedOpCall(`${kind}/remove`, { [kind]: flags.positionals[0] }, meta);
}

export function parseRegistration(kind: Resource, args: readonly string[], meta: CliGlobalMeta, opts: ParseCliOptions): CliAction {
  const [sub, ...rest] = args;
  const { fields, parent } = resources[kind];
  if (sub === "ls" || sub === "list") return parsePagedList(`${kind}/list`, rest, meta, [parent]);
  const invalid = () => errorAction(`usage: cove ${kind} <add|ls|edit|rm> (see cove help ${kind})`);
  if (sub === "rm") return removeRegistration(kind, rest, meta);
  if (sub !== "add" && sub !== "edit") return invalid();
  const create = sub === "add";
  const flags = parseFlags(rest, { valueFlags: [...fields, ...(create ? [parent, "--request-id"] : ["--version"])] });
  if (!flags.ok || flags.positionals.length !== (create ? 0 : 1)) return invalid();
  const values = flags.values;
  const params = kind === "provider" ? providerFields(values) : modelFields(values, create);
  if (!params) return invalid();
  if (values["--name"] !== undefined) params.name = values["--name"];
  if (create) {
    params.request_id = values["--request-id"] ?? opts.generateRequestId();
    return validatedOpCall(`${kind}/create`, params, meta);
  }
  return validatedOpCall(`${kind}/update`, { ...params, [kind]: flags.positionals[0], version: Number(values["--version"]) }, meta);
}
