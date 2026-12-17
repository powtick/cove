/**
 * Claude Code's tools as ABP tool calls: the normalized kind, a one-line
 * title, the files a call touches and the result blocks its records allow.
 * Results come only from the agent's own records (the tool result line, the
 * `PostToolUse` hook); exit codes are never read out of text.
 */
import { bounded, type PathScope, scopedPath } from "@agent-bridge/adapter";
import type { JsonValue, Path, TodoEntry, ToolContent, ToolKind } from "@agent-bridge/protocol";
import { isJsonObject } from "@agent-bridge/protocol";

import { shorten, str } from "./records.js";

const firstLine = (text: string): string => text.split("\n", 1)[0]!.trim();
/** Longest title a call gets before it is cut. */
const TITLE_MAX = 120;

/** The server and tool of an MCP tool name (`mcp__<server>__<tool>`). */
export function mcpName(name: string): { server: string; tool: string } | undefined {
  const match = /^mcp__(.+?)__(.+)$/.exec(name);
  return match ? { server: match[1]!, tool: match[2]! } : undefined;
}

/** Tools that write the to-do list. */
export const TODO_TOOLS: ReadonlySet<string> = new Set(["TodoWrite", "TaskCreate", "TaskUpdate"]);

const KINDS: Readonly<Record<string, ToolKind>> = {
  Monitor: "monitor",
  Bash: "execute",
  PowerShell: "execute",
  Read: "read",
  Write: "edit",
  Edit: "edit",
  MultiEdit: "edit",
  NotebookEdit: "edit",
  Glob: "search",
  Grep: "search",
  LS: "search",
  WebFetch: "fetch",
  WebSearch: "web_search",
  Agent: "task",
  Task: "task",
  TodoWrite: "todo",
  TaskCreate: "todo",
  TaskUpdate: "todo",
  ExitPlanMode: "plan",
  AskUserQuestion: "question",
};

/** The normalized kind of a tool. */
export function toolKind(name: string): ToolKind {
  return KINDS[name] ?? "other";
}

/** A one-line title for a call. */
export function toolTitle(name: string, input: JsonValue, scope: PathScope): string {
  const i = isJsonObject(input) ? input : {};
  const path = str(i.file_path) ?? str(i.notebook_path) ?? str(i.path);
  const shown = path === undefined ? undefined : scopedPath(path, scope).path;
  switch (name) {
    case "Monitor":
      return `Monitor ${shorten(str(i.description) ?? str(i.command) ?? "stream", TITLE_MAX)}`;
    case "Bash":
    case "PowerShell": {
      const command = str(i.command);
      return command === undefined ? name : `Run ${shorten(firstLine(command), TITLE_MAX)}`;
    }
    case "Read":
      return shown === undefined ? "Read" : `Read ${shown}`;
    case "Write":
      return shown === undefined ? "Write" : `Write ${shown}`;
    case "Edit":
    case "MultiEdit":
    case "NotebookEdit":
      return shown === undefined ? "Edit" : `Edit ${shown}`;
    case "Glob":
      return str(i.pattern) === undefined ? "Find files" : `Find ${shorten(str(i.pattern)!, TITLE_MAX)}`;
    case "Grep":
      return str(i.pattern) === undefined ? "Search" : `Search ${shorten(str(i.pattern)!, TITLE_MAX)}`;
    case "WebFetch":
      return str(i.url) === undefined ? "Fetch" : `Fetch ${shorten(str(i.url)!, TITLE_MAX)}`;
    case "WebSearch":
      return str(i.query) === undefined ? "Search the web" : `Search the web: ${shorten(str(i.query)!, TITLE_MAX)}`;
    case "Agent":
    case "Task":
      return str(i.description) ?? "Sub-agent";
    case "TodoWrite":
    case "TaskCreate":
    case "TaskUpdate":
      return "Update to-dos";
    case "ExitPlanMode":
      return "Plan";
    case "AskUserQuestion": {
      const first = Array.isArray(i.questions) && isJsonObject(i.questions[0]) ? str(i.questions[0].question) : undefined;
      return first === undefined ? "Question" : shorten(first, TITLE_MAX);
    }
    case "Skill":
      return str(i.skill) === undefined ? "Skill" : `Use skill ${str(i.skill)}`;
    case "ToolSearch":
      return "Load tools";
    default: {
      const mcp = mcpName(name);
      return mcp ? `${mcp.server}: ${mcp.tool}` : name;
    }
  }
}

/** Tools whose call touches the files it names. */
const FILE_TOOLS: ReadonlySet<string> = new Set(["Read", "Write", "Edit", "MultiEdit", "NotebookEdit"]);

/** The files a call touches. */
export function toolLocations(name: string, input: JsonValue, scope: PathScope): { path: Path }[] | undefined {
  if (!isJsonObject(input) || !FILE_TOOLS.has(name)) return undefined;
  const path = str(input.file_path) ?? str(input.notebook_path);
  return path === undefined ? undefined : [{ path: scopedPath(path, scope) }];
}

