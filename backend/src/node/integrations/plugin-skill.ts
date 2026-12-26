// The skill for writing plugins. Its text is the one this repository uses itself; an agent elsewhere gets a marked copy.
import skill from "../../../../.claude/skills/cove-plugin-creator/SKILL.md" with { type: "text" };
import { SKILL_MARKER } from "../../ops/cli-reference.js";

export function renderPluginSkill(): string {
  return skill.replace(/^---\n[\s\S]*?\n---\n/, (front) => `${front}\n${SKILL_MARKER}\n`);
}
