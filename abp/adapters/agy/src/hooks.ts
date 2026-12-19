/**
 * agy hook configuration.
 *
 * agy runs only command hooks, from `~/.gemini/config/hooks.json` (global)
 * or `<workspace>/.agents/hooks.json`, and runs every source's hooks. It
 * has six events: `SessionStart`, `PreInvocation`, `PreToolUse`,
 * `PostToolUse`, `PostInvocation` and `Stop`; there is no permission hook.
 * `--settings` cannot carry hooks, so they are installed into a file.
 *
 * The file's top level names hook sets; ABP's set is `abp`. Tool events
 * take `[{ matcher, hooks: [handler] }]`, the other events `[handler]`
 * (a tool event written flat is accepted and never runs). One `http`
 * handler anywhere makes agy ignore the whole file, so every handler is a
 * byte-stable forwarding command (`forwardCommand`): no URL, token or port
 * in the text; the endpoint comes from `ABP_HOOK_URL`/`ABP_HOOK_TOKEN` or the
 * endpoint file next to the global hooks file.
 *
 * `PreToolUse` decides: any JSON it prints is a decision (`{}` denies the
 * tool call), and a failing, slow or non-zero hook fails the tool call. The
 * forwarding command always exits 0 and prints nothing unless the bridge
 * answers with a body.
 */
import { forwardCommand, type HookCommandOwner, type HookSource, type HookTarget, isAbpCommandHook, isProductHook, joinPath, planHookFile, type RequiredHook, underHome } from "@agent-bridge/adapter";
import { err, isJsonObject, type JsonObject, type JsonValue, ok, type Result } from "@agent-bridge/protocol";

/** Agent id; also the value of the marker header. */
export const AGENT_ID = "agy";

/** The name of ABP's hook set at the top level of a hooks file. */
export const HOOK_SET = "abp";

/** agy's default hook timeout is 30 s; a hook that runs out fails the tool call, so the forwarding command gives up a second earlier. */
const TIMEOUT_S = 30;

export const REQUIRED_HOOKS: readonly RequiredHook[] = [
  { event: "SessionStart", purpose: "Learn the session id and record file (first message of a new session only).", blocking: false, timeout_s: TIMEOUT_S },
  { event: "PreInvocation", purpose: "A model call starts, with the last user input.", blocking: false, timeout_s: TIMEOUT_S },
  { event: "PreToolUse", purpose: "A tool call is about to run (agy waits; no output means no decision).", blocking: true, timeout_s: TIMEOUT_S },
  { event: "PostToolUse", purpose: "A tool call finished.", blocking: false, timeout_s: TIMEOUT_S },
  { event: "PostInvocation", purpose: "A model call ended.", blocking: false, timeout_s: TIMEOUT_S },
  { event: "Stop", purpose: "The turn ended (not after an interruption).", blocking: false, timeout_s: TIMEOUT_S },
];

/** Events whose entries take a matcher. */
const TOOL_EVENTS = new Set(["PreToolUse", "PostToolUse"]);

/** agy's home: `~/.gemini`. */
export function geminiDir(home: string): string {
  return underHome(home, ".gemini");
}

/** The endpoint file named in the forwarding commands (the shell expands `HOME` when the hook runs). */
const ENDPOINT_FILE = "$HOME/.gemini/config/abp-hook-endpoint";

function handler(h: RequiredHook, custom?: string): JsonObject {
  return { type: "command", command: custom ?? forwardCommand({ agent: AGENT_ID, endpointFile: ENDPOINT_FILE, timeoutS: h.timeout_s, decides: h.blocking }), timeout: h.timeout_s };
}

/** ABP's hook set: one handler per event, tool events under a matcher for every tool. */
export function hookSet(custom?: string): JsonObject {
  const set: JsonObject = {};
  for (const h of REQUIRED_HOOKS) set[h.event] = TOOL_EVENTS.has(h.event) ? [{ matcher: "*", hooks: [handler(h, custom)] }] : [handler(h, custom)];
  return set;
}

/** Whether a hook handler is one of ABP's (its command carries the agent header). */
export function isAbpHook(value: JsonValue): boolean {
  return isAbpCommandHook(value, AGENT_ID);
}

