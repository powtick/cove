/**
 * What Codex 0.167 writes into its session records (rollout files) and
 * hook payloads, as tables of every type the recordings showed, and the
 * small readers the decoder shares with the history and screen code.
 *
 * A rollout line is `{timestamp, ordinal, type, payload}`; `ordinal`
 * counts on across the files of one thread (a rewind starts a new segment
 * file that refers back to a prefix of the previous one). The main tool,
 * `exec`, is a JavaScript cell that calls nested tools
 * (`tools.exec_command({cmd: …})`, `tools.apply_patch("…")`, MCP tools);
 * the nested calls are reported as `item_completed` items and by the tool
 * hooks, with ids of their own.
 */
import { optionId, parseAgentVersion, versionInRange } from "@agent-bridge/adapter";
import { type InteractionOption, isJsonObject, type JsonObject, type JsonValue, type TodoEntry } from "@agent-bridge/protocol";

/** How the decoder treats each kind of record. */
export type Handling = "decoded" | "settings" | "ignored";

/** Line types (`type`) and, for `response_item`, `event_msg` and `retained_context`, their payload types. */
export const LINE_TYPES: Readonly<Record<string, Handling>> = {
  session_meta: "decoded",
  turn_context: "settings",
  world_state: "ignored",
  compacted: "decoded",
  token_usage_record: "decoded",
  inter_agent_communication_metadata: "ignored",
  "response_item/message": "decoded",
  "response_item/additional_tools": "ignored",
  "response_item/custom_tool_call": "decoded",
  "response_item/custom_tool_call_output": "decoded",
  "response_item/function_call": "decoded",
  "response_item/function_call_output": "decoded",
  "response_item/reasoning": "ignored",
  "response_item/configuration_update": "settings",
  "response_item/agent_message": "ignored",
  "response_item/web_search_call": "decoded",
  "retained_context/verified_answer": "decoded",
  "event_msg/task_started": "decoded",
  "event_msg/task_complete": "decoded",
  "event_msg/turn_aborted": "decoded",
  "event_msg/item_completed": "decoded",
  "event_msg/item_started": "ignored",
  "event_msg/thread_settings_applied": "settings",
  "event_msg/token_count": "decoded",
  "event_msg/thread_goal_updated": "decoded",
  "event_msg/error": "decoded",
};

/** Item types of `event_msg/item_completed`. */
export const ITEM_TYPES: Readonly<Record<string, Handling>> = {
  UserMessage: "decoded",
  AgentMessage: "decoded",
  Reasoning: "decoded",
  Plan: "decoded",
  CommandExecution: "decoded",
  FileChange: "decoded",
  McpToolCall: "decoded",
  WebSearch: "decoded",
  ContextCompaction: "decoded",
  SubAgentActivity: "decoded",
  CollabAgentToolCall: "ignored",
  EnteredReviewMode: "decoded",
  ExitedReviewMode: "decoded",
  HookPrompt: "decoded",
  ImageView: "ignored",
};

/** Hook events Codex 0.167 has. */
export const HOOK_EVENTS: Readonly<Record<string, Handling>> = {
  SessionStart: "decoded",
  UserPromptSubmit: "decoded",
  PreModelRequest: "ignored",
  PostModelRequest: "ignored",
  PreToolUse: "decoded",
  PermissionRequest: "decoded",
  PostToolUse: "decoded",
  Stop: "decoded",
  Interrupt: "decoded",
  PreCompact: "decoded",
  PostCompact: "decoded",
  SubagentStart: "decoded",
  SubagentStop: "decoded",
  SessionEnd: "decoded",
};

/** The key a line is looked up by in {@link LINE_TYPES}. */
export function lineKey(line: JsonObject): string {
  const type = str(line.type) ?? "";
  const payload = obj(line.payload);
  return type === "response_item" || type === "event_msg" || type === "retained_context" ? `${type}/${str(payload?.type) ?? ""}` : type;
}

