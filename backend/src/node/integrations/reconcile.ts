import { access, constants, realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import type { HookTarget } from "@agent-bridge/adapter";
import { utf8DecodeStrict } from "@agent-bridge/protocol";
import { renderSkillDoc } from "../../ops/cli-reference.js";
import type { Clock } from "../../platform/clock.js";
import { AGENT_HOOKS } from "../../shared/agent-hooks.js";
import { DEFAULT_COVE_BIN } from "../../shared/constants.js";
import { defaultNodeDirectory } from "../../shared/node-socket.js";
import type { AgentFileStatus } from "../../shared/schemas/device.js";
import { shellWord } from "../../shared/shell-word.js";
import { directoryExists, replaceIfCurrent, snapshot } from "./files.js";
import { reconcileHookSocket } from "./hook-socket.js";
import { type HookFile, planHooks, type ReconcileMode, validHookBinary } from "./plan.js";
import { reconcileSkill } from "./skill.js";
import { reconcileTrust } from "./trust.js";

interface AgentFilesOptions {
  readonly homeDir: string;
  readonly codexHome?: string | undefined;
  readonly bin?: string | undefined;
  readonly args?: readonly string[] | undefined;
  readonly nodeDir?: string | undefined;
  readonly clock: Clock;
  readonly beforeCompare?: () => Promise<void>;
}

type LocatedHook = HookFile & { target: HookTarget & { path: string } };
async function updateHooks(file: LocatedHook, mode: ReconcileMode, options: AgentFilesOptions): Promise<Pick<AgentFileStatus, "state" | "reason">> {
  for (;;) {
    const before = await snapshot(file.target.path);
    const text = before.bytes === undefined ? undefined : utf8DecodeStrict(before.bytes);
    if (text === undefined && before.bytes !== undefined) return { state: "corrupt", reason: "invalid UTF-8" };
    const plan = planHooks(file, text, mode);
    if (!plan.ok) return { state: "corrupt", reason: plan.error };
    if (plan.value.changed) {
      if (mode === "check") return { state: "needs_repair" };
      if (!(await replaceIfCurrent(file.target.path, before, plan.value.after, options.clock.now(), options.beforeCompare))) continue;
    }
    return finish(file, mode, plan.value, text, options.clock.now());
  }
}

async function finish(file: LocatedHook, mode: ReconcileMode, plan: { changed: boolean; after: string }, text: string | undefined, now: number): Promise<Pick<AgentFileStatus, "state" | "reason">> {
  const state = await reconcileTrust(file, mode === "uninstall" ? (text ?? "") : plan.after, mode, now);
  if (state === "needs_trust") return { state, reason: "Cannot safely edit hook trust settings. Review the managed hooks in the agent." };
  return { state: state === "ok" && plan.changed ? "repaired" : state };
}

async function programAvailable(file: HookFile): Promise<boolean> {
  if (!validHookBinary(file.bin, file.args)) return false;
  try {
    await access(file.bin, constants.X_OK);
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
  try {
    if (!(await directoryExists(dirname(file.target.path)))) return { ...base, state: "skipped" };
    if (mode !== "uninstall" && !(await programAvailable(file)))
      return { ...base, state: "error", reason: "hook program or source script missing or inaccessible: " + [file.bin, ...(file.args ?? [])].join(" ") };
    const result = await updateHooks(file, mode, options);
    return { ...base, ...result, ...(result.state === "needs_trust" ? { manual_trust: true } : {}) };
  } catch (error) {
    return { ...base, state: "error", reason: error instanceof Error ? error.message : String(error) };
  }
}

export async function reconcileAgentFiles(options: AgentFilesOptions, mode: ReconcileMode): Promise<AgentFileStatus[]> {
  const home = resolve(options.homeDir);
  const requested = options.bin ?? join(home, DEFAULT_COVE_BIN);
  const nodeDir = resolve(options.nodeDir ?? defaultNodeDirectory(home));
  const bin = mode !== "uninstall" && isAbsolute(requested) ? await realpath(requested).catch(() => requested) : requested;
  const facts = { home, ...(options.codexHome ? { codex_home: resolve(options.codexHome) } : {}) };
  const skillDoc = mode === "uninstall" ? "" : renderSkillDoc([bin, ...(options.args ?? [])].map(shellWord).join(" "));
  const results: AgentFileStatus[] = [];
  for (const [agent, source] of AGENT_HOOKS) {
    const target = source.targets({ facts }).find((t) => t.scope === "user");
    const path = target?.path;
    if (target === undefined || path === undefined) continue;
    results.push(await reconcileHooks({ agent, source, target: { ...target, path }, bin, args: options.args }, mode, options));
    results.push(await reconcileSkill(agent, dirname(path), skillDoc, mode));
  }
  await reconcileHookSocket(home, nodeDir, mode, results);
  return results;
}
