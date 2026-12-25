/**
 * Claude Code's sessions on this machine (`bridge.import@1`) and its slash
 * commands (`session.commands@1`).
 *
 * Session records are `<config>/projects/<project>/<session id>.jsonl`, one
 * directory per working directory: the bridge lists the projects directory,
 * goes down into each project directory, and summarizes every session file
 * from its first and last lines. The file that indexes every prompt of the
 * machine (`history.jsonl`) is never read.
 */
import { baseName, type CommandSource, type HistorySource, jsonLines, type NativeSessionInfo, underHome } from "@agent-bridge/adapter";
import { type SlashCommand, utf8Decode } from "@agent-bridge/protocol";

import { shorten, str, taskNotification, userLine } from "./records.js";

/** Where Claude Code keeps session record files (`CLAUDE_CONFIG_DIR`, when the product sets one, comes as the `claude_config_dir` fact). */
export function projectsDir(home: string, configDir?: string): string {
  return underHome(configDir ?? home, configDir === undefined ? ".claude/projects" : "projects");
}

/** A session's record file: `<projects>/<project>/<session>.jsonl`. */
const SESSION_FILE = /[\\/]projects[\\/][^\\/]+[\\/][^\\/.][^\\/]*\.jsonl$/;
/** A project directory: `<projects>/<project>` (a name, not a file of the projects directory itself). */
const PROJECT_DIR = /[\\/]projects[\\/][^\\/.][^\\/]*$/;

const firstLine = (text: string, max = 80): string => shorten(text.split("\n", 1)[0]!.trim(), max);

export const history: HistorySource = {
  roots: ({ home, env }) => [projectsDir(home, env.facts?.claude_config_dir)],
  // A session's own directory (sub-agents, saved outputs) is one level further down: neither.
  classify: (path) => (SESSION_FILE.test(path) ? "session" : PROJECT_DIR.test(path) ? "directory" : "other"),
  summarize(head, tail) {
    const lines = jsonLines(head);
    const last = jsonLines(tail);
    const all = [...lines, ...last];
    const native = all.map((l) => str(l.sessionId)).find((s) => s !== undefined);
    if (native === undefined) return undefined;
    const stamps = all.flatMap((l) => (str(l.timestamp) ? [str(l.timestamp)!] : []));
    if (stamps.length === 0) return undefined;
    const cwd = lines.map((l) => str(l.cwd)).find((c) => c !== undefined);
    const named = all.filter((l) => l.type === "custom-title" || l.type === "ai-title").at(-1);
    let title = named ? (str(named.customTitle) ?? str(named.aiTitle)) : undefined;
    if (title === undefined) {
      for (const line of lines) {
        // A meta line is never what the user typed, also when it starts a turn (a schedule that came due).
        if (line.type !== "user" || line.isSidechain === true || line.isMeta === true) continue;
        const parsed = userLine(line);
        if ((parsed.kind === "prompt" || parsed.kind === "command") && taskNotification(parsed.text) === undefined) {
          title = firstLine(parsed.text);
          break;
        }
      }
    }
    const info: NativeSessionInfo = {
      native_id: native,
      ...(cwd === undefined ? {} : { cwd }),
      ...(title === undefined ? {} : { title }),
      created_at: stamps.reduce((a, b) => (a < b ? a : b)),
      last_activity_at: stamps.reduce((a, b) => (a > b ? a : b)),
      // `claude --resume <id>` in the same working directory continues it.
      resumable: true,
    };
    return info;
  },
};

// ------------------------------------------------------------------ slash commands

/** Built-in commands of Claude Code 2.1, as its `/` menu offers them; `interactive` ones open a picker or panel. */
const BUILTIN: readonly (readonly [string, string, boolean])[] = [
  ["add-dir", "Add a working directory", true],
  ["agents", "Manage sub-agents", true],
  ["clear", "Start over with an empty context", false],
  ["compact", "Summarize the conversation to free context", false],
  ["config", "Open the settings", true],
  ["context", "Show the context usage", false],
  ["cost", "Show the cost and usage of the session", true],
  ["effort", "Set the reasoning effort", true],
  ["exit", "Leave Claude Code", false],
  ["export", "Export the conversation", true],
  ["goal", "Set a goal to work towards until it is met", false],
  ["help", "Show help and the commands", true],
  ["hooks", "Manage hooks", true],
  ["init", "Write a CLAUDE.md for the project", false],
  ["mcp", "Manage MCP servers", true],
  ["memory", "Edit memory files", true],
  ["model", "Choose the model", true],
  ["permissions", "Manage permission rules", true],
  ["plan", "Enter plan mode", true],
  ["rename", "Rename the session", false],
  ["resume", "Resume another session", true],
  ["review", "Review the changes", false],
  ["rewind", "Rewind the conversation or the code", true],
  ["security-review", "Review the pending changes for security issues", false],
  ["status", "Show the status: version, model, account", true],
  ["tasks", "List the background tasks", true],
  ["usage", "Show the plan usage and limits", true],
];

const COMMAND_NAME = /^[a-z0-9][a-z0-9_-]*$/;

/** A command file: `<name>.md`, with an optional front matter giving its description and argument hint. */
function parseCommand(path: string, content: Uint8Array): SlashCommand | undefined {
  const file = baseName(path);
  if (!file.endsWith(".md") || file.startsWith(".")) return undefined;
  const name = file.slice(0, -3);
  if (!COMMAND_NAME.test(name)) return undefined;
  const text = utf8Decode(content);
  let body = text;
  const meta: Record<string, string> = {};
  if (text.startsWith("---\n")) {
    const end = text.indexOf("\n---", 4);
    if (end > 0) {
      for (const line of text.slice(4, end).split("\n")) {
        const at = line.indexOf(":");
        if (at > 0)
          meta[line.slice(0, at).trim()] = line
            .slice(at + 1)
            .trim()
            .replace(/^["']|["']$/g, "");
      }
      body = text.slice(text.indexOf("\n", end + 1) + 1);
    }
  }
  const description =
    meta.description ??
    body
      .split("\n")
      .map((l) => l.replace(/^#+\s*/, "").trim())
      .find((l) => l !== "");
  const hint = meta["argument-hint"];
  return { name, ...(description ? { description } : {}), ...(hint ? { input_hint: hint } : {}), source: "user" };
}

export const commands: CommandSource = {
  builtin: () => BUILTIN.map(([name, description, interactive]) => ({ name, description, source: "builtin", ...(interactive ? { interactive: true } : {}) })),
  dirs: ({ home, env, cwd }) => [underHome(env.facts?.claude_config_dir ?? underHome(home, ".claude"), "commands"), ...(cwd === undefined ? [] : [underHome(cwd, ".claude/commands")])],
  parse: parseCommand,
};