// ------------------------------------------------------------------ small readers

export const str = (value: JsonValue | undefined): string | undefined => (typeof value === "string" ? value : undefined);
export const num = (value: JsonValue | undefined): number | undefined => (typeof value === "number" && Number.isFinite(value) ? value : undefined);
export const obj = (value: JsonValue | undefined): JsonObject | undefined => (isJsonObject(value) ? value : undefined);
export const arr = (value: JsonValue | undefined): JsonValue[] => (Array.isArray(value) ? value : []);

/** Text cut to `max` characters with `…`. */
export function shorten(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/** The checklist supplied to update_plan is a complete replacement, including an empty list. */
export function planEntries(value: JsonValue | undefined): TodoEntry[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const entries: TodoEntry[] = [];
  for (const entry of value) {
    const fields = obj(entry);
    const text = str(fields?.step)?.trim();
    const status = str(fields?.status);
    if (!text || !status) return undefined;
    const active = str(fields?.active_text);
    entries.push({ text, status, ...(active && { active_text: active }) });
  }
  return entries;
}

/** A delivery may ask several questions. The message remains readable if its structure is incomplete. */
export function asyncQuestions(value: JsonValue | undefined) {
  return arr(value).flatMap((entry) => {
    const fields = obj(entry);
    const title = str(fields?.title)?.trim();
    if (!title) return [];
    const options = arr(fields?.options).filter((o): o is string => typeof o === "string" && o.trim().length > 0);
    return [{ title, ...(options.length && { options }) }];
  });
}

/** The text of a message's content parts (`input_text`, `output_text`, `text`). */
export function contentText(content: JsonValue | undefined): string {
  return arr(content)
    .flatMap((part) => {
      const p = obj(part);
      const text = str(p?.text);
      return p && text !== undefined && (p.type === "input_text" || p.type === "output_text" || p.type === "text" || p.type === "Text") ? [text] : [];
    })
    .join("");
}

/**
 * A rollout file name: `rollout-<local time>-<thread id>[_<segment id>].jsonl`.
 * The thread, and the segment when the file continues the thread after a rewind.
 */
export function rolloutName(path: string): { thread: string; segment?: string } | undefined {
  const trimmed = path.replace(/[\\/]+$/, "");
  const name = trimmed.slice(Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\")) + 1);
  // The thread id is a UUID; anything else in its place is read as the thread too.
  const m = /^rollout-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-([^_/]+?)(?:_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}))?\.jsonl$/.exec(name);
  if (!m) return undefined;
  return { thread: m[1]!, ...(m[2] === undefined ? {} : { segment: m[2] }) };
}

/** The thread of a rollout file. */
export const threadOf = (path: string): string | undefined => rolloutName(path)?.thread;

// ------------------------------------------------------------------ the exec cell

/** A nested tool call found in the JavaScript of an `exec` cell. */
export interface CellCall {
  /** `exec_command`, `apply_patch`, `mcp__<server>__<tool>`, … */
  readonly tool: string;
  /** The command of `exec_command` (`cmd`), the patch of `apply_patch`. */
  readonly cmd?: string;
  readonly workdir?: string;
  readonly patch?: string;
}

