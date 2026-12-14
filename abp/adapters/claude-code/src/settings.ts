import { parseJsonFile } from "@agent-bridge/adapter";
import { err, isJsonObject, type JsonObject, ok, type Result } from "@agent-bridge/protocol";

/** Merges two Claude Code `hooks` maps per event in argument order. */
function mergeHooksMap(base: JsonObject, extra: JsonObject): Result<JsonObject, string> {
  const baseObj = base.hooks;
  const extraObj = extra.hooks;
  if (baseObj !== undefined && !isJsonObject(baseObj)) return err("settings.hooks is not an object");
  if (extraObj !== undefined && !isJsonObject(extraObj)) return err("settings.hooks is not an object");
  if (!baseObj) return ok(extraObj ? { ...extraObj } : {});
  if (!extraObj) return ok({ ...baseObj });
  const merged: JsonObject = {};
  for (const event of new Set([...Object.keys(baseObj), ...Object.keys(extraObj)])) {
    const a = baseObj[event];
    const b = extraObj[event];
    if (a !== undefined && !Array.isArray(a)) return err(`settings.hooks.${event} is not a list`);
    if (b !== undefined && !Array.isArray(b)) return err(`settings.hooks.${event} is not a list`);
    merged[event] = [...(a ?? []), ...(b ?? [])];
  }
  return ok(merged);
}

/**
 * Merges two Claude Code settings objects (`extra` wins on top-level scalars):
 * `env` objects are merged by key (with `extra.env` winning on conflicts), and
 * `hooks` are merged per event in argument order.
 */
export function mergeSettings(base: JsonObject, extra: JsonObject): Result<JsonObject, string> {
  if (base.env !== undefined && !isJsonObject(base.env)) return err("settings.env is not an object");
  if (extra.env !== undefined && !isJsonObject(extra.env)) return err("settings.env is not an object");
  const merged: JsonObject = { ...base, ...extra };
  if (isJsonObject(base.env) && isJsonObject(extra.env)) merged.env = { ...base.env, ...extra.env };
  if (base.hooks !== undefined || extra.hooks !== undefined) {
    const hooks = mergeHooksMap(base, extra);
    if (!hooks.ok) return hooks;
    if (Object.keys(hooks.value).length > 0) merged.hooks = hooks.value;
    else delete merged.hooks;
  }
  return ok(merged);
}

/** Result of merging Claude Code `--settings` launch arguments into a single flag. */
export interface MergedLaunchSettings {
  /** Launch arguments with at most one `--settings` flag. */
  readonly args: string[];
  /** The merged settings object, when inline JSON or `extra` settings were present. */
  readonly settings?: JsonObject;
}

/** How to supply merged settings and grant access to the session's staged files. */
export interface MergeLaunchSettingsOptions {
  readonly file?: string;
  readonly flag?: string;
  readonly stagedDirectory?: string;
}

/**
 * Claude Code applies only the last `--settings` flag when more than one is
 * passed. This merges every `--settings <json>` / `--settings=<json>` in `args`
 * together with optional `extra` settings via {@link mergeSettings} into one
 * `--settings` flag. When `options.file` is given, the single flag points at
 * that path (for products writing secrets to a `0600` file) and `settings`
 * returns the merged object to write there.
 * `stagedDirectory` joins `permissions.additionalDirectories` for this launch.
 * With a single caller-owned settings path and no settings to merge, the path
 * is passed through and `--add-dir` lets Claude ask about the staged directory.
 */
export function mergeLaunchSettings(args: readonly string[], extra?: JsonObject, options: MergeLaunchSettingsOptions = {}): Result<MergedLaunchSettings, string> {
  const flag = options.flag ?? "--settings";
  const prefix = `${flag}=`;
  const out: string[] = [];
  const values: string[] = [];
  let insertAt: number | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === flag) {
      if (i + 1 >= args.length) return err(`${flag} requires a value`);
      if (insertAt === undefined) insertAt = out.length;
      values.push(args[++i]!);
    } else if (arg.startsWith(prefix)) {
      if (insertAt === undefined) insertAt = out.length;
      values.push(arg.slice(prefix.length));
    } else {
      out.push(arg);
    }
  }
  if (values.length === 0 && extra === undefined && options.stagedDirectory === undefined) return ok({ args: [...args] });
  if (values.length === 1 && extra === undefined && options.file === undefined) {
    const raw = values[0]!;
    if (!raw.trimStart().startsWith("{")) {
      // A settings file owned by the caller stays opaque. The terminal can ask about this directory.
      return ok({ args: options.stagedDirectory === undefined ? [...args] : [...args, "--add-dir", options.stagedDirectory] });
    }
    if (options.stagedDirectory === undefined) {
      const parsed = parseJsonFile(raw, "settings");
      return parsed.ok ? ok({ args: [...args], settings: parsed.value }) : parsed;
    }
  }
  let merged: JsonObject = {};
  for (const raw of values) {
    if (!raw.trimStart().startsWith("{")) {
      return err(`cannot merge ${flag} file path with inline settings; pass settings as a JSON object`);
    }
    const parsed = parseJsonFile(raw, "settings");
    if (!parsed.ok) return parsed;
    const next = mergeSettings(merged, parsed.value);
    if (!next.ok) return next;
    merged = next.value;
  }
  if (extra !== undefined) {
    const next = mergeSettings(merged, extra);
    if (!next.ok) return next;
    merged = next.value;
  }
  if (options.stagedDirectory !== undefined) {
    const permissions = merged.permissions ?? {};
    if (!isJsonObject(permissions)) return err("settings.permissions is not an object");
    const directories = permissions.additionalDirectories ?? [];
    if (!Array.isArray(directories) || !directories.every((d) => typeof d === "string")) return err("settings.permissions.additionalDirectories is not a list of paths");
    merged.permissions = { ...permissions, additionalDirectories: [...new Set([...directories, options.stagedDirectory])] };
  }
  const value = options.file ?? JSON.stringify(merged);
  const at = insertAt ?? out.length;
  out.splice(at, 0, flag, value);
  return ok({ args: out, settings: merged });
}
