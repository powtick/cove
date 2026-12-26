// Managed skills have a fixed marker on its own line. A foreign directory, even an empty one, belongs to the user.
import { lstat, mkdir, rm, rmdir } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { SKILL_MARKER } from "../../ops/cli-reference.js";
import { errnoCode } from "../../platform/safe-fs.js";
import type { AgentFileStatus } from "../../shared/schemas/device.js";
import { directoryExists, replaceIfCurrent, snapshot } from "./files.js";
import type { ReconcileMode } from "./plan.js";

type State = Pick<AgentFileStatus, "state" | "reason">;
const conflict = (dir: string): State => ({ state: "conflict", reason: `An existing ${basename(dir)} skill has no managed SKILL.md or uses a symlink.` });
/** An agent has one status for its skills: the one that needs most attention. */
const WORST_FIRST: readonly State["state"][] = ["error", "conflict", "needs_repair", "repaired", "ok"];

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
  if (!folder.isDirectory() || !(await info(path))?.isFile()) return conflict(dir);
  const before = await snapshot(path);
  if (before.target !== path && (await lstat(path)).isSymbolicLink()) return conflict(dir);
  if (!before.bytes?.toString("utf8").split(/\r?\n/).includes(SKILL_MARKER)) return conflict(dir);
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

/** Keeps the skills, each a name and its text, in the agent's collection. */
export async function reconcileSkills(agent: string, home: string, texts: Readonly<Record<string, string>>, mode: ReconcileMode): Promise<AgentFileStatus> {
  const base = { agent, kind: "skill" as const };
  try {
    if (!(await directoryExists(home))) return { ...base, state: "skipped" };
    const skills = join(home, "skills");
    const parent = await info(skills);
    // A symlinked skills collection is valid; ownership is still checked at each skill's own directory.
    if (parent && !(await directoryExists(skills))) return { ...base, state: "conflict", reason: "skills is not a directory" };
    const states: State[] = [];
    for (const [name, text] of Object.entries(texts)) {
      let done: State | undefined;
      while (done === undefined) done = await planAndApply(join(skills, name), text, mode);
      states.push(done);
    }
    states.sort((a, b) => WORST_FIRST.indexOf(a.state) - WORST_FIRST.indexOf(b.state));
    return { ...base, state: "ok", ...states[0] };
  } catch (error) {
    return { ...base, state: "error", reason: error instanceof Error ? error.message : String(error) };
  }
}