/** Reads a JavaScript string literal at `at` (`"…"`, `'…'` or a template without substitutions); its value and where it ends. */
function stringLiteral(source: string, at: number): { value: string; end: number } | undefined {
  const quote = source[at];
  if (quote !== '"' && quote !== "'" && quote !== "`") return undefined;
  let value = "";
  for (let i = at + 1; i < source.length; i++) {
    const c = source[i]!;
    if (c === quote) return { value, end: i + 1 };
    if (quote === "`" && c === "$" && source[i + 1] === "{") return undefined;
    if (c !== "\\") {
      value += c;
      continue;
    }
    const n = source[++i];
    if (n === undefined) return undefined;
    switch (n) {
      case "n":
        value += "\n";
        break;
      case "t":
        value += "\t";
        break;
      case "r":
        value += "\r";
        break;
      case "0":
        value += "\0";
        break;
      case "u": {
        const braced = source[i + 1] === "{";
        const hex = braced ? source.slice(i + 2, source.indexOf("}", i)) : source.slice(i + 1, i + 5);
        const code = Number.parseInt(hex, 16);
        if (!Number.isFinite(code)) return undefined;
        value += String.fromCodePoint(code);
        i += braced ? hex.length + 2 : 4;
        break;
      }
      case "x": {
        const code = Number.parseInt(source.slice(i + 1, i + 3), 16);
        if (!Number.isFinite(code)) return undefined;
        value += String.fromCharCode(code);
        i += 2;
        break;
      }
      case "\n":
        break;
      default:
        value += n;
    }
  }
  return undefined;
}

/** The string value of property `key` in the object literal starting at `at` (keys quoted or not), searched up to its end. */
function property(source: string, at: number, key: string): string | undefined {
  const re = new RegExp(`(?:^|[{,\\s])["']?${key}["']?\\s*:\\s*`, "g");
  re.lastIndex = at;
  for (let m = re.exec(source); m; m = re.exec(source)) {
    const literal = stringLiteral(source, m.index + m[0].length);
    if (literal) return literal.value;
  }
  return undefined;
}