/** The text a tool result carried to the model: a string, or the text blocks of a list. */
export function resultText(content: JsonValue | undefined): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .flatMap((block) => {
      if (!isJsonObject(block)) return [];
      if (block.type === "text" && typeof block.text === "string") return [block.text];
      // Tools loaded by a search come back as references.
      if (block.type === "tool_reference" && typeof block.tool_name === "string") return [block.tool_name];
      return [];
    })
    .join("\n");
}

/** A unified diff from Claude Code's structured patch (hunks with `-`, `+` and ` ` lines). */
function unifiedDiff(path: string, hunks: JsonValue | undefined): string | undefined {
  if (!Array.isArray(hunks) || hunks.length === 0) return undefined;
  const out = [`--- a/${path}`, `+++ b/${path}`];
  for (const hunk of hunks) {
    if (!isJsonObject(hunk) || !Array.isArray(hunk.lines)) return undefined;
    const n = (v: JsonValue | undefined) => (typeof v === "number" ? v : 0);
    out.push(`@@ -${n(hunk.oldStart)},${n(hunk.oldLines)} +${n(hunk.newStart)},${n(hunk.newLines)} @@`);
    for (const line of hunk.lines) if (typeof line === "string") out.push(line);
  }
  return `${out.join("\n")}\n`;
}

/**
 * Result blocks of a finished call, from the structured result the agent
 * recorded (`toolUseResult` on the result line, `tool_response` in the hook).
 */
export function toolContent(name: string, input: JsonValue, result: JsonValue | undefined, scope: PathScope, fullOutput?: string): ToolContent[] {
  const i = isJsonObject(input) ? input : {};
  const r = isJsonObject(result) ? result : undefined;
  switch (name) {
    case "Monitor":
    case "Bash":
    case "PowerShell": {
      const command = str(i.command);
      if (command === undefined) return [];
      const stdout = str(r?.stdout) ?? "";
      const stderr = str(r?.stderr) ?? "";
      // The full output, when the agent saved it to a file (the result itself keeps only its start).
      const output = fullOutput ?? [stdout, stderr].filter((t) => t !== "").join("\n");
      return [{ type: "command", command, ...(r || fullOutput !== undefined ? { output: bounded(output) } : {}) }];
    }
    case "Write":
    case "Edit":
    case "MultiEdit": {
      const path = str(r?.filePath) ?? str(i.file_path);
      if (path === undefined) return [];
      const shown = scopedPath(path, scope);
      const created = r?.type === "create" || (name === "Write" && r !== undefined && r.originalFile === null);
      const patch = unifiedDiff(shown.path, r?.structuredPatch);
      if (patch !== undefined) return [{ type: "diff", path: shown, change: created ? "add" : "modify", patch: bounded(patch) }];
      if (name === "Write") {
        const content = str(i.content);
        return content === undefined ? [] : [{ type: "diff", path: shown, change: created ? "add" : "modify", new_text: bounded(content) }];
      }
      const oldText = str(i.old_string);
      const newText = str(i.new_string);
      if (oldText === undefined && newText === undefined) return [];
      return [{ type: "diff", path: shown, change: "modify", ...(oldText === undefined ? {} : { old_text: bounded(oldText) }), ...(newText === undefined ? {} : { new_text: bounded(newText) }) }];
    }
    case "Glob": {
      const names = Array.isArray(r?.filenames) ? r.filenames.filter((f): f is string => typeof f === "string") : undefined;
      return names === undefined ? [] : [{ type: "matches", items: names.map((f) => ({ path: scopedPath(f, scope) })) }];
    }
    case "Grep": {
      const names = Array.isArray(r?.filenames) ? r.filenames.filter((f): f is string => typeof f === "string") : undefined;
      return names === undefined || names.length === 0 ? [] : [{ type: "matches", items: names.map((f) => ({ path: scopedPath(f, scope) })) }];
    }
    default:
      return [];
  }
}

/** To-do entries of a `TodoWrite` input (the whole list). */
export function todoWriteEntries(input: JsonValue): TodoEntry[] | undefined {
  if (!isJsonObject(input) || !Array.isArray(input.todos)) return undefined;
  const entries = input.todos.flatMap((t) => {
    if (!isJsonObject(t)) return [];
    const text = str(t.content) ?? str(t.subject);
    if (!text?.trim()) return [];
    return [{ ...(str(t.id) === undefined ? {} : { id: str(t.id)! }), text, status: todoStatus(str(t.status)), ...(str(t.activeForm) === undefined ? {} : { active_text: str(t.activeForm)! }) }];
  });
  return entries.length === input.todos.length ? entries : undefined;
}

/** An entry status the protocol knows. */
export function todoStatus(status: string | undefined): TodoEntry["status"] {
  return status === "in_progress" || status === "completed" || status === "pending" ? status : status === "deleted" || status === "cancelled" ? "cancelled" : "pending";
}
