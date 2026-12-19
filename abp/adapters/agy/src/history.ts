/**
 * agy's conversations on this machine (`bridge.import@1`) and its slash
 * commands (`session.commands@1`).
 *
 * Each conversation has a directory `~/.gemini/antigravity-cli/brain/<id>/`
 * whose record file is `.system_generated/logs/transcript_full.jsonl`: the
 * bridge lists the brain directory and goes down to the record files. The
 * record names neither the conversation nor its working directory: the id
 * is the directory's name. A sub-agent's conversation (it starts with the
 * message of the agent that started it) is not a session of its own. The
 * indexes that list every conversation of the machine
 * (`conversation_summaries.db`, `history.jsonl`, the `conversations/`
 * databases) are never read.
 */
import { type CommandSource, type HistorySource, joinPath, jsonLines, type NativeSessionInfo, underHome } from "@agent-bridge/adapter";
import type { SlashCommand } from "@agent-bridge/protocol";

import { shorten, str, systemMessage, userInput } from "./records.js";

/** Where agy keeps one directory per conversation. */
export function brainDir(home: string): string {
  return underHome(home, ".gemini/antigravity-cli/brain");
}

/** The record file of a conversation: the complete one (the short `transcript.jsonl` next to it cuts long fields). */
export function transcriptPath(home: string, conversation: string): string {
  return joinPath(brainDir(home), conversation, ".system_generated/logs/transcript_full.jsonl");
}

/** The end of every record file's path. */
export const RECORD_FILE = "/.system_generated/logs/transcript_full.jsonl";

/** A conversation's directory name (agy's ids are UUIDs). */
const ID = "[^/\\\\]+";
/** A conversation's directory and the directories on the way to its record file (either separator). */
const CONVERSATION_DIR = new RegExp(`[\\\\/]brain[\\\\/]${ID}([\\\\/]\\.system_generated([\\\\/]logs)?)?$`);
/** A record file's path (either separator). */
const RECORD_PATH = new RegExp(`[\\\\/]brain[\\\\/](${ID})[\\\\/]\\.system_generated[\\\\/]logs[\\\\/]transcript_full\\.jsonl$`);

/** The conversation a record file belongs to. */
export function conversationOfPath(path: string): string | undefined {
  return RECORD_PATH.exec(path)?.[1];
}

export const history: HistorySource = {
  roots: ({ home }) => [brainDir(home)],
  classify(path) {
    if (CONVERSATION_DIR.test(path)) return "directory";
    return conversationOfPath(path) === undefined ? "other" : "session";
  },
  summarize(head, tail, path) {
    const native = path === undefined ? undefined : conversationOfPath(path);
    if (native === undefined) return undefined;
    const lines = jsonLines(head);
    const first = lines[0];
    if (!first) return undefined;
    // A sub-agent's conversation starts with its task, a message from the agent that started it.
    if (first.type === "SYSTEM_MESSAGE" && /^[0-9a-f-]{36}$/.test(systemMessage(first).sender ?? "")) return undefined;
    // A short file comes as the same buffer twice: its lines are read once.
    const all = tail === head ? lines : [...lines, ...jsonLines(tail)];
    const stamps = all.flatMap((l) => (str(l.created_at) ? [str(l.created_at)!] : []));
    if (stamps.length === 0) return undefined;
    const prompt = all
      .filter((l) => l.type === "USER_INPUT")
      .map((l) => userInput(l).text.trim())
      .find((t) => t !== "" && !t.startsWith("/"));
    const info: NativeSessionInfo = {
      native_id: native,
      ...(prompt === undefined ? {} : { title: shorten(prompt.split("\n", 1)[0]!, 80) }),
      created_at: stamps.reduce((a, b) => (a < b ? a : b)),
      last_activity_at: stamps.reduce((a, b) => (a > b ? a : b)),
      // `agy --conversation <id>` continues it.
      resumable: true,
    };
    return info;
  },
};

// ------------------------------------------------------------------ slash commands

/**
 * Built-in commands of agy 1.5.21 as its `/` menu lists them (aliases in
 * the description); `interactive` ones open a picker, a panel or a view.
 * `/compact` is not in the menu but runs. The skills agy brings along are
 * listed as skills.
 */
const BUILTIN: readonly (readonly [string, string, boolean, ("builtin" | "skill")?])[] = [
  ["add-dir", "Add a directory to the workspace", false],
  ["agents", "List available custom agents", true],
  ["agy-customizations", "Guide and reference for customizing the CLI", false, "skill"],
  ["antigravity-guide", "Guide, quick reference and sitemap of the CLI", false, "skill"],
  ["artifact", "View and review artifacts", true],
  ["automation", "Interactive guide to design and create a scheduled background automation", false, "skill"],
  ["btw", "Ask a side question without interrupting the current task", false],
  ["changelog", "Show release notes and changes", true],
  ["clear", "Clear conversation and start a new one (/new)", false],
  ["codesearch", "Search code in the workspace (/cs)", false],
  ["compact", "Summarize the conversation to free context", false],
  ["config", "Open settings panel (/settings)", true],
  ["context", "Visualize current context usage", true],
  ["copy", "Copy the last planner response to the clipboard", false],
  ["credits", "Show remaining credits and purchase link", true],
  ["diff", "View uncommitted changes and per-turn diffs", true],
  ["effort", "Set the reasoning effort", true],
  ["exit", "Exit the CLI (/quit)", false],
  ["feedback", "Submit qualitative feedback to improve the agent", true],
  ["fork", "Create a branch of the current conversation at this point (/branch)", false],
  ["help", "Show available commands and keybindings", true],
  ["hooks", "Manage hook configurations for tool events", true],
  ["keybindings", "Set custom keybindings", true],
  ["logout", "Log out", true],
  ["mcp", "Manage MCP servers", true],
  ["migrate-agent-settings", "Migrate MCP servers, skills, slash commands and sub-agents from other agents", false, "skill"],
  ["migrate-workflows", "Migrate legacy workflows to skills", false, "skill"],
  ["model", "Set a model, or run a single prompt on another model", true],
  ["open", "Open a file or view opened or edited files", true],
  ["permissions", "Manage tool permissions", true],
  ["projects", "Create and edit projects", true],
  ["record", "Dictate a prompt using your microphone", true],
  ["remote-control", "Turn on remote control for this session (off to disable)", true],
  ["rename", "Rename the current conversation", false],
  ["resume", "Browse and resume past conversations (/switch)", true],
  ["rewind", "Rewind conversation to a previous message (/undo)", true],
  ["run-workflow", "How to write and run a dynamic workflow script", false, "skill"],
  ["skills", "List available skills", true],
  ["statusline", "Toggle the statusline", true],
  ["tasks", "View background tasks", true],
  ["thinking", "Toggle streaming the model's full thinking in the transcript", false],
  ["title", "Toggle custom terminal window title", false],
  ["usage", "View model quota usage (/quota)", true],
  ["voice", "Dictate a prompt or talk with the agent by voice", true],
];

/** agy's `/` menu shows no command files (workflow files became skills, which are directories): only the built-in commands. */
export const commands: CommandSource = {
  builtin: (): SlashCommand[] => BUILTIN.map(([name, description, interactive, source]) => ({ name, description, source: source ?? "builtin", ...(interactive ? { interactive: true } : {}) })),
};
