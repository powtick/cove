// Pure install plans for JSON hook files. Preserve user entries, their order and unchanged source text.
import { err, isJsonObject, type JsonObject, type JsonValue, jsonEqual, ok, type Result } from "@agent-bridge/protocol";
import { editHookJson, type HookJsonFields, hookJsonFields } from "./hook-json.js";
import { formatJsonFile, type HookTarget, type InstallPlan, installPlan, parseJsonFile } from "./hooks.js";

export type { HookJsonFields, HookJsonPath } from "./hook-json.js";

type ValidateFile = (config: JsonObject, fields: HookJsonFields) => string | undefined;

export function planHookFile(existing: string | undefined, target: HookTarget, edit: (config: JsonObject) => Result<JsonObject, string>, validate?: ValidateFile): Result<InstallPlan, string> {
  if (target.path === undefined) return err("hook configuration needs a file target");
  const parsed = parseJsonFile(existing, target.path);
  if (!parsed.ok) return parsed;
  if (existing !== undefined && validate) {
    const reason = validate(parsed.value, hookJsonFields(existing));
    if (reason !== undefined) return err(reason);
  }
  const next = edit(parsed.value);
  if (!next.ok) return next;
  const after = existing === undefined ? formatJsonFile(next.value) : editHookJson(existing, parsed.value, next.value);
  if (after !== existing) {
    const verified = parseJsonFile(after, target.path);
    if (!verified.ok) return verified;
    if (!jsonEqual(verified.value, next.value)) return err("rendered hook configuration differs from its plan");
    const reason = validate?.(verified.value, hookJsonFields(after));
    if (reason !== undefined) return err(reason);
  }
  return ok(installPlan(target.path, existing, after, ["update installed hooks", ...(target.needs_trust ? ["review updated hooks in the agent"] : [])]));
}

function stripGroup(group: JsonValue, owns: (handler: JsonValue) => boolean): JsonValue[] {
  if (!isJsonObject(group) || !Array.isArray(group.hooks)) return [group];
  const handlers = group.hooks.filter((h) => !owns(h));
  if (handlers.length === group.hooks.length) return [group];
  return handlers.length ? [{ ...group, hooks: handlers }] : [];
}

/** Strip owned handlers and add this version's definitions in their configured order. */
export function editHookGroups(config: JsonObject, owns: (handler: JsonValue) => boolean, additions: ReadonlyMap<string, JsonObject>): Result<JsonObject, string> {
  if (config.hooks !== undefined && !isJsonObject(config.hooks)) return err("hooks must be an object");
  const previous = config.hooks ?? {};
  const events: [string, JsonValue][] = [];
  for (const event of new Set([...Object.keys(previous), ...additions.keys()])) {
    const groups = Object.hasOwn(previous, event) ? previous[event]! : [];
    if (!Array.isArray(groups)) {
      events.push([event, groups]);
      continue;
    }
    const kept = groups.flatMap((group) => stripGroup(group, owns));
    const add = additions.get(event);
    if (add !== undefined) kept.push({ hooks: [add] });
    if (kept.length || !groups.length) events.push([event, kept]);
  }
  const next = { ...config };
  if (events.length || (config.hooks !== undefined && !Object.keys(previous).length)) next.hooks = Object.fromEntries(events);
  else delete next.hooks;
  return ok(next);
}
