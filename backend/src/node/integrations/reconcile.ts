import { access, constants, realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, resolve, win32 } from "node:path";
import type { HookTarget } from "@agent-bridge/adapter";
import { utf8DecodeStrict } from "@agent-bridge/protocol";
import { renderSkillDoc } from "../../ops/cli-reference.js";
import type { PluginSkill } from "../../ops/index.js";
import type { Clock } from "../../platform/clock.js";
import { defaultCoveBinary } from "../../platform/process.js";
import { AGENT_HOOKS } from "../../shared/agent-hooks.js";
import { defaultNodeDirectory } from "../../shared/node-socket.js";
import type { AgentFileStatus } from "../../shared/schemas/device.js";
import { commandWord } from "../../shared/shell-word.js";
import { AGENT_CATALOG } from "../agents/catalog.js";
import { toolServer } from "../agents/tool-server.js";
import { directoryExists, replaceIfCurrent, snapshot } from "./files.js";
import { reconcileHookSocket } from "./hook-socket.js";
import { type HookFile, planHooks, type ReconcileMode, validHookBinary } from "./plan.js";
import { renderPluginSkill } from "./plugin-skill.js";
import { reconcilePluginSkills } from "./plugin-skills.js";
import { reconcileSkills } from "./skill.js";
import { reconcileToolFile } from "./tool-file.js";
import { reconcileTrust } from "./trust.js";

interface AgentFilesOptions {
  readonly homeDir: string;
  readonly codexHome?: string | undefined;
  readonly bin?: string | undefined;
  readonly args?: readonly string[] | undefined;
  readonly nodeDir?: string | undefined;
  readonly platform?: NodeJS.Platform | undefined;
  readonly programExists?: (path: string) => Promise<boolean>;
  readonly clock: Clock;
  readonly beforeCompare?: () => Promise<void>;
}

type LocatedHook = HookFile & { target: HookTarget & { path: string } };
async function updateHooks(file: LocatedHook, mode: ReconcileMode, options: AgentFilesOptions): Promise<Pick<AgentFileStatus, "state" | "reason">> {
  for (;;) {
    const before = await snapshot(file.target.path);
    const text = before.bytes === undefined ? undefined : utf8DecodeStrict(before.bytes);
    if (text === undefined && before.bytes !== undefined) return { state: "corrupt", reason: "invalid UTF-8" };
    const plan = planHooks(file, text, mode, options.platform ?? process.platform);
    if (!plan.ok) return { state: "corrupt", reason: plan.error };
    if (plan.value.changed) {
      if (mode === "check") return { state: "needs_repair" };
      if (!(await replaceIfCurrent(file.target.path, before, plan.value.after, options.clock.now(), options.beforeCompare))) continue;
    }
    return finish({ file, mode, plan: plan.value, text, options });
  }
}

async function finish(input: {
  readonly file: LocatedHook;
  readonly mode: ReconcileMode;
  readonly plan: { readonly changed: boolean; readonly after: string };
  readonly text: string | undefined;
  readonly options: AgentFilesOptions;
}): Promise<Pick<AgentFileStatus, "state" | "reason">> {
  const { file, mode, plan, text, options } = input;
  const state = await reconcileTrust(file, mode === "uninstall" ? (text ?? "") : plan.after, mode, options.clock.now(), options.platform ?? process.platform);
  if (state === "needs_trust") return { state, reason: "Cannot safely edit hook trust settings. Review the managed hooks in the agent." };
  return { state: state === "ok" && plan.changed ? "repaired" : state };
}

async function programAvailable(file: HookFile, platform: NodeJS.Platform, exists?: (path: string) => Promise<boolean>): Promise<boolean> {
  if (!validHookBinary(file.bin, file.args, true, platform)) return false;
  if (exists !== undefined) return (await exists(file.bin)) && (file.args?.[1] === undefined || (await exists(file.args[1])));
  try {
    await access(file.bin, platform === "win32" ? constants.F_OK : constants.X_OK);
    if (!(await stat(file.bin)).isFile()) return false;
    const script = file.args?.[1];
    if (!script) return true;
    await access(script, constants.R_OK);
    return (await stat(script)).isFile();
  } catch {
    return false;
  }
}

