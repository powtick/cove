/**
 * What agy 1.5 writes into its session record (`transcript_full.jsonl`)
 * and its hook payloads, as tables of every type the recordings showed,
 * and the small readers the decoder shares with the history and screen
 * code.
 *
 * A record line is one completed step: `{step_index, source, type, status,
 * created_at, …}`. Steps are numbered per conversation; a rewind leaves the
 * file as it is and numbers the next step after the rewind point again, a
 * fork starts a new file numbered on from the parent's last step. A
 * `PLANNER_RESPONSE` carries the model's text, its thinking summary and
 * its tool calls (without ids); each call's result is a `GENERIC` step of
 * its own, in order after it, and the tool hooks name that step
 * (`stepIdx`) and the call's id.
 */
import { isJsonObject, type JsonObject, type JsonValue, type TodoEntry, type ToolKind } from "@agent-bridge/protocol";

/** How the decoder treats each kind of record. */
export type Handling = "decoded" | "ignored";

/** Step types (`type`) of the record file. */
export const STEP_TYPES: Readonly<Record<string, Handling>> = {
  USER_INPUT: "decoded",
  PLANNER_RESPONSE: "decoded",
  GENERIC: "decoded",
  SYSTEM_MESSAGE: "decoded",
  CHECKPOINT: "decoded",
};

/** Hook events (`hookEventName`). */
export const HOOK_EVENTS: Readonly<Record<string, Handling>> = {
  SessionStart: "decoded",
  PreInvocation: "decoded",
  PreToolUse: "decoded",
  PostToolUse: "decoded",
  PostInvocation: "ignored",
  Stop: "decoded",
};

/** Tools of the recordings, with their kind and a title from their arguments. */
export const TOOLS: Readonly<Record<string, { readonly kind: ToolKind; readonly title: (args: JsonObject) => string }>> = {
  update_steps: { kind: "todo", title: () => "Update steps" },
  schedule: { kind: "schedule", title: (a) => `Schedule: ${str(a.Prompt) ?? "prompt"}` },
  run_command: { kind: "execute", title: (a) => `Run ${str(a.CommandLine) ?? "a command"}` },
  write_file: { kind: "edit", title: (a) => `Write ${baseName(str(a.Path)) ?? "a file"}` },
  edit_file: { kind: "edit", title: (a) => `Edit ${baseName(str(a.Path)) ?? "a file"}` },
  read_file: { kind: "read", title: (a) => `Read ${baseName(str(a.Path)) ?? "a file"}` },
  list_dir: { kind: "read", title: (a) => `List ${str(a.DirectoryPath) ?? "a directory"}` },
  grep_search: { kind: "search", title: (a) => `Search for ${str(a.Query) ?? "text"}` },
  search_web: { kind: "web_search", title: (a) => `Search the web: ${str(a.query) ?? str(a.Query) ?? ""}`.trim() },
  read_url_content: { kind: "fetch", title: (a) => `Fetch ${str(a.Url) ?? "a page"}` },
  ask_question: { kind: "question", title: () => "Ask a question" },
  invoke_subagent: { kind: "task", title: (a) => `Sub-agent: ${str(a.Role) ?? str(a.TypeName) ?? "task"}` },
  send_message: { kind: "other", title: (a) => (str(a.Recipient) ? "Send a message to another agent" : "Send a message") },
  call_mcp_tool: { kind: "other", title: (a) => `${str(a.ServerName) ?? "MCP"}: ${str(a.ToolName) ?? "tool"}` },
};

/** A tool of no table entry: its name. */
export function toolOf(name: string): { kind: ToolKind; title: (args: JsonObject) => string } {
  return TOOLS[name] ?? { kind: "other", title: () => name };
}

// ------------------------------------------------------------------ readers

export const obj = (v: JsonValue | undefined): JsonObject | undefined => (isJsonObject(v) ? v : undefined);
export const arr = (v: JsonValue | undefined): JsonValue[] => (Array.isArray(v) ? v : []);
export const str = (v: JsonValue | undefined): string | undefined => (typeof v === "string" ? v : undefined);
export const num = (v: JsonValue | undefined): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

