import { err, isJsonObject, type JsonObject, type JsonValue, JsonValueSchema, ok, parseJson, type Result } from "@agent-bridge/protocol";
import * as z from "zod";

import { AGENT_ID_RE } from "./define.js";
import type { Env } from "./resolve.js";

/** Request header that carries the hook token. */
export const HOOK_TOKEN_HEADER = "X-ABP-Token";
/** Request header that names the agent whose hook configuration sent the request. */
export const HOOK_AGENT_HEADER = "X-ABP-Agent";
/** Request header that names the ABP session (from `ABP_SESSION_ID`, or written into a per-launch configuration). */
export const HOOK_SESSION_HEADER = "X-ABP-Session";
/** Environment variables a forwarding command reads the endpoint from. */
export const HOOK_URL_ENV = "ABP_HOOK_URL";
export const HOOK_TOKEN_ENV = "ABP_HOOK_TOKEN";

export const HookEndpointSchema = z
  .object({
    url: z.string().describe("Where the product receives hook requests, for example `http://localhost:7777/hooks`."),
    token: z.string().describe("Shared secret the bridge checks on every hook request."),
    file: z
      .string()
      .optional()
      .describe(
        "For hooks installed globally: a file holding the URL (first line) and token (second line), kept current by the product. Global commands name this file instead of the URL and token, so they stay byte for byte the same.",
      ),
  })
  .describe("Where hooks are delivered.");
export type HookEndpoint = z.infer<typeof HookEndpointSchema>;

export const RequiredHookSchema = z
  .object({
    event: z.string().describe("The agent's hook event name."),
    purpose: z.string().describe("What the bridge uses it for."),
    blocking: z.boolean().describe("The agent waits for the reply before going on."),
    timeout_s: z.int().positive().describe("Hook timeout written into the configuration, in seconds."),
  })
  .describe("A hook the adapter needs. Capabilities that depend on it name it `hook:<event>` (or `hook_hold:<event>`).");
export type RequiredHook = z.infer<typeof RequiredHookSchema>;

export const HookIdentitySchema = z
  .object({
    event: z.string().describe("Hook event name; stored as the raw record label."),
    native_id: z.string().optional().describe("The agent's own session id."),
    transcript_path: z.string().optional().describe("The agent's session record file, if the payload names it."),
    cwd: z.string().optional().describe("Working directory reported by the agent."),
    role: z.enum(["main", "subagent"]).optional().describe("From the main agent or a sub-agent (when the payload says)."),
    switch: z.boolean().optional().describe("An explicit switch to another native session (for example a session start after clearing): the only signal that rebinds the native id."),
  })
  .describe("What the bridge needs to know about a hook payload to route it.");
export type HookIdentity = z.infer<typeof HookIdentitySchema>;

export const HookTargetSchema = z
  .object({
    scope: z.enum(["launch", "user", "workspace"]).describe("For one launch only, for the user (global), or for one workspace."),
    path: z.string().optional().describe("For `user` and `workspace`: the configuration file, absolute."),
    format: z.enum(["json", "toml"]),
    needs_trust: z.boolean().optional().describe("After installing, the user must trust the hooks once inside the agent."),
  })
  .describe("Where an adapter's hooks can be delivered.");
export type HookTarget = z.infer<typeof HookTargetSchema>;

export const InstallPlanSchema = z
  .object({
    path: z.string().describe("The file to write."),
    before: z.string().optional().describe("What was read. Before writing, the product reads again and gives up if it changed."),
    after: z.string().describe("The whole file after the change."),
    changed: z.boolean().describe("False when there is nothing to do (installing twice)."),
    summary: z.array(z.string()).describe("The changes in words, for the product's consent screen."),
  })
  .describe("A change to a configuration file, as data: the product asks the user, then writes it. Only entries carrying ABP's marker are touched.");
export type InstallPlan = z.infer<typeof InstallPlanSchema>;

/** The JSON text of a configuration file, as adapters write it: two-space indentation and a final newline. */
export function formatJsonFile(value: JsonObject): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