/** Removes ABP's handlers from every hook set; sets and events left empty by the removal go too. */
function editSets(config: JsonObject, owner: HookCommandOwner | undefined, groupName?: string, addition?: JsonObject): Result<JsonObject, string> {
  const kept: JsonObject = { ...config };
  const ours = (h: JsonValue) => isAbpHook(h) || isProductHook(h, owner);
  for (const [setName, set] of Object.entries(config)) {
    if (owner?.groupName === setName) {
      if (addition === undefined) delete kept[setName];
      continue;
    }
    if (!isJsonObject(set)) return err(`hook set ${setName} must be an object`);
    let removed = false;
    const events: JsonObject = { ...set };
    for (const [event, entries] of Object.entries(set)) {
      if (!Array.isArray(entries)) {
        return err(`${setName}.${event} must be a list`);
      }
      const left = entries.flatMap((entry): JsonValue[] => {
        if (ours(entry)) {
          removed = true;
          return [];
        }
        if (isJsonObject(entry) && Array.isArray(entry.hooks)) {
          const handlers = entry.hooks.filter((h) => !ours(h));
          if (handlers.length === entry.hooks.length) return [entry];
          removed = true;
          return handlers.length === 0 ? [] : [{ ...entry, hooks: handlers }];
        }
        return [entry];
      });
      for (const entry of left) {
        const handlers = isJsonObject(entry) && Array.isArray(entry.hooks) ? entry.hooks : [entry];
        if (handlers.some((h) => !isJsonObject(h) || h.type !== "command" || typeof h.command !== "string" || !h.command.trim())) return err(`${setName}.${event} requires command handlers`);
      }
      if (left.length > 0 || entries.length === 0) events[event] = left;
      else delete events[event];
    }
    if (!removed || Object.keys(events).length > 0) kept[setName] = events;
    else delete kept[setName];
  }
  if (groupName !== undefined && addition !== undefined) kept[groupName] = addition;
  return ok(kept);
}

/** Where agy's hooks go: the user's global file, or a workspace file when the product names the workspace (`cwd` fact). */
function targets(env: { readonly facts?: Readonly<Record<string, string>> }): HookTarget[] {
  const home = env.facts?.home ?? "/path/to/user";
  const out: HookTarget[] = [{ scope: "user", path: joinPath(geminiDir(home), "config", "hooks.json"), format: "json" }];
  const cwd = env.facts?.cwd;
  if (cwd !== undefined) out.push({ scope: "workspace", path: joinPath(cwd, ".agents", "hooks.json"), format: "json" });
  return out;
}

export const hooks: HookSource = {
  required: REQUIRED_HOOKS,
  targets,
  config: () => ({ [HOOK_SET]: hookSet() }),
  install(existing, delivery, target) {
    const owner = "command" in delivery ? delivery : undefined;
    if (owner !== undefined && !owner.command.trim()) return err("empty hook command");
    return planHookFile(existing, target, (config) => editSets(config, owner, owner?.groupName ?? HOOK_SET, hookSet(owner?.command)));
  },
  uninstall(existing, target, owner) {
    return planHookFile(existing, target, (config) => editSets(config, owner));
  },
  identify(payload) {
    if (!isJsonObject(payload) || typeof payload.hookEventName !== "string") return undefined;
    const event = payload.hookEventName;
    // A sub-agent is a conversation of its own that no user typed into: its hooks carry no user input.
    const subagent = payload.lastUserInput === "";
    // The conversation can change inside the process (`/clear`, `/fork`, `/resume`); only a session start (`/clear`) says
    // so, so the first model call of a turn (`invocationNum` 0) counts too: a turn in another conversation moves the session.
    const turnStart = event === "SessionStart" || (event === "PreInvocation" && payload.invocationNum === 0);
    return {
      event,
      ...(typeof payload.conversationId === "string" ? { native_id: payload.conversationId } : {}),
      ...(typeof payload.transcriptPath === "string" ? { transcript_path: payload.transcriptPath } : {}),
      ...(typeof payload.cwd === "string" ? { cwd: payload.cwd } : {}),
      role: subagent ? "subagent" : "main",
      ...(turnStart && !subagent ? { switch: true } : {}),
    };
  },
};
