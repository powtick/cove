// The skills of the domain's plugins in an agent's own collection.
import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PLUGIN_SKILL_MARKER } from "../../src/node/integrations/plugin-skills.js";
import { reconcileAgentFiles, reconcilePluginSkillsOf } from "../../src/node/integrations/reconcile.js";

const notes = { plugin: "notes", text: "---\nname: notes\ndescription: The person's notes\n---\n\n# Notes\n" };
const mail = { plugin: "mail", text: "---\ndescription: Mail\n---\n# Mail\n" };

async function withHome(run: (homeDir: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), "cove-plugin-skill-"));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("an agent gets the skills it is told, in place, and loses those of plugins that are gone", () =>
  withHome(async (homeDir) => {
    const codexHome = join(homeDir, "codex custom");
    for (const [agent, home] of [
      ["claude-code", join(homeDir, ".claude")],
      ["codex", codexHome],
      ["agy", join(homeDir, ".gemini", "config")],
    ] as const) {
      const sync = async (skills: (typeof notes)[]) => (await reconcilePluginSkillsOf(agent, skills, { homeDir, codexHome }))?.state;
      expect(await sync([notes])).toBe("skipped");
      await mkdir(home, { recursive: true });
      expect(await sync([])).toBe("ok");
      expect(await sync([notes, mail])).toBe("repaired");
      expect(await sync([notes, mail])).toBe("ok");
      expect(await readFile(join(home, "skills", "cove-notes", "SKILL.md"), "utf8")).toBe(`---\nname: cove-notes\ndescription: The person's notes\n---\n\n${PLUGIN_SKILL_MARKER}\n\n# Notes\n`);
      expect(await sync([{ ...notes, text: notes.text.replace("# Notes", "# New") }])).toBe("repaired");
      expect(await readdir(join(home, "skills"))).toEqual(["cove-notes"]);
      expect(await readFile(join(home, "skills", "cove-notes", "SKILL.md"), "utf8")).toContain("# New");
      expect(await sync([])).toBe("repaired");
      expect(await readdir(join(home, "skills"))).toEqual([]);
    }
    expect(await reconcilePluginSkillsOf("shell", [notes], { homeDir })).toBeUndefined();
  }));

test("skills of the person's and of Cove itself are never touched", () =>
  withHome(async (homeDir) => {
    const skills = join(homeDir, ".claude", "skills");
    await mkdir(join(skills, "cove-flow"), { recursive: true });
    await writeFile(join(skills, "cove-flow", "SKILL.md"), "# mine");
    const clock = { now: () => 2000 };
    await reconcileAgentFiles({ homeDir, bin: join(homeDir, "cove"), clock }, "install");
    const sync = async (plugins: (typeof notes)[]) => (await reconcilePluginSkillsOf("claude-code", plugins, { homeDir }))?.state;
    expect(await sync([{ ...notes, plugin: "flow" }])).toBe("conflict");
    expect(await sync([{ ...notes, plugin: "plugin-creator" }])).toBe("conflict");
    expect(await sync([notes])).toBe("repaired");
    expect(await readFile(join(skills, "cove-flow", "SKILL.md"), "utf8")).toBe("# mine");
    expect((await readdir(skills)).sort()).toEqual(["cove", "cove-flow", "cove-notes", "cove-plugin-creator"]);
    await reconcileAgentFiles({ homeDir, bin: join(homeDir, "cove"), clock }, "uninstall");
    expect(await readdir(skills)).toEqual(["cove-flow"]);
  }));
