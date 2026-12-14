// Managed skills have a fixed marker on its own line. A foreign directory, even an empty one, belongs to the user.
import { lstat, mkdir, rm, rmdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { SKILL_MARKER } from "../../ops/cli-reference.js";
import { errnoCode } from "../../platform/safe-fs.js";
import type { AgentFileStatus } from "../../shared/schemas/device.js";
import { directoryExists, replaceIfCurrent, snapshot } from "./files.js";
import type { ReconcileMode } from "./plan.js";

type State = Pick<AgentFileStatus, "state" | "reason">;
const conflict: State = { state: "conflict", reason: "An existing cove skill has no managed SKILL.md or uses a symlink." };

async function info(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if (errnoCode(error) === "ENOENT") return undefined;
    throw error;
  }
}

async function publishNewSkill(dir: string, text: string): Promise<State | undefined> {
  await mkdir(dirname(dir), { recursive: true });
  try {
    await mkdir(dir);
  } catch (error) {
    if (errnoCode(error) === "EEXIST") return undefined;
    throw error;
  }
  const path = join(dir, "SKILL.md");
  try {
    const before = await snapshot(path);
    if (before.bytes !== undefined) return undefined;
    return (await replaceIfCurrent(path, before, text)) ? { state: "repaired" } : undefined;
  } catch (error) {
    // Only an empty directory that this invocation created can be removed here.
    await rmdir(dir).catch(() => undefined);
    throw error;
  }
}

async function planAndApply(dir: string, text: string, mode: ReconcileMode): Promise<State | undefined> {
  const expected = Buffer.from(text);
  const folder = await info(dir);
  if (!folder) {
    if (mode === "install") return publishNewSkill(dir, text);
    return { state: mode === "check" ? "needs_repair" : "ok" };
  }
  const path = join(dir, "SKILL.md");
  if (!folder.isDirectory() || !(await info(path))?.isFile()) return conflict;
  const before = await snapshot(path);
  if (before.target !== path && (await lstat(path)).isSymbolicLink()) return conflict;
  if (!before.bytes?.toString("utf8").split(/\r?\n/).includes(SKILL_MARKER)) return conflict;
  if (mode === "uninstall") {
    const current = await snapshot(path);
    if (!current.bytes?.equals(before.bytes) || (await lstat(dir)).ino !== folder.ino) return undefined;
    await rm(dir, { recursive: true });
    return { state: "repaired" };
  }
  if (before.bytes.equals(expected)) return { state: "ok" };
  if (mode === "check") return { state: "needs_repair" };
  return (await replaceIfCurrent(path, before, text)) ? { state: "repaired" } : undefined;
}

export async function reconcileSkill(agent: string, home: string, text: string, mode: ReconcileMode): Promise<AgentFileStatus> {
  const base = { agent, kind: "skill" as const };
  try {
    if (!(await directoryExists(home))) return { ...base, state: "skipped" };
    const skills = join(home, "skills");
    const parent = await info(skills);
    // A symlinked skills collection is valid; ownership is still checked at its individual cove directory.
    if (parent && !(await directoryExists(skills))) return { ...base, state: "conflict", reason: "skills is not a directory" };
    for (;;) {
      const result = await planAndApply(join(skills, "cove"), text, mode);
      if (result) return { ...base, ...result };
    }
  } catch (error) {
    return { ...base, state: "error", reason: error instanceof Error ? error.message : String(error) };
  }
}