/** A string value from a literal or an array of string literals joined with `join(sep)`. */
function stringExpr(source: string, at: number): string | undefined {
  const literal = stringLiteral(source, at);
  if (literal) return literal.value;
  if (source[at] !== "[") return undefined;
  const parts: string[] = [];
  let i = at + 1;
  while (i < source.length) {
    while (i < source.length && /[\s,]/.test(source[i]!)) i++;
    if (source[i] === "]") {
      i++;
      break;
    }
    const item = stringLiteral(source, i);
    if (!item) return undefined;
    parts.push(item.value);
    i = item.end;
  }
  const tail = /^\s*\.\s*join\s*\(\s*/.exec(source.slice(i));
  if (!tail) return undefined;
  const sep = stringLiteral(source, i + tail[0].length);
  return sep ? parts.join(sep.value) : undefined;
}

/** Looks up a simple local variable (`const|let|var <name> = <stringExpr>`) declared earlier in the cell. */
function localString(source: string, before: number, name: string): string | undefined {
  const head = source.slice(0, before);
  const re = new RegExp(`\\b(?:const|let|var)\\s+${name}\\s*=\\s*`, "g");
  let last: RegExpExecArray | null = null;
  for (let m = re.exec(head); m; m = re.exec(head)) last = m;
  return last ? stringExpr(head, last.index + last[0].length) : undefined;
}

/**
 * The nested tool calls of an `exec` cell, in source order: each
 * `tools.<name>(…)` with the command or patch it passes, as far as a
 * literal gives it (a computed argument leaves it out; the tool hooks and
 * the `item_completed` items say what ran).
 */
export function cellCalls(source: string): CellCall[] {
  const out: CellCall[] = [];
  const re = /\btools\.([A-Za-z_][A-Za-z0-9_]*)\s*\(\s*/g;
  for (let m = re.exec(source); m; m = re.exec(source)) {
    const tool = m[1]!;
    const at = m.index + m[0].length;
    if (tool === "apply_patch") {
      let patch = stringExpr(source, at);
      if (patch === undefined && source[at] === "{") {
        const next = source.indexOf("tools.", at);
        const scope = next < 0 ? source : source.slice(0, next);
        patch = property(scope, at, "input") ?? property(scope, at, "patch");
      } else if (patch === undefined) {
        const ident = /^([A-Za-z_$][A-Za-z0-9_$]*)\s*[,)]/.exec(source.slice(at));
        if (ident) patch = localString(source, m.index, ident[1]!);
      }
      out.push({ tool, ...(patch === undefined ? {} : { patch }) });
      continue;
    }
    if (source[at] === "{") {
      // Up to the next `tools.` call, so a later call's properties are not taken for this one.
      const next = source.indexOf("tools.", at);
      const scope = next < 0 ? source : source.slice(0, next);
      const cmd = property(scope, at, "cmd");
      const workdir = property(scope, at, "workdir");
      out.push({ tool, ...(cmd === undefined ? {} : { cmd }), ...(workdir === undefined ? {} : { workdir }) });
      continue;
    }
    out.push({ tool });
  }
  return out;
}

/** A tool name's MCP server and tool, from `mcp__<server>__<tool>`. */
export function mcpName(name: string): { server: string; tool: string } | undefined {
  const m = /^mcp__(.+?)__(.+)$/.exec(name);
  return m ? { server: m[1]!, tool: m[2]! } : undefined;
}

/** One file change parsed from a Codex `apply_patch` payload. */
export interface ApplyPatchEntry {
  readonly path: string;
  readonly oldPath?: string;
  readonly change: "add" | "modify" | "delete" | "move";
  /** Added file content for `add` entries (the `+` lines without their leading `+`). */
  readonly newText?: string;
  /** Hunk lines for edits and moves. `@@ @@` marks a fragment whose range is unknown. */
  readonly hunks?: readonly string[];
}

/** Keeps numbered ranges and marks a context-only header for fragment rendering. */
function hunkHeader(line: string): string {
  if (/^@@\s+.*@@/.test(line)) return line;
  const ctx = line.slice(2).trim();
  return ctx ? `@@ @@ ${ctx}` : "@@ @@";
}

/** Parses a Codex `apply_patch` string into per-file changes with their content or hunks. */
export function parseApplyPatch(patch: string): ApplyPatchEntry[] {
  const lines = patch.replace(/\r\n/g, "\n").split("\n");
  const out: ApplyPatchEntry[] = [];
  let current: { path: string; oldPath?: string; change: "add" | "modify" | "delete" | "move"; added: string[]; raw: string[] } | undefined;

  const flush = () => {
    if (!current) return;
    if (current.change === "add") {
      out.push({ path: current.path, change: "add", ...(current.added.length > 0 ? { newText: current.added.join("\n") } : {}) });
    } else if (current.change === "delete") {
      out.push({ path: current.path, change: "delete" });
    } else {
      // Trim trailing blank separator lines before the next directive.
      const body = [...current.raw];
      while (body.length > 0 && body.at(-1) === "") body.pop();
      const hunks: string[] = [];
      for (const line of body) {
        if (line.startsWith("@@")) {
          hunks.push(hunkHeader(line));
        } else if (line.startsWith(" ") || line.startsWith("-") || line.startsWith("+")) {
          if (hunks.length === 0) hunks.push("@@ @@");
          hunks.push(line);
        } else if (line === "" && hunks.length > 0) {
          hunks.push(" ");
        }
      }
      out.push({
        path: current.path,
        ...(current.oldPath === undefined ? {} : { oldPath: current.oldPath }),
        change: current.change,
        ...(hunks.length > 0 ? { hunks } : {}),
      });
    }
    current = undefined;
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed === "*** Begin Patch") continue;
    if (trimmed === "*** End Patch") {
      flush();
      break;
    }
    if (trimmed === "*** End of File") continue;
    const header = /^\*\*\* (Add|Update|Delete) File: (.+)$/.exec(trimmed);
    if (header) {
      flush();
      const change = header[1] === "Add" ? "add" : header[1] === "Delete" ? "delete" : "modify";
      current = { path: header[2]!.trim(), change, added: [], raw: [] };
      continue;
    }
    const move = /^\*\*\* Move to: (.+)$/.exec(trimmed);
    if (move && current && current.change === "modify" && current.oldPath === undefined && current.raw.length === 0) {
      current.oldPath = current.path;
      current.path = move[1]!.trim();
      current.change = "move";
      continue;
    }
    if (!current) continue;
    if (current.change === "add") {
      if (line.startsWith("+")) current.added.push(line.slice(1));
    } else if (current.change === "modify" || current.change === "move") {
      current.raw.push(line);
    }
  }
  flush();
  return out;
}

