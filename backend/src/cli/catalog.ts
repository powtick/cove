// CLI lookups and public access to the shared command and skill reference.
import { METHODS } from "@agent-bridge/protocol";
import type * as z from "zod";

import { isCliAbpMethod, OPS, type OpSpec } from "../ops/index.js";

export interface CliOpSummary {
  readonly name: string;
  readonly spec: OpSpec;
}

const OP_TABLE: Readonly<Record<string, OpSpec>> = OPS;

/** Every `_cove` operation whose `callers` includes `"cli"`, in stable sorted order. */
export const CLI_OPS: readonly CliOpSummary[] = Object.entries(OP_TABLE)
  .filter(([, spec]) => spec.callers.includes("cli"))
  .sort(([a], [b]) => a.localeCompare(b))
  .map(([name, spec]) => ({ name, spec }));

const CLI_OP_SET: ReadonlySet<string> = new Set(CLI_OPS.map((entry) => entry.name));

/** True when `op` is a registered `_cove` operation callable by the CLI. */
export function isCliCallableOp(op: string): boolean {
  return CLI_OP_SET.has(op);
}

/** Looks up the `OpSpec` of a CLI-callable `_cove` operation. */
export function getCliOpSpec(op: string): OpSpec | undefined {
  return CLI_OP_SET.has(op) ? OP_TABLE[op] : undefined;
}

/** Looks up the ABP params schema for a pass-through ABP method callable over `cli_call`. */
export function getCliAbpParamsSchema(method: string): z.ZodType | undefined {
  return isCliAbpMethod(method) ? METHODS[method].params : undefined;
}

export { AGENT_FLOW, AGENT_FLOW_ONE_STEP, CLI_SUBCOMMANDS } from "../ops/cli-commands.js";
export { renderHelpText, renderSkillDoc } from "../ops/cli-reference.js";

/** Known operations still go through the hub's caller and human-only policy. */
export function getOperationSpec(op: string): OpSpec | undefined {
  return Object.hasOwn(OP_TABLE, op) ? OP_TABLE[op] : undefined;
}