async function reconcileHooks(file: LocatedHook, mode: ReconcileMode, options: AgentFilesOptions): Promise<AgentFileStatus> {
  const base = { agent: file.agent, kind: "hooks" as const };
  const platform = options.platform ?? process.platform;
  try {
    if (!(await directoryExists(dirname(file.target.path)))) return { ...base, state: "skipped" };
    if (mode !== "uninstall" && !(await programAvailable(file, platform, options.programExists)))
      return { ...base, state: "error", reason: "hook program or source script missing or inaccessible: " + [file.bin, ...(file.args ?? [])].join(" ") };
    const result = await updateHooks(file, mode, options);
    return { ...base, ...result, ...(result.state === "needs_trust" ? { manual_trust: true } : {}) };
  } catch (error) {
    return { ...base, state: "error", reason: error instanceof Error ? error.message : String(error) };
  }
}

/** Where an agent of this device keeps its hooks and skills; `undefined` for one that has no such place. */
function agentTarget(agent: string, options: Pick<AgentFilesOptions, "homeDir" | "codexHome" | "platform">): (HookTarget & { path: string }) | undefined {
  const facts = { home: resolve(options.homeDir), ...(options.codexHome ? { codex_home: resolve(options.codexHome) } : {}) };
  const target = AGENT_HOOKS.get(agent)
    ?.targets({ facts })
    .find((t) => t.scope === "user");
  if (target?.path === undefined) return undefined;
  // Adapters build paths with `/`; Windows trust keys and native files use the native separator.
  const windows = (options.platform ?? process.platform) === "win32" && (/^[A-Za-z]:[\\/]/.test(target.path) || target.path.startsWith("\\\\"));
  return { ...target, path: windows ? win32.normalize(target.path) : target.path };
}

/** Has one agent of this device know the skills of the domain's plugins, and no others of theirs. */
export async function reconcilePluginSkillsOf(
  agent: string,
  skills: readonly PluginSkill[],
  options: Pick<AgentFilesOptions, "homeDir" | "codexHome" | "platform">,
): Promise<AgentFileStatus | undefined> {
  const target = agentTarget(agent, options);
  return target && reconcilePluginSkills(agent, dirname(target.path), skills);
}

export async function reconcileAgentFiles(options: AgentFilesOptions, mode: ReconcileMode): Promise<AgentFileStatus[]> {
  const platform = options.platform ?? process.platform;
  const home = resolve(options.homeDir);
  const requested = options.bin ?? defaultCoveBinary(home, platform);
  const nodeDir = resolve(options.nodeDir ?? defaultNodeDirectory(home, platform));
  const bin = mode !== "uninstall" && isAbsolute(requested) ? await realpath(requested).catch(() => requested) : requested;
  const self = [bin, ...(options.args ?? [])];
  const skills = { cove: renderSkillDoc(self.map((word) => commandWord(word, platform)).join(" ")), "cove-plugin-creator": renderPluginSkill() };
  const results: AgentFileStatus[] = [];
  for (const [agent, source] of AGENT_HOOKS) {
    const target = agentTarget(agent, options);
    if (target === undefined) continue;
    results.push(await reconcileHooks({ agent, source, target, bin, args: options.args }, mode, options));
    results.push(await reconcileSkills(agent, dirname(target.path), skills, mode));
    if (mode === "uninstall") await reconcilePluginSkills(agent, dirname(target.path), []);
    const tools = AGENT_CATALOG[agent]?.tools;
    if (tools === undefined || !("file" in tools)) continue;
    const file = await reconcileToolFile({ path: resolve(home, tools.file), server: toolServer(self, nodeDir), mode, clock: options.clock, platform }).catch(
      (error): Pick<AgentFileStatus, "state" | "reason"> => ({ state: "error", reason: error instanceof Error ? error.message : String(error) }),
    );
    if (file !== undefined) results.push({ agent, kind: "tools", ...file });
  }
  await reconcileHookSocket(home, nodeDir, mode, results, platform);
  return results;
}