/** The files a patch touches, from its `*** Add File:` / `*** Update File:` / `*** Delete File:` (and `*** Move to:`) lines. */
export function patchFiles(patch: string): { path: string; change: "add" | "modify" | "delete" | "move" }[] {
  return parseApplyPatch(patch).map(({ path, change }) => ({ path, change }));
}

/** Only the runtime's final error block can identify a rejected launch. Earlier blocks can contain arbitrary command output. */
function rejectedLaunch(head: string, last: string): { command?: string } | undefined {
  if (!/^Script failed\nWall time \d+(?:\.\d+)? seconds\nOutput:\n/.test(head) || !last.startsWith('Script error:\nexec_command failed: CreateProcess { message: "Rejected(')) return;
  // Only consider the outer shell's argument. A nested -c can quote a sibling's entire command.
  const argument = / -l?c (.*)/.exec(last)?.[1] ?? "";
  const command = /^(['"]|\\")([^'"\\]+)\1(?=[`\s)]|\\?"\)|$)/.exec(argument)?.[2];
  return command === undefined ? {} : { command };
}

/** The state of an `exec` cell, its id for `wait` while running, and the output after its header. */
export function cellOutput(output: JsonValue | undefined): { state: "completed" | "running" | "aborted" | "failed"; cell?: string; text: string; rejectedLaunch?: { command?: string } } {
  const parts = Array.isArray(output) ? output.map((o) => str(obj(o)?.text) ?? "") : [str(output) ?? ""];
  const head = parts[0] ?? "";
  const body = parts.slice(1).join("");
  const running = /^Script running with cell ID (\S+)/.exec(head);
  if (running) return { state: "running", cell: running[1]!, text: body };
  if (/^aborted by user/.test(head)) return { state: "aborted", text: head.trim() };
  if (/^Script completed/.test(head)) return { state: "completed", text: body };
  if (/^Script (failed|errored)/i.test(head)) {
    const rejection = rejectedLaunch(head, parts.at(-1)!);
    return { state: "failed", text: [head.replace(/^.*?Output:\n/s, ""), body].join(""), ...(rejection && { rejectedLaunch: rejection }) };
  }
  return { state: "completed", text: parts.join("") };
}

// ------------------------------------------------------------------ injected context

/** Codex's own context in a user message (`<codex_internal_context source="…">…</codex_internal_context>`). */
export function internalContext(text: string): { source: string; body: string } | undefined {
  const m = /^\s*<codex_internal_context source="([^"]*)">\n?([\s\S]*?)\n?<\/codex_internal_context>\s*$/.exec(text);
  return m ? { source: m[1]!, body: m[2]! } : undefined;
}

/** What the user's `/goal` did, from the context Codex records for it. */
export function goalAction(body: string): { set: string } | { clear: true } | { status: string } | undefined {
  const set = /User set the goal: "([\s\S]*?)"\s*(?:\n|$)/.exec(body);
  if (set) return { set: set[1]! };
  if (/User cleared the goal/.test(body)) return { clear: true };
  const status = /User set goal status: "([^"]*)"/.exec(body);
  return status ? { status: status[1]! } : undefined;
}

// ------------------------------------------------------------------ settings

/** The permission presets of `/permissions`, by what a turn's context records. */
export const PERMISSION_PRESETS: readonly { readonly value: string; readonly label: string; readonly approval: string; readonly sandbox: string; readonly reviewer: string }[] = [
  { value: "read-only", label: "Read Only", approval: "on-request", sandbox: "read-only", reviewer: "user" },
  { value: "ask", label: "Ask for approval", approval: "on-request", sandbox: "workspace-write", reviewer: "user" },
  { value: "approve-for-me", label: "Approve for me", approval: "on-request", sandbox: "workspace-write", reviewer: "auto_review" },
  { value: "full-access", label: "Full Access", approval: "never", sandbox: "danger-full-access", reviewer: "user" },
];

