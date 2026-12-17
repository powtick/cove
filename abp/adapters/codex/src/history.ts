/**
 * Codex's sessions on this machine (`bridge.import@1`) and its slash
 * commands (`session.commands@1`).
 *
 * Rollout files are `$CODEX_HOME/sessions/<yyyy>/<mm>/<dd>/rollout-<time>-<thread>.jsonl`:
 * the bridge lists the sessions directory and goes down into the year,
 * month and day directories. A file of a thread's later segment (after a
 * rewind) or of a sub-agent or a review is not a session of its own. The
 * indexes that list every session of the machine (`session_index.jsonl`,
 * `history.jsonl`, the state database) are never read.
 */
import { type CommandSource, type HistorySource, jsonLines, type NativeSessionInfo, underHome } from "@agent-bridge/adapter";
import { isJsonObject, type JsonObject, type SlashCommand } from "@agent-bridge/protocol";

import { codexHome } from "./hooks.js";
import { contentText, obj, rolloutName, shorten, str } from "./records.js";

/** Where Codex keeps rollout files. */
export function sessionsDir(home: string, facts?: Readonly<Record<string, string>>): string {
  return underHome(codexHome(home, facts), "sessions");
}

/** The first line of a user message the user typed. */
function userText(line: JsonObject): string | undefined {
  const payload = obj(line.payload);
  const item = obj(payload?.item);
  if (line.type !== "event_msg" || payload?.type !== "item_completed" || item?.type !== "UserMessage") return undefined;
  const text = contentText(item.content).trim();
  return text === "" ? undefined : shorten(text.split("\n", 1)[0]!.trim(), 80);
}

export const history: HistorySource = {
  roots: ({ home, env }) => [sessionsDir(home, env.facts)],
  classify(path) {
    if (/[\\/]sessions(?:[\\/]\d{4}(?:[\\/]\d{2}(?:[\\/]\d{2})?)?)?$/.test(path)) return /[\\/]sessions$/.test(path) ? "other" : "directory";
    const name = rolloutName(path);
    return name && name.segment === undefined ? "session" : "other";
  },
  summarize(head, tail) {
    const lines = jsonLines(head);
    const meta = lines.find((l) => l.type === "session_meta");
    const payload = obj(meta?.payload);
    const native = str(payload?.id);
    if (!payload || native === undefined) return undefined;
    // A sub-agent's or a review's thread belongs to the session that started it.
    const source = payload.source;
    if (isJsonObject(source) && source.subagent !== undefined) return undefined;
    const all = [...lines, ...jsonLines(tail)];
    const stamps = all.flatMap((l) => (str(l.timestamp) ? [str(l.timestamp)!] : []));
    if (stamps.length === 0) return undefined;
    const title = all.map(userText).find((t) => t !== undefined);
    const cwd = str(payload.cwd);
    const info: NativeSessionInfo = {
      native_id: native,
      ...(cwd === undefined ? {} : { cwd }),
      ...(title === undefined ? {} : { title }),
      created_at: str(payload.timestamp) ?? stamps.reduce((a, b) => (a < b ? a : b)),
      last_activity_at: stamps.reduce((a, b) => (a > b ? a : b)),
      // `codex resume <id>` continues it (from its latest segment).
      resumable: true,
    };
    return info;
  },
};

// ------------------------------------------------------------------ slash commands

/** Built-in commands of Codex 0.167, as its `/` menu lists them; `interactive` ones open a picker, a panel or a view. */
const BUILTIN: readonly (readonly [string, string, boolean])[] = [
  ["agents", "Open the agent command center", true],
  ["approve", "Approve one retry of a recent auto-review denial", true],
  ["archive", "Archive this session", true],
  ["cd", "Change the current working directory", true],
  ["clear", "Clear the terminal and start a new chat", false],
  ["compact", "Summarize the conversation to prevent hitting the context limit", false],
  ["config", "Configure Codex preferences", true],
  ["copy", "Copy the last response or part of it", true],
  ["daemon", "Manage the local background server", true],
  ["delete", "Permanently delete this session", true],
  ["diff", "Show the git diff (including untracked files)", false],
  ["exit", "Exit Codex", false],
  ["experimental", "Toggle experimental features", true],
  ["export", "Export the conversation as Markdown", true],
  ["fast", "Toggle the faster service tier", true],
  ["feedback", "Send logs to the maintainers", true],
  ["fork", "Fork the current chat", true],
  ["goal", "Set or view the goal for a long-running task", false],
  ["hooks", "View and manage lifecycle hooks", true],
  ["ide", "Include context from the IDE", true],
  ["import", "Import setup and chats from another agent", true],
  ["init", "Create an AGENTS.md file with instructions for Codex", false],
  ["keymap", "Remap TUI shortcuts", true],
  ["logout", "Log out of Codex", true],
  ["mcp", "List MCP tools", true],
  ["memories", "Configure memory use and generation", true],
  ["mention", "Mention a file", true],
  ["model", "Choose the model and reasoning effort", true],
  ["new", "Start a new chat", true],
  ["permissions", "Choose what Codex is allowed to do", true],
  ["pets", "Choose or hide the terminal pet", true],
  ["plan", "Switch to plan mode", true],
  ["plugins", "Browse plugins", true],
  ["presets", "Run or save reusable prompts and slash commands", true],
  ["ps", "List background terminals", true],
  ["pwd", "Show the current working directory", false],
  ["quit", "Exit Codex", false],
  ["raw", "Toggle raw scrollback mode", true],
  ["recap", "Summarize the current conversation now", false],
  ["rename", "Rename the current thread", false],
  ["resume", "Resume a saved chat", true],
  ["review", "Review the current changes and find issues", true],
  ["side", "Start a side conversation in an ephemeral fork", true],
  ["skills", "Use skills", true],
  ["status", "Show the session configuration and token usage", false],
  ["statusline", "Configure the status line", true],
  ["stop", "Stop all background terminals", false],
  ["subagents", "Switch between this session's sub-agents", true],
  ["theme", "Choose a syntax highlighting theme", true],
  ["title", "Configure the terminal title", true],
  ["tui", "Choose the TUI mode for the next launch", true],
  ["usage", "View account usage", true],
  ["vim", "Toggle Vim mode for the input box", true],
  ["voice", "Start or stop voice input", true],
  ["warnings", "View retained warnings", true],
  ["worktree", "Start or continue a conversation in a new worktree", true],
];

/** Codex 0.167 shows no command files in its `/` menu (prompts in `$CODEX_HOME/prompts` do not appear): only the built-in commands. */
export const commands: CommandSource = {
  builtin: (): SlashCommand[] => BUILTIN.map(([name, description, interactive]) => ({ name, description, source: "builtin", ...(interactive ? { interactive: true } : {}) })),
};
