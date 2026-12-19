import type { Turn } from "../conversation";

/** Only the goal label reads text as its argument. An empty argument clears the goal.
 * Other commands keep the submitted text so a refused sample turn can be sent again. */
export function commandLine(text: string): Pick<Turn, "command" | "text"> {
  const trimmed = text.trim();
  const word = trimmed.split(/\s+/, 1)[0];
  if (word === "/goal") return { command: "goal", text: trimmed.slice(word.length).trim() };
  if (word === "/compact") return { command: "compact", text };
  if (word === "/clear") return { command: "clear", text };
  return { text };
}
