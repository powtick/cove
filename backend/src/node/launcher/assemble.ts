// Pure launch argument & settings assembly for `NodeLauncher` (`docs/architecture/models.md` §4–§5).
// Delegates to adapter-provided `mergeLaunchSettings` when present, falling back
// to generic JSON settings merging otherwise, and keeps secret values out of logs.
import type { MergedLaunchSettings, MergeLaunchSettingsOptions } from "@agent-bridge/adapter-claude-code";
import { isJsonObject, type JsonObject, type JsonValue, type Result } from "@agent-bridge/protocol";
import { CHILD_COLORTERM, CHILD_TERM, NODE_DIR_ENV } from "../../shared/constants.js";

import { scrubEnv } from "../../shared/launch-env.js";

export type SettingsMerger = (base: JsonObject, extra: JsonObject) => JsonObject;

export type AdapterLaunchSettingsMerger = (args: readonly string[], extra?: JsonObject, options?: MergeLaunchSettingsOptions) => Result<MergedLaunchSettings, string>;

/**
 * Fallback JSON settings merger for agents without an adapter-provided `mergeLaunchSettings`:
 * - `env`: shallow-merged (`extra.env` overrides `base.env`)
 * - `hooks`: merged per event name (preserving `base.hooks[event]` groups alongside `extra.hooks[event]`)
 * - other top-level keys: `extra` overlays `base`
 */
export function mergeSettingsObjects(base: JsonObject, extra: JsonObject): JsonObject {
  const merged: JsonObject = { ...base, ...extra };

  if (isJsonObject(base.env) && isJsonObject(extra.env)) {
    merged.env = { ...base.env, ...extra.env };
  }

  if (isJsonObject(base.hooks) && isJsonObject(extra.hooks)) {
    const hooks: JsonObject = { ...base.hooks };
    for (const [event, extraGroups] of Object.entries(extra.hooks)) {
      const baseGroups = hooks[event];
      if (Array.isArray(baseGroups) && Array.isArray(extraGroups)) {
        hooks[event] = [...baseGroups, ...extraGroups];
      } else {
        hooks[event] = extraGroups;
      }
    }
    merged.hooks = hooks;
  }

  return merged;
}