/** The last segment of a path. */
export function baseName(path: string | undefined): string | undefined {
  if (path === undefined) return undefined;
  const trimmed = path.replace(/[\\/]+$/, "");
  const at = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  return trimmed.slice(at + 1) || path;
}

/** Text cut to `max` characters with an ellipsis. */
export function shorten(text: string, max: number): string {
  // Fast path: UTF-16 length is never below the code-point count.
  if (text.length <= max) return text;
  const chars = [...text];
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join("")}…`;
}

/** The text of a tag (`<TAG>…</TAG>`), trimmed of the newlines around it. */
function tagged(content: string, tag: string): string | undefined {
  const open = content.indexOf(`<${tag}>`);
  if (open < 0) return undefined;
  const from = open + tag.length + 2;
  const close = content.indexOf(`</${tag}>`, from);
  return content
    .slice(from, close < 0 ? undefined : close)
    .replace(/^\n/, "")
    .replace(/\n$/, "");
}

/** What a `USER_INPUT` step holds, without agy's wrapping. */
export interface UserInput {
  /** What the user wrote, `@[path]` mentions written `@path`. */
  readonly text: string;
  /** Images the user attached (pasted paths): their copies in the session's upload directory. */
  readonly images: readonly { readonly path: string; readonly mime?: string }[];
  /** Settings the user changed before this message: `Model Selection` and the like, from → to as shown. */
  readonly settings: readonly { readonly key: string; readonly from: string; readonly to: string }[];
}

/**
 * A user message: `<USER_REQUEST>` holds the text; `<ADDITIONAL_METADATA>`
 * the time, uploaded images and mentioned files; `<USER_SETTINGS_CHANGE>`
 * a setting the user changed since the last message. The step's `media`
 * lists the images.
 */
export function userInput(step: JsonObject): UserInput {
  const content = str(step.content) ?? "";
  const request = tagged(content, "USER_REQUEST") ?? content;
  const text = request.replace(/@\[([^\]\n]+)\]/g, "@$1").trim();
  const images = arr(step.media).flatMap((m) => {
    const o = obj(m);
    const path = str(o?.uri);
    return path === undefined ? [] : [{ path, ...(str(o?.mime_type) ? { mime: str(o?.mime_type)! } : {}) }];
  });
  const change = tagged(content, "USER_SETTINGS_CHANGE") ?? "";
  const settings = [...change.matchAll(/setting `([^`]+)` from (.+?) to (.+?)\. /g)].map((m) => ({ key: m[1]!, from: m[2]!, to: m[3]! }));
  return { text, images, settings };
}

/** What agy prefixes to a message sent in plan mode. */
export const PLAN_PREFIX = /^\/plan\s+/;

/** The answer of the plan review (`[Approved] plan.md`, `[Rejected] implementation_plan.md`) that agy sends as a message. */
export function reviewAnswer(text: string): { approved: boolean; file: string } | undefined {
  const m = /^\[(Approved|Rejected)\]\s+(\S.*?)\s*$/s.exec(text.trim());
  return m ? { approved: m[1] === "Approved", file: m[2]! } : undefined;
}

/** A malformed replacement must not clear the last successful list. An empty list may. */
export function stepEntries(value: JsonValue | undefined): TodoEntry[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const entries: TodoEntry[] = [];
  for (const step of value) {
    const fields = obj(step);
    const text = str(fields?.title)?.trim();
    const status = str(fields?.status);
    if (!text || !status) return undefined;
    const active = str(fields?.active_text);
    entries.push({ text, status: status === "done" ? "completed" : status, ...(active && { active_text: active }) });
  }
  return entries;
}

/** A `GENERIC` step's text without the `Created At:` / `Completed At:` lines agy puts first. */
export function genericText(step: JsonObject): string {
  return (str(step.content) ?? "").replace(/^(?:(?:Created|Completed) At: [^\n]*\n)+/, "");
}