/**
 * Reads an existing configuration file (`undefined` when it does not exist)
 * as a JSON object. `label` names the file in the error.
 */
export function parseJsonFile(text: string | undefined, label: string): Result<JsonObject, string> {
  if (text === undefined) return ok({});
  const parsed = parseJson(text);
  if (!parsed.ok) return err(`${label} is not valid JSON: ${parsed.error}`);
  if (!isJsonObject(parsed.value)) return err(`${label} is not a JSON object`);
  return ok(parsed.value as JsonObject);
}

/** Whether a hook handler is one of ABP's command hooks (its command carries the agent header). */
export function isAbpCommandHook(handler: JsonValue, agent: string): boolean {
  return isJsonObject(handler) && handler.type === "command" && typeof handler.command === "string" && handler.command.includes(`${HOOK_AGENT_HEADER}: ${agent}`);
}

/** A plan from what was read and what to write. */
export function installPlan(path: string, before: string | undefined, after: string, summary: readonly string[]): InstallPlan {
  return {
    path,
    ...(before === undefined ? {} : { before }),
    after,
    changed: before !== after,
    summary: before === after ? [] : [...summary],
  };
}

export const HookDecisionSchema = z
  .discriminatedUnion("kind", [
    z.object({ kind: z.literal("none") }).describe("No decision: the agent goes on as without the hook."),
    z
      .object({
        kind: z.literal("allow"),
        answers: z.array(z.object({ question: z.string(), options: z.array(z.string()).optional(), text: z.string().optional() })).optional(),
        updated_input: JsonValueSchema.optional().describe("Edited tool parameters (`interaction.edit_input@1`)."),
      })
      .describe("Allow; with answers for questions."),
    z.object({ kind: z.literal("deny"), reason: z.string().optional() }).describe("Deny."),
  ])
  .describe("The bridge's decision on a held hook, before the adapter writes it the agent's way.");
export type HookDecision = z.infer<typeof HookDecisionSchema>;

/** A hook request the bridge holds open, waiting for a remote answer. */
export interface HeldHook {
  /** The product's id of the request (`hook_http.hook_id`). */
  readonly id: string;
  readonly identity: HookIdentity;
  /** The original payload (a question's reply needs the original questions). */
  readonly payload: JsonValue;
  /** The interaction it shows up as. */
  readonly interaction?: string;
}

/** A reply to a hook request. Default: status 200, empty body (no decision). */
export interface HookReply {
  readonly status: number;
  readonly body?: JsonValue;
}

/** Ownership of product-installed command handlers and, for named-set formats, the entire named set. */
export interface HookCommandOwner {
  readonly ownsCommand: (command: string) => boolean;
  readonly groupName: string;
}

export interface ProductHookCommand extends HookCommandOwner {
  readonly command: string;
}

/** Only command handlers can be owned by a product command predicate. */
export function isProductHook(handler: JsonValue, owner?: HookCommandOwner): boolean {
  return owner !== undefined && isJsonObject(handler) && handler.type === "command" && typeof handler.command === "string" && owner.ownsCommand(handler.command);
}

/**
 * Hooks as a raw source (terminal form). The adapter owns everything
 * agent-specific: which hooks are needed, where they can go, the complete
 * configuration, install and uninstall plans for configuration files, how
 * to read a payload, and how to write the bridge's decisions.
 */
