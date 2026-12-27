// The skills that come with the domain's plugins, put into an agent's collection before Cove starts it
// (docs/architecture/plugins.md §4). Their own marker tells them from the skills Cove writes itself.
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import type { PluginSkill } from "../../ops/index.js";
import { errnoCode } from "../../platform/safe-fs.js";
import type { AgentFileStatus } from "../../shared/schemas/device.js";
import { type SkillState, settleSkills } from "./skill.js";

export const PLUGIN_SKILL_MARKER = "<!-- from a Cove plugin; local edits are overwritten -->";
/** In front of the plugin's short name, so that it cannot be a skill of the person's by accident. */
const PREFIX = "cove-";

/** The skill as an agent finds it: named like its folder, and marked. */
export function renderSkill({ plugin, text }: PluginSkill): string {
  return text.replace(/^---\n([\s\S]*?)\n---\n/, (_, header: string) => {
    const lines = header.split("\n").filter((line) => !/^name:/.test(line));
    return `---\nname: ${PREFIX}${plugin}\n${lines.join("\n")}\n---\n\n${PLUGIN_SKILL_MARKER}\n`;
  });
}

/** Skill folders that may be a plugin's; the marker inside decides. */
async function present(home: string): Promise<string[]> {
  try {
    return (await readdir(join(home, "skills"))).filter((name) => name.startsWith(PREFIX));
  } catch (error) {
    if (errnoCode(error) === "ENOENT") return [];
    throw error;
  }
}

/** Has the agent whose files are in `home` know exactly these plugin skills. A folder that is not a plugin's stays as it is. */
export async function reconcilePluginSkills(agent: string, home: string, skills: readonly PluginSkill[]): Promise<AgentFileStatus> {
  return settleSkills(agent, home, async (settle) => {
    const states: SkillState[] = [];
    for (const skill of skills) states.push(await settle(PREFIX + skill.plugin, renderSkill(skill), "install", PLUGIN_SKILL_MARKER));
    const wanted = new Set(skills.map((skill) => PREFIX + skill.plugin));
    for (const name of await present(home)) {
      if (wanted.has(name)) continue;
      const gone = await settle(name, "", "uninstall", PLUGIN_SKILL_MARKER);
      if (gone.state !== "conflict") states.push(gone);
    }
    return states;
  });
}
