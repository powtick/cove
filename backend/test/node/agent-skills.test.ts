import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { ReconcileMode } from "../../src/node/integrations/plan.js";
import { renderPluginSkill } from "../../src/node/integrations/plugin-skill.js";
import { reconcileAgentFiles } from "../../src/node/integrations/reconcile.js";
import { renderSkillDoc, SKILL_MARKER } from "../../src/ops/cli-reference.js";
import { commandWord } from "../../src/shared/shell-word.js";

async function withHome(run: (homeDir: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), "cove-skill-"));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("all installed agents receive the rendered skill once, upgrade in place without backups, then remove their generated directory", () =>
  withHome(async (homeDir) => {
    const codexHome = join(homeDir, "codex custom");
    const parents = [join(homeDir, ".claude"), codexHome, join(homeDir, ".gemini", "config")];
    let bin = join(homeDir, "bin with 'quote'", "cove");
    const run = async (mode: ReconcileMode) => (await reconcileAgentFiles({ homeDir, codexHome, bin, clock: { now: () => 2000 } }, mode)).filter((s) => s.kind === "skill").map((s) => s.state);
    expect(await run("install")).toEqual(["skipped", "skipped", "skipped"]);
    expect(await readdir(homeDir)).toEqual([]);
    for (const dir of parents) await mkdir(dir, { recursive: true });
    const paths = parents.map((parent) => join(parent, "skills", "cove", "SKILL.md"));
    expect(await run("check")).toEqual(Array(3).fill("needs_repair"));
    for (const parent of parents) expect(await readdir(parent)).toEqual([]);
    expect(await run("install")).toEqual(Array(3).fill("repaired"));
    for (const parent of parents) {
      const plugin = await readFile(join(parent, "skills", "cove-plugin-creator", "SKILL.md"), "utf8");
      expect(plugin).toBe(renderPluginSkill());
      expect(plugin.startsWith(`---\nname: cove-plugin-creator\ndescription:`)).toBe(true);
      expect(plugin.split("\n")).toContain(SKILL_MARKER);
    }
    const versions = await Promise.all(paths.map((p) => stat(p)));
    expect(await run("install")).toEqual(Array(3).fill("ok"));
    for (const [i, path] of paths.entries()) {
      const data = await readFile(path, "utf8");
      expect(data).toEqual(renderSkillDoc(commandWord(bin, process.platform)));
      expect(data.startsWith("---\nname: cove\ndescription:")).toBe(true);
      expect(data.split("\n")).toContain(SKILL_MARKER);
      expect((await stat(path)).ino).toBe(versions[i]!.ino);
    }
    bin = join(homeDir, "new", "cove");
    expect(await run("install")).toEqual(Array(3).fill("repaired"));
    for (const path of paths) {
      expect(await readFile(path, "utf8")).toContain(commandWord(bin, process.platform));
      expect(await readdir(dirname(path))).toEqual(["SKILL.md"]);
    }
    expect(await run("uninstall")).toEqual(Array(3).fill("repaired"));
    expect(await run("uninstall")).toEqual(Array(3).fill("ok"));
    for (const parent of parents) expect(await readdir(join(parent, "skills"))).toEqual([]);
  }));

test("existing unmarked, empty and symlinked skills are conflicts for check, installation and removal", () =>
  withHome(async (homeDir) => {
    const parents = [join(homeDir, ".claude"), join(homeDir, ".codex"), join(homeDir, ".gemini", "config")];
    for (const dir of parents) await mkdir(join(dir, "skills"), { recursive: true });
    const dirs = parents.map((dir) => join(dir, "skills", "cove"));
    const [user, empty, link] = dirs as [string, string, string];
    await mkdir(user);
    await mkdir(empty);
    const ownText = "# my skill\n" + SKILL_MARKER + " is quoted here\n";
    await writeFile(join(user, "SKILL.md"), ownText);
    await symlink(user, link);
    for (const mode of ["check", "install", "uninstall"] as const) {
      const states = await reconcileAgentFiles({ homeDir, clock: { now: () => 3000 } }, mode);
      expect(states.filter((s) => s.kind === "skill").map((s) => s.state)).toEqual(Array(3).fill("conflict"));
      expect(await readdir(empty)).toEqual([]);
      expect(await readFile(join(user, "SKILL.md"), "utf8")).toBe(ownText);
      expect(await readFile(join(link, "SKILL.md"), "utf8")).toBe(ownText);
    }
  }));
