// Parsed calls checked against the one source of callable operations: the `ops/` table and the CLI ABP whitelist,
// and the paged lists every `ls` subcommand shares.
import { JsonValueSchema } from "@agent-bridge/protocol";
import * as z from "zod";
import { resolveAgentAlias } from "../ops/agents.js";
import { type CliAction, errorAction } from "./actions.js";
import { getCliAbpParamsSchema, getCliOpSpec } from "./catalog.js";
import { type CliGlobalMeta, parseFlags, parsePositiveInt } from "./flags.js";

export function validatedCall(op: string, schema: z.ZodType, rawParams: unknown, meta: CliGlobalMeta): CliAction {
  const parsed = schema.safeParse(rawParams);
  if (!parsed.success) return errorAction(op.startsWith("provider/") || op.startsWith("model/") ? op + ": invalid_params" : `${op}: ${z.prettifyError(parsed.error)}`);
  const asJson = JsonValueSchema.safeParse(parsed.data);
  if (!asJson.success) return errorAction(`${op}: params are not JSON-serializable`);
  return { kind: "call", op, params: asJson.data, meta };
}

export function validatedOpCall(op: string, rawParams: unknown, meta: CliGlobalMeta): CliAction {
  const spec = getCliOpSpec(op);
  return spec === undefined ? errorAction(`operation "${op}" is not available from CLI`) : validatedCall(op, spec.params, rawParams, meta);
}

export function validatedAbpCall(method: string, rawParams: unknown, meta: CliGlobalMeta): CliAction {
  const schema = getCliAbpParamsSchema(method);
  return schema === undefined ? errorAction(`ABP method "${method}" is not available from CLI`) : validatedCall(method, schema, rawParams, meta);
}

/** `ls` of a paged operation: `--limit`, `--after` and the operation's own value flags, named after its params. */
export function parsePagedList(op: string, args: readonly string[], meta: CliGlobalMeta, extraValues: readonly string[] = [], fixed: Readonly<Record<string, string>> = {}): CliAction {
  const f = parseFlags(args, { valueFlags: ["--limit", "--after", ...extraValues] });
  if (!f.ok) return errorAction(f.message);
  if (f.positionals.length > 0) return errorAction(`unexpected positional arguments: ${f.positionals.join(" ")}`);
  const limit = parsePositiveInt("--limit", f.values["--limit"]);
  if (!limit.ok) return errorAction(limit.message);
  const params: Record<string, unknown> = {
    ...fixed,
    ...(limit.value === undefined ? {} : { limit: limit.value }),
    ...(f.values["--after"] === undefined ? {} : { after: f.values["--after"] }),
  };
  for (const flag of extraValues) {
    const v = f.values[flag];
    if (v !== undefined) params[flag.slice(2)] = flag === "--agent" ? resolveAgentAlias(v) : v;
  }
  return validatedOpCall(op, params, meta);
}