function parseInlineJsonObject(raw: string): JsonObject | undefined {
  try {
    const parsed: unknown = JSON.parse(raw);
    return isJsonObject(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

export interface AssembleLaunchArgsInput {
  readonly specArgs: readonly string[];
  readonly settingsFlag?: string;
  readonly settingsPath?: string;
  readonly settingsFile?: Readonly<Record<string, JsonValue>>;
  readonly stagedDir?: string;
  readonly extraArgs?: readonly string[];
  readonly overrideFlags?: readonly string[];
  /** Adapter-provided launch settings merger (e.g. `@agent-bridge/adapter-claude-code`'s `mergeLaunchSettings`). */
  readonly adapterMergeSettings?: AdapterLaunchSettingsMerger;
  /** Optional fallback JSON object merger when `adapterMergeSettings` is not supplied. */
  readonly mergeSettings?: SettingsMerger;
}

export interface AssembledLaunch {
  readonly ok: true;
  readonly args: string[];
  readonly mergedSettings?: JsonObject;
}

export type AssembleLaunchOutcome = AssembledLaunch | { readonly ok: false; readonly error: string };

function collectFlagsPresent(args: readonly string[], candidates: readonly string[]): Set<string> {
  const present = new Set<string>();
  if (candidates.length === 0) return present;
  const candidateSet = new Set(candidates);
  for (const arg of args) {
    if (candidateSet.has(arg)) {
      present.add(arg);
      continue;
    }
    const eq = arg.indexOf("=");
    if (eq > 0) {
      const flag = arg.slice(0, eq);
      if (candidateSet.has(flag)) present.add(flag);
    }
  }
  return present;
}

function stripFlagsWithValue(args: readonly string[], flagsToStrip: ReadonlySet<string>): string[] {
  if (flagsToStrip.size === 0) return [...args];
  const out: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? "";
    if (flagsToStrip.has(arg)) {
      i += 1;
      continue;
    }
    const eq = arg.indexOf("=");
    if (eq > 0 && flagsToStrip.has(arg.slice(0, eq))) {
      continue;
    }
    out.push(arg);
  }
  return out;
}

function consumeSettingsArg(
  args: readonly string[],
  index: number,
  flag: string,
  eqPrefix: string,
): { readonly matched: true; readonly raw: string; readonly nextIndex: number } | { readonly matched: false } {
  const arg = args[index] ?? "";
  if (arg === flag && index + 1 < args.length) {
    return { matched: true, raw: args[index + 1] ?? "", nextIndex: index + 1 };
  }
  if (arg.startsWith(eqPrefix)) {
    return { matched: true, raw: arg.slice(eqPrefix.length), nextIndex: index };
  }
  return { matched: false };
}

function collapseSettingsFlags(
  args: readonly string[],
  flag: string,
  settingsPath: string,
  settingsFile: Readonly<Record<string, JsonValue>>,
  merger: SettingsMerger,
): { readonly args: string[]; readonly mergedSettings: JsonObject } {
  const eqPrefix = `${flag}=`;
  let base: JsonObject = {};
  const kept: string[] = [];
  let insertAt = -1;

  for (let i = 0; i < args.length; i += 1) {
    const consumed = consumeSettingsArg(args, i, flag, eqPrefix);
    if (consumed.matched) {
      if (insertAt < 0) insertAt = kept.length;
      const parsed = parseInlineJsonObject(consumed.raw);
      if (parsed) base = merger(base, parsed);
      i = consumed.nextIndex;
      continue;
    }
    kept.push(args[i] ?? "");
  }

  const mergedSettings = merger(base, { ...settingsFile });
  if (insertAt >= 0) {
    kept.splice(insertAt, 0, flag, settingsPath);
  } else {
    kept.push(flag, settingsPath);
  }
  return { args: kept, mergedSettings };
}

function applyAdapterSettingsMerger(args: readonly string[], flag: string, input: AssembleLaunchArgsInput, merger: AdapterLaunchSettingsMerger): AssembleLaunchOutcome {
  const options = { flag, ...(input.stagedDir === undefined ? {} : { stagedDirectory: input.stagedDir }) };
  if (input.settingsFile !== undefined && input.settingsPath !== undefined) {
    const extra: JsonObject = { ...input.settingsFile };
    const merged = merger(args, extra, { ...options, file: input.settingsPath });
    if (!merged.ok) return { ok: false, error: `invalid launch settings: ${merged.error}` };
    return { ok: true, args: merged.value.args, mergedSettings: merged.value.settings ?? extra };
  }
  if (input.stagedDir !== undefined || input.extraArgs?.some((a) => a === flag || a.startsWith(`${flag}=`))) {
    const merged = merger(args, undefined, options);
    if (!merged.ok) return { ok: false, error: `invalid launch settings: ${merged.error}` };
    return { ok: true, args: merged.value.args };
  }
  return { ok: true, args: [...args] };
}

/**
 * Purely assembles final CLI arguments and (when `settingsFile` is present) the merged settings JSON object.
 * Uses the adapter's `mergeLaunchSettings` whenever provided so caller-supplied settings and the 0600 service file
 * always merge by the adapter's exact rules.
 */
export function assembleLaunchArgs(input: AssembleLaunchArgsInput): AssembleLaunchOutcome {
  let args = [...input.specArgs];

  if (input.extraArgs && input.extraArgs.length > 0 && input.overrideFlags && input.overrideFlags.length > 0) {
    const overridden = collectFlagsPresent(input.extraArgs, input.overrideFlags);
    if (overridden.size > 0) {
      args = stripFlagsWithValue(args, new Set(input.overrideFlags));
    }
  }

  if (input.extraArgs !== undefined && input.extraArgs.length > 0) {
    args.push(...input.extraArgs);
  }

  const flag = input.settingsFlag ?? "--settings";
  if (input.adapterMergeSettings !== undefined) {
    return applyAdapterSettingsMerger(args, flag, input, input.adapterMergeSettings);
  }

  if (input.settingsFile !== undefined && input.settingsPath !== undefined) {
    const collapsed = collapseSettingsFlags(args, flag, input.settingsPath, input.settingsFile, input.mergeSettings ?? mergeSettingsObjects);
    return { ok: true, args: collapsed.args, mergedSettings: collapsed.mergedSettings };
  }

  return { ok: true, args };
}

/** Returns ONLY variable names (never secret values) from `launch_params` for safe structured logging. */
export function extractLoggableLaunchKeyNames(
  env: Readonly<Record<string, string>>,
  settingsFile?: Readonly<Record<string, JsonValue>>,
): { readonly env_keys: string[]; readonly settings_env_keys: string[] } {
  const envKeys = Object.keys(env).sort();
  const settingsEnv = settingsFile && isJsonObject(settingsFile.env) ? Object.keys(settingsFile.env).sort() : [];
  return { env_keys: envKeys, settings_env_keys: settingsEnv };
}

/**
 * The terminal an agent runs in, as its environment says: `TERM` stays what was inherited unless it is
 * missing or `dumb` (a launchd or systemd service has no terminal of its own); `COLORTERM` says 24-bit color.
 */
export function withTerminalEnv(env: Readonly<Record<string, string>>, platform?: NodeJS.Platform): Record<string, string> {
  const out = { ...env };
  const value = (name: string) => {
    if (platform !== "win32") return out[name];
    const key = Object.keys(out).find((candidate) => candidate.toLowerCase() === name.toLowerCase());
    return key === undefined ? undefined : out[key];
  };
  const termKey = platform === "win32" ? (Object.keys(out).find((candidate) => candidate.toLowerCase() === "term") ?? "TERM") : "TERM";
  if (!value("TERM") || value("TERM") === "dumb") out[termKey] = CHILD_TERM;
  const colorKey = platform === "win32" ? (Object.keys(out).find((candidate) => candidate.toLowerCase() === "colorterm") ?? "COLORTERM") : "COLORTERM";
  if (!value("COLORTERM")) out[colorKey] = CHILD_COLORTERM;
  return out;
}

export interface TerminalCommandInput {
  readonly program: string;
  readonly args: readonly string[];
  readonly baseEnv: Readonly<Record<string, string>>;
  readonly specEnv: Readonly<Record<string, string>>;
  readonly serviceEnv: Readonly<Record<string, string>>;
  readonly sessionId: string;
  readonly nodeDir: string;
  readonly writesStartupEnv: boolean;
  readonly scrub?: readonly string[] | undefined;
  readonly selfCommand?: readonly string[];
  /** Where the wrapper `cove exec` reads the long-term keys. */
  readonly envPath: string;
  readonly platform?: NodeJS.Platform;
}

export type TerminalCommandAssembly =
  | { readonly ok: true; readonly program: string; readonly args: readonly string[]; readonly env: Record<string, string>; readonly writeEnvFile: boolean }
  | { readonly ok: false; readonly reason: "launch_failed" };

/**
 * What the terminal runs and with which environment. A host that writes a terminal's startup environment
 * to disk must not see long-term keys: those go into the 0600 file, and the command becomes `cove exec`
 * (this same binary), which reads them before it execs the agent.
 */
export function assembleTerminalCommand(input: TerminalCommandInput): TerminalCommandAssembly {
  const terminalEnv = withTerminalEnv(
    scrubEnv(
      {
        ...input.baseEnv,
        ...input.specEnv,
        ABP_SESSION_ID: input.sessionId,
        [NODE_DIR_ENV]: input.nodeDir,
      },
      input.scrub,
      input.platform,
    ),
    input.platform,
  );
  if (!input.scrub?.length && (!input.writesStartupEnv || Object.keys(input.serviceEnv).length === 0)) {
    return { ok: true, program: input.program, args: input.args, env: { ...terminalEnv, ...input.serviceEnv }, writeEnvFile: false };
  }
  const self = input.selfCommand;
  if (self === undefined || self.length === 0) return { ok: false, reason: "launch_failed" };
  return {
    ok: true,
    program: self[0] ?? input.program,
    args: [...self.slice(1), "exec", "--env-file", input.envPath, "--", input.program, ...input.args],
    env: terminalEnv,
    writeEnvFile: true,
  };
}
