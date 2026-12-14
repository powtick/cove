// Global command hooks for Claude Code, their payloads and permission decisions.
import {
  editHookGroups,
  forwardCommand,
  type HeldHook,
  HOOK_AGENT_HEADER,
  type HookDecision,
  type HookIdentity,
  type HookReply,
  type HookSource,
  isAbpCommandHook,
  isProductHook,
  optionId,
  planHookFile,
  type RequiredHook,
  underHome,
} from "@agent-bridge/adapter";
import { err, isJsonObject, type JsonObject, type JsonValue } from "@agent-bridge/protocol";

/** Agent id; also the value of the marker header. */
export const AGENT_ID = "claude-code";

/** Seconds Claude Code waits for an observation hook. The bridge answers at once; this only bounds a stalled product. */
const OBSERVE_TIMEOUT_S = 5;
/** `SessionEnd` hooks share a budget of about 1.5 s, so this one is short. */
const SESSION_END_TIMEOUT_S = 1;
/** Seconds Claude Code waits for the `PermissionRequest` hook: the bridge may hold it for a remote answer. */
export const PERMISSION_TIMEOUT_S = 600;
/** How long the bridge may hold a `PermissionRequest` hook: below its timeout, so the reply always arrives in time. */
export const HOLD_BUDGET_MS = 570_000;

/** Hooks the adapter needs, in configuration order. */
export const REQUIRED_HOOKS: readonly RequiredHook[] = [
  { event: "SessionStart", purpose: "Learn the session id and record file of a new, resumed, cleared or forked session.", blocking: false, timeout_s: OBSERVE_TIMEOUT_S },
  { event: "UserPromptSubmit", purpose: "A turn starts, with the prompt as submitted (or text typed while the agent works).", blocking: false, timeout_s: OBSERVE_TIMEOUT_S },
  { event: "PreToolUse", purpose: "A tool call starts (its id, tool and input), before its record line is written.", blocking: false, timeout_s: OBSERVE_TIMEOUT_S },
  { event: "PermissionRequest", purpose: "A permission, question or plan dialog opens (it runs alongside the dialog); held for a remote answer.", blocking: true, timeout_s: PERMISSION_TIMEOUT_S },
  { event: "PermissionDenied", purpose: "A tool call was denied without a dialog.", blocking: false, timeout_s: OBSERVE_TIMEOUT_S },
  { event: "PostToolUse", purpose: "A tool call finished, with its result.", blocking: false, timeout_s: OBSERVE_TIMEOUT_S },
  { event: "PostToolUseFailure", purpose: "A tool call failed or was interrupted.", blocking: false, timeout_s: OBSERVE_TIMEOUT_S },
  { event: "SubagentStart", purpose: "A sub-agent started (its id and type).", blocking: false, timeout_s: OBSERVE_TIMEOUT_S },
  { event: "SubagentStop", purpose: "A sub-agent finished.", blocking: false, timeout_s: OBSERVE_TIMEOUT_S },
  { event: "PreCompact", purpose: "Compaction starts (manual or automatic).", blocking: false, timeout_s: OBSERVE_TIMEOUT_S },
  { event: "PostCompact", purpose: "Compaction finished: the context is no longer known.", blocking: false, timeout_s: OBSERVE_TIMEOUT_S },
  { event: "Elicitation", purpose: "An MCP server asks for a form to be filled in.", blocking: true, timeout_s: OBSERVE_TIMEOUT_S },
  { event: "ElicitationResult", purpose: "The form was answered, declined or cancelled.", blocking: false, timeout_s: OBSERVE_TIMEOUT_S },
  { event: "Stop", purpose: "The turn ended, with the background tasks still running.", blocking: false, timeout_s: OBSERVE_TIMEOUT_S },
  { event: "StopFailure", purpose: "The turn ended with an API error.", blocking: false, timeout_s: OBSERVE_TIMEOUT_S },
  { event: "SessionEnd", purpose: "The session ended (exit, or cleared).", blocking: false, timeout_s: SESSION_END_TIMEOUT_S },
];

/** Whether a hook entry is one of ABP's. */
export function isAbpHook(hook: JsonValue): boolean {
  if (!isJsonObject(hook)) return false;
  if (hook.type === "http") return isJsonObject(hook.headers) && hook.headers[HOOK_AGENT_HEADER] === AGENT_ID;
  return isAbpCommandHook(hook, AGENT_ID);
}

/** The settings file's own hook groups, before this adapter edits them. */
function validateHookGroups(config: JsonObject): string | undefined {
  for (const [event, groups] of Object.entries(isJsonObject(config.hooks) ? config.hooks : {})) {
    if (!Array.isArray(groups)) return `hooks.${event} must be a list of groups`;
    for (const group of groups) {
      if (!isJsonObject(group) || !Array.isArray(group.hooks)) return `hooks.${event}: expected a group with a hooks list`;
      if (group.matcher !== undefined && typeof group.matcher !== "string") return `hooks.${event}: matcher must be a string`;
      if (group.hooks.some((h) => !isJsonObject(h) || typeof h.type !== "string")) return `hooks.${event}: expected a typed hook handler`;
    }
  }
  return undefined;
}