export interface HookSource {
  /** Optional per-handler trust for an installed product relay. The caller edits only these TOML fields. */
  tomlTrust?(
    path: string,
    installed: JsonObject,
    matches: (command: string) => boolean,
    sha256: (text: string) => string,
  ): {
    path: string;
    entries: { table: string[]; field: string; value: string }[];
  };
  /** Hooks the adapter needs, in configuration order. */
  readonly required: readonly RequiredHook[];
  /** Where the hooks can be delivered, preferred first. */
  targets(env: Env): readonly HookTarget[];
  /** The complete native hook configuration; a per-launch configuration may name the ABP session directly. */
  config(endpoint: HookEndpoint, options?: { readonly abp_session?: string }): JsonObject;
  /**
   * A plan that adds or updates this adapter's hooks in a configuration file
   * (`existing` is its text, `undefined` when it does not exist). The user's
   * entries are kept; installing twice changes nothing; never an `http`
   * entry in files of agents that only run commands.
   */
  install(existing: string | undefined, delivery: HookEndpoint | ProductHookCommand, target: HookTarget): Result<InstallPlan, string>;
  /** A plan that removes this adapter's hooks. */
  uninstall(existing: string, target: HookTarget, owner?: HookCommandOwner): Result<InstallPlan, string>;
  /** Arguments that deliver the configuration for one launch (when a `launch` target exists). */
  launchArgs?(endpoint: HookEndpoint, options: { readonly abp_session: string; readonly native_session?: string }): Result<string[], string>;
  /** Reads the event, native id and transcript path from a payload. */
  identify(payload: JsonValue): HookIdentity | undefined;
  /** Writes the bridge's decision on a held hook the agent's way; sees the original payload. Default: 200, empty body for `none`. */
  reply?(hook: HeldHook, decision: HookDecision): HookReply;
  /** Reply to a hook the bridge does not hold, when the default (200, empty body) is not right. */
  observeReply?(identity: HookIdentity, payload: JsonValue): HookReply | undefined;
  /**
   * How long the bridge may hold this hook waiting for a remote answer;
   * `undefined` means never hold it (sub-agents, plan approval, hooks that
   * would hide the local dialog). Must stay below the hook's timeout.
   */
  holdBudgetMs?(hook: HeldHook): number | undefined;
}

/** Options of {@link forwardCommand}. */
export interface ForwardCommandOptions {
  /** Agent id, sent as `X-ABP-Agent`. */
  readonly agent: string;
  /** The endpoint file named in the command (see {@link HookEndpoint.file}); must not contain `'` or `"`. */
  readonly endpointFile: string;
  /** The hook's own timeout; the command gives up a second earlier (at least 1 s). */
  readonly timeoutS: number;
  /**
   * Whether the bridge's reply matters. Observe-only hooks print nothing,
   * ever (some agents feed hook output to the model, or treat any output as
   * a decision). Deciding hooks print the reply body only on a 2xx answer.
   */
  readonly decides: boolean;
}

/**
 * The forwarding command for agents that only run command hooks. It reads
 * the endpoint from `ABP_HOOK_URL` and `ABP_HOOK_TOKEN`, else from the
 * endpoint file, and does nothing when neither is there; sends the payload
 * from stdin with the token, agent and `ABP_SESSION_ID` headers; and always
 * exits 0. The text holds no URL, token or port, so it stays byte for byte
 * the same across installs (agents that remember trust by the command's
 * hash do not ask again).
 */
export function forwardCommand(options: ForwardCommandOptions): string {
  if (/['"\\`\n]/.test(options.endpointFile)) throw new TypeError("endpoint file path must not contain quotes, backticks, backslashes or newlines");
  if (!AGENT_ID_RE.test(options.agent)) throw new TypeError("agent id must be lowercase letters, digits and '-'");
  const timeout = Math.max(1, Math.floor(options.timeoutS) - 1);
  const output = options.decides ? "2>/dev/null" : ">/dev/null 2>&1";
  const script = [
    `u="\${${HOOK_URL_ENV}:-}"`,
    `t="\${${HOOK_TOKEN_ENV}:-}"`,
    `f="${options.endpointFile}"`,
    `if [ -z "$u" ] && [ -r "$f" ]; then u=$(sed -n 1p "$f"); t=$(sed -n 2p "$f"); fi`,
    `[ -n "$u" ] || exit 0`,
    `curl -sf -m ${timeout} -H "${HOOK_TOKEN_HEADER}: $t" -H "${HOOK_AGENT_HEADER}: ${options.agent}" -H "${HOOK_SESSION_HEADER}: \${ABP_SESSION_ID:-}" -H "Content-Type: application/json" --data-binary @- "$u" ${output}`,
    "exit 0",
  ].join("; ");
  return `sh -c '${script}'`;
}
