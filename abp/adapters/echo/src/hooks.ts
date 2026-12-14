import {
  formatJsonFile,
  type HeldHook,
  HOOK_AGENT_HEADER,
  HOOK_SESSION_HEADER,
  HOOK_TOKEN_HEADER,
  type HookDecision,
  type HookEndpoint,
  type HookReply,
  type HookSource,
  type HookTarget,
  installPlan,
  parseJsonFile,
  type RequiredHook,
  underHome,
} from "@agent-bridge/adapter";
import { err, isJsonObject, type JsonObject, type JsonValue, ok } from "@agent-bridge/protocol";

const AGENT = "echo";

/** Hooks echo calls. */
export const REQUIRED_HOOKS: readonly RequiredHook[] = [
  { event: "SessionStart", purpose: "Learn the session record file.", blocking: false, timeout_s: 5 },
  { event: "UserPromptSubmit", purpose: "A turn starts.", blocking: false, timeout_s: 5 },
  { event: "PermissionRequest", purpose: "A permission request; held for a remote answer.", blocking: true, timeout_s: 60 },
  { event: "Stop", purpose: "The turn ended.", blocking: false, timeout_s: 5 },
  { event: "SessionEnd", purpose: "The session ended.", blocking: false, timeout_s: 2 },
];

/** How long echo's permission hook may be held (below its 60 s timeout). */
export const HOLD_BUDGET_MS = 50_000;

/** Echo's configuration: `{ "hooks": [ { "event", "url", "headers" } ] }` plus the user's own keys. */
function entry(event: string, endpoint: HookEndpoint, session?: string): JsonObject {
  return {
    event,
    url: endpoint.url,
    headers: { [HOOK_TOKEN_HEADER]: endpoint.token, [HOOK_AGENT_HEADER]: AGENT, ...(session === undefined ? {} : { [HOOK_SESSION_HEADER]: session }) },
  };
}

const ours = (hook: JsonValue) => isJsonObject(hook) && isJsonObject(hook.headers) && hook.headers[HOOK_AGENT_HEADER] === AGENT;

export const hooks: HookSource = {
  required: REQUIRED_HOOKS,
  targets: (env) => [
    { scope: "launch", format: "json" },
    { scope: "user", path: underHome(env.facts?.home ?? "/path/to/user", ".echo/hooks.json"), format: "json" },
  ],
  config: (endpoint, options) => ({ hooks: REQUIRED_HOOKS.map((h) => entry(h.event, endpoint, options?.abp_session)) }),
  install(existing, endpoint, target: HookTarget) {
    if ("command" in endpoint) return err("echo takes HTTP hooks only");
    if (target.scope === "launch" || target.path === undefined) return err("launch configuration is passed with launchArgs");
    const parsed = parseJsonFile(existing, "hooks.json");
    if (!parsed.ok) return parsed;
    const own = Array.isArray(parsed.value.hooks) ? parsed.value.hooks.filter((h) => !ours(h)) : [];
    const after = formatJsonFile({ ...parsed.value, hooks: [...own, ...REQUIRED_HOOKS.map((h) => entry(h.event, endpoint))] });
    return ok(installPlan(target.path, existing, after, [`add echo's ${REQUIRED_HOOKS.length} hooks`]));
  },
  uninstall(existing, target) {
    if (target.path === undefined) return err("no file");
    const parsed = parseJsonFile(existing, "hooks.json");
    if (!parsed.ok) return parsed;
    if (!Array.isArray(parsed.value.hooks) || !parsed.value.hooks.some(ours)) return ok(installPlan(target.path, existing, existing, []));
    const left = parsed.value.hooks.filter((h) => !ours(h));
    const { hooks: _ours, ...rest } = parsed.value;
    return ok(installPlan(target.path, existing, formatJsonFile(left.length > 0 ? { ...rest, hooks: left } : rest), ["remove echo's hooks"]));
  },
  launchArgs: (endpoint, { abp_session, native_session }) =>
    ok(["--hooks", JSON.stringify({ hooks: REQUIRED_HOOKS.map((h) => entry(h.event, endpoint, abp_session)) }), "--session", native_session ?? abp_session]),
  identify(payload) {
    if (!isJsonObject(payload) || typeof payload.event !== "string") return undefined;
    return {
      event: payload.event,
      ...(typeof payload.session_id === "string" ? { native_id: payload.session_id } : {}),
      ...(typeof payload.transcript_path === "string" ? { transcript_path: payload.transcript_path } : {}),
      ...(payload.event === "SessionStart" && (payload.source === "clear" || payload.source === "resume") ? { switch: true } : {}),
      ...(payload.subagent === true ? { role: "subagent" as const } : {}),
    };
  },
  reply(_hook: HeldHook, decision: HookDecision): HookReply {
    if (decision.kind === "none") return { status: 200 };
    return {
      status: 200,
      body: {
        decision: decision.kind,
        ...(decision.kind === "deny" && decision.reason !== undefined ? { reason: decision.reason } : {}),
        ...(decision.kind === "allow" && decision.updated_input !== undefined ? { input: decision.updated_input } : {}),
      },
    };
  },
  holdBudgetMs: (hook) => (hook.identity.event === "PermissionRequest" && hook.identity.role !== "subagent" ? HOLD_BUDGET_MS : undefined),
};