/** Reads the event name, session id, record file and directory from a hook payload. */
export function identify(payload: JsonValue): HookIdentity | undefined {
  if (!isJsonObject(payload) || typeof payload.hook_event_name !== "string" || typeof payload.session_id !== "string") return undefined;
  const identity: { event: string; native_id: string; transcript_path?: string; cwd?: string; role?: "main" | "subagent"; switch?: boolean } = {
    event: payload.hook_event_name,
    native_id: payload.session_id,
  };
  // Hooks of a sub-agent's tool calls name the main session and the sub-agent.
  if (typeof payload.agent_id === "string") identity.role = "subagent";
  // A session start after `/clear` or a resume inside the process is the explicit switch to another native session.
  if (payload.hook_event_name === "SessionStart" && (payload.source === "clear" || payload.source === "resume")) identity.switch = true;
  if (typeof payload.transcript_path === "string") identity.transcript_path = payload.transcript_path;
  if (typeof payload.cwd === "string") identity.cwd = payload.cwd;
  return identity;
}

/**
 * How long a hook may be held for a remote answer: the main agent's
 * `PermissionRequest` for a tool call or a question, which runs while its
 * dialog is on screen. Never a sub-agent's (its dialog does not show while
 * the hook is held) and never plan approval (answered on screen, where it
 * also picks the next mode).
 */
export function holdBudgetMs(hook: HeldHook): number | undefined {
  if (hook.identity.event !== "PermissionRequest" || hook.identity.role === "subagent") return undefined;
  const payload = isJsonObject(hook.payload) ? hook.payload : {};
  if (payload.tool_name === "ExitPlanMode") return undefined;
  return HOLD_BUDGET_MS;
}

/** The answers of a held question, as Claude Code takes them: `{ "<question text>": "<label>, <label>" }`. */
function questionAnswers(input: JsonObject, answers: NonNullable<Extract<HookDecision, { kind: "allow" }>["answers"]>): JsonObject {
  const out: JsonObject = {};
  const questions = Array.isArray(input.questions) ? input.questions : [];
  questions.forEach((q, index) => {
    if (!isJsonObject(q) || typeof q.question !== "string") return;
    const answer = answers.find((a) => a.question === `q${index + 1}`);
    if (!answer) return;
    const options = Array.isArray(q.options) ? q.options.filter(isJsonObject) : [];
    const labels = (answer.options ?? []).flatMap((id) => {
      const label = options.map((o) => (typeof o.label === "string" ? o.label : "")).find((l) => optionId(l) === id);
      return label === undefined ? [] : [label];
    });
    if (answer.text !== undefined && answer.text !== "") labels.push(answer.text);
    out[q.question] = labels.join(", ");
  });
  return out;
}

/**
 * Writes the bridge's decision on a held `PermissionRequest` hook:
 * `hookSpecificOutput.decision` with `behavior` allow or deny. An allow
 * carries the edited input (`updatedInput` replaces the tool's input) or,
 * for a question, the original questions with the answers; a deny carries
 * the reason as its `message`. No decision is an empty 2xx reply.
 */
export function reply(hook: HeldHook, decision: HookDecision): HookReply {
  if (decision.kind === "none") return { status: 200 };
  const payload = isJsonObject(hook.payload) ? hook.payload : {};
  const input = isJsonObject(payload.tool_input) ? payload.tool_input : {};
  let body: JsonObject;
  if (decision.kind === "deny") body = { behavior: "deny", ...(decision.reason === undefined ? {} : { message: decision.reason }) };
  else if (decision.updated_input !== undefined) body = { behavior: "allow", updatedInput: decision.updated_input };
  else if (payload.tool_name === "AskUserQuestion" && decision.answers) body = { behavior: "allow", updatedInput: { ...input, answers: questionAnswers(input, decision.answers) } };
  else body = { behavior: "allow" };
  return { status: 200, body: { hookSpecificOutput: { hookEventName: "PermissionRequest", decision: body } } };
}

function entries(custom?: string): Map<string, JsonObject> {
  return new Map(
    REQUIRED_HOOKS.map((h) => {
      const command = custom ?? forwardCommand({ agent: AGENT_ID, endpointFile: "$HOME/.claude/abp-hook-endpoint", timeoutS: h.timeout_s, decides: h.blocking });
      return [h.event, { type: "command", command, timeout: h.timeout_s }];
    }),
  );
}

export const hooks: HookSource = {
  required: REQUIRED_HOOKS,
  targets: (env) => [{ scope: "user", path: underHome(env.facts?.home ?? "/path/to/user", ".claude/settings.json"), format: "json" }],
  config: () => ({ hooks: Object.fromEntries([...entries()].map(([event, handler]) => [event, [{ hooks: [handler] }]])) }),
  install(existing, delivery, target) {
    const custom = "command" in delivery ? delivery : undefined;
    if (custom !== undefined && !custom.command.trim()) return err("empty hook command");
    return planHookFile(existing, target, (config) => editHookGroups(config, (h) => isAbpHook(h) || isProductHook(h, custom), entries(custom?.command)), validateHookGroups);
  },
  uninstall(existing, target, owner) {
    return planHookFile(existing, target, (config) => editHookGroups(config, (h) => isAbpHook(h) || isProductHook(h, owner), new Map()), validateHookGroups);
  },
  identify,
  reply,
  holdBudgetMs,
};
