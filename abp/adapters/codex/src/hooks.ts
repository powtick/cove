/**
 * Codex hook configuration.
 *
 * The adapter installs command hooks in `$CODEX_HOME/hooks.json` (one bad
 * entry voids the whole file; there is no `http` type), and runs a hook
 * only after its exact definition is trusted. The
 * hooks are installed globally, with the user's consent, as byte-stable
 * forwarding commands (`forwardCommand`): no URL, token or port in the
 * text; the endpoint comes from `ABP_HOOK_URL`/`ABP_HOOK_TOKEN` or the
 * endpoint file. Codex must be started with `--no-daemon`, or the hooks run
 * in a shared server without the launch's `ABP_SESSION_ID`.
 */
import {
  editHookGroups,
  forwardCommand,
  type HookCommandOwner,
  type HookSource,
  type HookTarget,
  isAbpCommandHook,
  isProductHook,
  planHookFile,
  type RequiredHook,
  underHome,
} from "@agent-bridge/adapter";
import { isJsonObject, type JsonObject, type JsonValue, jsonEqual } from "@agent-bridge/protocol";

import { validateHookConfig } from "./hook-config.js";
import { threadOf } from "./records.js";

/** Agent id. */
export const AGENT_ID = "codex";

/** Codex clamps the timeout of `SessionEnd` and `Interrupt` hooks to 3 seconds. */
const SHORT_TIMEOUT_S = 3;

export const REQUIRED_HOOKS: readonly RequiredHook[] = [
  { event: "SessionStart", purpose: "Learn the session id and record file (also after a rewind, `/clear`, a resume or a fork).", blocking: false, timeout_s: 5 },
  { event: "UserPromptSubmit", purpose: "A turn starts, or text typed while the agent works joins it.", blocking: false, timeout_s: 5 },
  { event: "PreToolUse", purpose: "A nested tool call starts (its id, tool and input).", blocking: false, timeout_s: 5 },
  { event: "PermissionRequest", purpose: "A permission request (observed only: it runs before the dialog, so holding it would hide the dialog).", blocking: false, timeout_s: 5 },
  { event: "PostToolUse", purpose: "A nested tool call finished, with its result.", blocking: false, timeout_s: 5 },
  { event: "Stop", purpose: "The turn ended.", blocking: false, timeout_s: 5 },
  { event: "Interrupt", purpose: "The turn was interrupted (also by Esc on an approval).", blocking: false, timeout_s: SHORT_TIMEOUT_S },
  { event: "PreCompact", purpose: "Compaction starts (manual or automatic).", blocking: false, timeout_s: 5 },
  { event: "PostCompact", purpose: "Compaction finished.", blocking: false, timeout_s: 5 },
  { event: "SubagentStart", purpose: "A sub-agent started: its id and record file.", blocking: false, timeout_s: 5 },
  { event: "SubagentStop", purpose: "A sub-agent finished.", blocking: false, timeout_s: 5 },
  { event: "SessionEnd", purpose: "The session ended (exit, rewind, `/clear`).", blocking: false, timeout_s: SHORT_TIMEOUT_S },
];

/** Codex's home: `CODEX_HOME` when the product passes it as the `codex_home` fact, else `~/.codex`. */
export function codexHome(home: string, facts?: Readonly<Record<string, string>>): string {
  return facts?.codex_home ?? underHome(home, ".codex");
}

/** The endpoint file named in the forwarding commands (the shell expands `CODEX_HOME` when the hook runs). */
// biome-ignore lint/suspicious/noTemplateCurlyInString: a shell parameter expansion, expanded when the hook command runs
const ENDPOINT_FILE = "${CODEX_HOME:-$HOME/.codex}/abp-hook-endpoint";

function command(h: RequiredHook): string {
  return forwardCommand({ agent: AGENT_ID, endpointFile: ENDPOINT_FILE, timeoutS: h.timeout_s, decides: false });
}

/** Whether a hook handler is one of ABP's (its command carries the agent header). */
export function isAbpHook(handler: JsonValue): boolean {
  return isAbpCommandHook(handler, AGENT_ID);
}

function entries(custom?: string): Map<string, JsonObject> {
  return new Map(REQUIRED_HOOKS.map((h) => [h.event, { type: "command", command: custom ?? command(h), timeout: h.timeout_s }]));
}

const events = new Set(REQUIRED_HOOKS.map((h) => h.event));

function plan(existing: string | undefined, target: HookTarget, additions: ReadonlyMap<string, JsonObject>, owner?: HookCommandOwner) {
  return planHookFile(
    existing,
    target,
    (config) => editHookGroups(config, (h) => isAbpHook(h) || isProductHook(h, owner), additions),
    (config, fields) => validateHookConfig(config, events, fields),
  );
}

export const hooks: HookSource = {
  required: REQUIRED_HOOKS,
  tomlTrust(path, installed, matches, sha256) {
    const definitions = isJsonObject(installed.hooks) ? installed.hooks : {};
    const entries = REQUIRED_HOOKS.flatMap(({ event, timeout_s: timeout }) => {
      const groups = definitions[event];
      if (!Array.isArray(groups)) return [];
      const name = event.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`).slice(1);
      return groups.flatMap((group, index) => {
        if (!isJsonObject(group) || !Array.isArray(group.hooks)) return [];
        const handler = group.hooks[0];
        if (!isJsonObject(handler) || typeof handler.command !== "string" || !matches(handler.command)) return [];
        const command = handler.command;
        if (!jsonEqual(group, { hooks: [{ type: "command", command, timeout }] })) return [];
        // Native identity is sorted JSON after defaults are applied. The slot belongs to the key, not the digest.
        const identity = JSON.stringify({ event_name: name, hooks: [{ async: false, command, timeout, type: "command" }] });
        return [{ table: ["hooks", "state", `${path}:${name}:${index}:0`], field: "trusted_hash", value: `sha256:${sha256(identity)}` }];
      });
    });
    const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
    return { path: `${path.slice(0, cut + 1)}config.toml`, entries };
  },
  targets: (env) => [{ scope: "user", path: `${codexHome(env.facts?.home ?? "/path/to/user", env.facts)}/hooks.json`, format: "json", needs_trust: true }],
  config: () => ({ hooks: Object.fromEntries([...entries()].map(([event, handler]) => [event, [{ hooks: [handler] }]])) }),
  install(existing, delivery, target) {
    const custom = "command" in delivery ? delivery : undefined;
    return plan(existing, target, entries(custom?.command), custom);
  },
  uninstall(existing, target, owner) {
    return plan(existing, target, new Map(), owner);
  },
  identify(payload) {
    if (!isJsonObject(payload) || typeof payload.hook_event_name !== "string") return undefined;
    const event = payload.hook_event_name;
    const session = typeof payload.session_id === "string" ? payload.session_id : undefined;
    const path = typeof payload.transcript_path === "string" ? payload.transcript_path : undefined;
    // A sub-agent's hooks (and a review's) name the main session but their own record file: another thread.
    const thread = path === undefined ? undefined : threadOf(path);
    const other = session !== undefined && thread !== undefined && thread !== session;
    const subagent = event === "SubagentStart" || event === "SubagentStop" || typeof payload.agent_id === "string" || other;
    return {
      event,
      ...(session === undefined ? {} : { native_id: session }),
      ...(path === undefined ? {} : { transcript_path: path }),
      ...(typeof payload.cwd === "string" ? { cwd: payload.cwd } : {}),
      ...(subagent ? { role: "subagent" as const } : {}),
      ...(event === "SessionStart" && (payload.source === "clear" || payload.source === "resume") ? { switch: true } : {}),
    };
  },
};