/** The preset a combination of approval policy, sandbox and reviewer is, or `<approval>/<sandbox>` for one no preset has. */
export function permissionPreset(approval: string | undefined, sandbox: string | undefined, reviewer: string | undefined): string | undefined {
  if (approval === undefined || sandbox === undefined) return undefined;
  const found = PERMISSION_PRESETS.find((p) => p.approval === approval && p.sandbox === sandbox && p.reviewer === (reviewer ?? "user"));
  return found?.value ?? `${approval}/${sandbox}`;
}

/** The preset a label of the `/permissions` picker names. */
export function presetOfLabel(label: string): string | undefined {
  return PERMISSION_PRESETS.find((p) => p.label.toLowerCase() === label.trim().toLowerCase())?.value;
}

/** Reasoning efforts as `-c model_reasoning_effort` takes them and the `/model` picker lists them. */
export const EFFORT_LEVELS = ["minimal", "low", "medium", "high", "xhigh", "max", "ultra", "persistent"] as const;

/** The 0.174 picker adds an Advanced Reasoning submenu for settings such as Max. */
export function hasAdvancedReasoning(version: string | undefined): boolean {
  const parsed = version === undefined ? undefined : parseAgentVersion(version);
  return parsed !== undefined && versionInRange({ min: "0.174.0" }, parsed);
}

/** The extra choices in the 0.180 model catalog. The picker is still checked before any level is applied. */
export function hasModelEfforts(version: string | undefined): boolean {
  const parsed = version === undefined ? undefined : parseAgentVersion(version);
  return parsed !== undefined && versionInRange({ min: "0.180.0" }, parsed);
}

const ULTRA_MODELS = new Set(["gpt-6.3-astra", "gpt-6.2-astra", "gpt-6.2-sol", "gpt-6.1-terra", "gpt-6.1-sol", "gpt-6-astra", "gpt-6-sol"]);

export function modelEfforts(model: string | undefined): string[] {
  if (!model || !ULTRA_MODELS.has(model)) return [];
  return model === "gpt-6.3-astra" ? ["ultra", "persistent"] : ["ultra"];
}

/** Whether a new chat offers the goal commands (`/goal <objective>`, `/goal clear`). Codex 0.179 disables goals in new chats and `/goal` selects a model for persistent mode. */
export function hasGoals(version: string | undefined): boolean {
  const parsed = version === undefined ? undefined : parseAgentVersion(version);
  return parsed === undefined || !versionInRange({ min: "0.179.0" }, parsed);
}

/** An effort as the picker labels it (`Extra high`) or the status line shows it (`xhigh`). */
export function effortOfLabel(label: string): string | undefined {
  const l = label.trim().toLowerCase();
  if (l === "extra high" || l === "xhigh") return "xhigh";
  return (EFFORT_LEVELS as readonly string[]).includes(l) ? l : undefined;
}

/** A model as the picker and the status line name it (`GPT-6.1-Sol`) → its id (`gpt-6.1-sol`). */
export const modelOfLabel = (label: string): string => label.trim().toLowerCase().replace(/\s+/g, "-");

/** Collaboration modes Shift+Tab cycles through. */
export const COLLABORATION_MODES = ["default", "plan"] as const;

/**
 * The plan menu's option of ABP's own, next to its "No, stay in Plan mode":
 * the same row, then the feedback as the next message (the menu takes no
 * text), the turn in which Codex revises the plan.
 */
export const PLAN_FEEDBACK: InteractionOption = {
  id: optionId("Tell Codex what to change"),
  label: "Tell Codex what to change",
  kind: "deny",
  requires_text: true,
  description: "Stays in plan mode, then sends the feedback as the next message",
};