/** A command's result: `Command exited with code N.` and its output (`No output from the command.` for none). */
export function commandResult(text: string): { exit_code?: number; output?: string } | undefined {
  const m = /^Command exited with code (-?\d+)\.\s*(?:\n\nCommand output:\n([\s\S]*)|\n\nNo output from the command\.\s*)?$/.exec(text);
  if (!m) return undefined;
  const output = m[2]?.replace(/\r\n/g, "\n").replace(/\n$/, "");
  return { exit_code: Number(m[1]), ...(output === undefined ? {} : { output }) };
}

/** A tool that went to the background: its task id. */
export function backgroundTask(text: string): { task: string; description?: string } | undefined {
  const m = /^Tool is running as a background task with task id: (\S+)(?:\nTask Description: ([^\n]*))?/.exec(text);
  return m ? { task: m[1]!, ...(m[2] ? { description: m[2] } : {}) } : undefined;
}

/** The sub-agent `invoke_subagent` created: its conversation id. */
export function subagentCreated(text: string): string | undefined {
  return /Created the following subagent:\s*\{[\s\S]*?"conversationId":\s*"([0-9a-f-]{36})"/.exec(text)?.[1];
}

/** The child named by an explicit cancellation notice from the system. */
export function cancelledSubagent(text: string): string | undefined {
  return /^Subagent "([^"]+)" has been explicitly canceled by the user and will be idle until you send a message to it directly\.$/.exec(text)?.[1];
}

/** A system message: `[Message] timestamp=… sender=<id> priority=… content=<text>`. */
export function systemMessage(step: JsonObject): { sender?: string; text: string } {
  const content = str(step.content) ?? "";
  // The preamble names the tag too (`The following is a <SYSTEM_MESSAGE> not actually sent…`): the message is the tagged block on lines of its own.
  const m0 = /\n<SYSTEM_MESSAGE>\n([\s\S]*?)\n<\/SYSTEM_MESSAGE>/.exec(content);
  const inner = m0?.[1] ?? content;
  const m = /^\[Message\][^\n]*?sender=(\S+)[^\n]*?content=([\s\S]*)$/.exec(inner.trim());
  return m ? { sender: m[1]!, text: m[2]!.trim() } : { text: inner.trim() };
}

/** Why a tool call failed: denied at the dialog or by a hook (`denied`), or an error. */
export function toolError(error: string): { denied: boolean; text: string } {
  const text = error.replace(/^Encountered error in step execution:\s*/, "").trim();
  return { denied: /user denied permission|denied by pre-tool hook/.test(text), text };
}

/** Efforts a model id carries as its last part (`gemini-4-neon-low`). */
export const EFFORT_LEVELS = ["low", "medium", "high", "xhigh", "max"] as const;

/** A model id's family and effort: `gemini-4-neon-low` → `gemini-4-neon`, `low`. */
export function splitModel(id: string): { family: string; effort?: string } {
  const m = /^(.+)-(low|medium|high|xhigh|max)$/.exec(id);
  return m ? { family: m[1]!, effort: m[2]! } : { family: id };
}

/** A model as the screen names it (`Gemini 4 Neon (Low)` plus the effort beside it) → its id (`gemini-4-neon-low`). The `·` form the status line uses is split by the screen parser first. */
export function modelOfLabel(label: string, effort?: string): string | undefined {
  const m = /^(.+?)(?:\s*\((Low|Medium|High|XHigh|Max)\))?$/i.exec(label.trim());
  if (!m) return undefined;
  const family = m[1]!
    .trim()
    .toLowerCase()
    .replace(/\s+\(([^)]*)\)$/, "-$1")
    .replace(/[\s.]+/g, "-");
  const level = (m[2] ?? effort)?.toLowerCase();
  return level ? `${family}-${level}` : family;
}

/** Agent modes, as `--mode` and the status line name them (the default mode shows no name). */
export const MODES = ["default", "accept-edits", "auto", "plan"] as const;
/** Launch modes, including `bypass` (`--dangerously-skip-permissions`). */
export const LAUNCH_MODES = [...MODES, "bypass"] as const;
