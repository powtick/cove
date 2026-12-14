// Native hooks.json deserialization. Codex ignores unknown event names and handler metadata,
// but one unrecognized root field or a wrongly typed known field invalidates the entire source.
import type { HookJsonFields, HookJsonPath } from "@agent-bridge/adapter";
import { isJsonObject, type JsonObject, type JsonValue } from "@agent-bridge/protocol";

const COMMON_FIELDS = ["type", "timeout", "additionalContextLimit", "statusMessage", "onFailure"];
const COMMAND_FIELDS = [...COMMON_FIELDS, "command", "commandWindows", "command_windows", "async"];
const MCP_FIELDS = [...COMMON_FIELDS, "server", "tool", "input"];

function repeated(fields: HookJsonFields, path: HookJsonPath, object: JsonObject, known: Iterable<string>): string | undefined {
  for (const key of known) {
    if (Object.hasOwn(object, key) && fields([...path, key]).length > 1) return `duplicate hook field: ${[...path, key].join(".")}`;
  }
  return undefined;
}

// Timeouts also enter Codex's signed TOML hook identity. Context limits are native unsigned integers.
function validInteger(raw: string, key: string): boolean {
  if (raw === "-0") return true;
  if (raw.length > 20 || !/^\d+$/.test(raw)) return false;
  return BigInt(raw) <= (key === "timeout" ? 0x7fff_ffff_ffff_ffffn : 0xffff_ffff_ffff_ffffn);
}

function validFailure(value: JsonValue): boolean {
  if (value === "continue" || value === "block") return true;
  if (!isJsonObject(value)) return false;
  const keys = Object.keys(value);
  if (keys.length !== 1) return false;
  const key = keys[0]!;
  return (key === "continue" || key === "block") && (value[key] === null || (isJsonObject(value[key]) && Object.keys(value[key]).length === 0));
}

function representable(value: JsonValue): boolean {
  if (value === null) return false;
  if (Array.isArray(value)) return value.every(representable);
  if (isJsonObject(value)) return Object.values(value).every(representable);
  return true;
}

function validateHandler(h: JsonValue, fields: HookJsonFields, path: HookJsonPath): string | undefined {
  if (!isJsonObject(h)) return "expected a hook handler";
  const keys = h.type === "mcp_tool" ? MCP_FIELDS : h.type === "command" ? COMMAND_FIELDS : ["type"];
  const duplicate = repeated(fields, path, h, keys);
  if (duplicate) return duplicate;
  if (h.type === "prompt" || h.type === "agent") return undefined;
  if (h.type === "mcp_tool") {
    if (typeof h.server !== "string" || typeof h.tool !== "string") return "mcp_tool requires server and tool strings";
    if (h.input !== undefined && (!isJsonObject(h.input) || !representable(h.input))) return "MCP input must be an object of TOML-representable values";
  } else if (h.type === "command") {
    if (typeof h.command !== "string") return "command must be a string";
    if (h.async !== undefined && typeof h.async !== "boolean") return "async must be boolean";
    if (h.commandWindows !== undefined && h.command_windows !== undefined) return "commandWindows is specified twice";
    for (const key of ["commandWindows", "command_windows"]) if (h[key] != null && typeof h[key] !== "string") return `${key} must be a string`;
  } else return "unknown hook handler type";
  for (const key of ["timeout", "additionalContextLimit"]) {
    if (h[key] != null && !validInteger(fields([...path, key])[0] ?? "", key)) return `${key} must be an in-range integer literal`;
  }
  if (h.statusMessage != null && typeof h.statusMessage !== "string") return "statusMessage must be a string";
  if (h.onFailure != null && !validFailure(h.onFailure)) return "onFailure must select continue or block";
  if (isJsonObject(h.onFailure)) return repeated(fields, [...path, "onFailure"], h.onFailure, ["continue", "block"]);
  return undefined;
}

export function validateHookConfig(config: JsonObject, events: ReadonlySet<string>, fields: HookJsonFields): string | undefined {
  const extra = Object.keys(config).find((k) => k !== "description" && k !== "hooks");
  if (extra !== undefined) return `unknown top-level hook field: ${extra}`;
  const duplicate = repeated(fields, [], config, ["description", "hooks"]);
  if (duplicate) return duplicate;
  if (config.description != null && typeof config.description !== "string") return "description must be a string";
  if (config.hooks === undefined) return undefined;
  if (!isJsonObject(config.hooks)) return "hooks must be an object";
  const repeatedEvent = repeated(fields, ["hooks"], config.hooks, events);
  if (repeatedEvent) return repeatedEvent;
  for (const [event, groups] of Object.entries(config.hooks)) {
    if (!events.has(event)) continue;
    if (!Array.isArray(groups)) return `hooks.${event} must be a list`;
    for (const [index, group] of groups.entries()) {
      if (!isJsonObject(group)) return `hooks.${event} requires matcher groups`;
      const path = ["hooks", event, index];
      const repeatedGroupField = repeated(fields, path, group, ["matcher", "hooks"]);
      if (repeatedGroupField) return repeatedGroupField;
      if (group.matcher != null && typeof group.matcher !== "string") return `hooks.${event}: matcher must be a string`;
      if (group.hooks === undefined) continue;
      if (!Array.isArray(group.hooks)) return `hooks.${event}: hooks must be a list`;
      for (const [i, handler] of group.hooks.entries()) {
        const reason = validateHandler(handler, fields, [...path, "hooks", i]);
        if (reason !== undefined) return `hooks.${event}: ${reason}`;
      }
    }
  }
  return undefined;
}
