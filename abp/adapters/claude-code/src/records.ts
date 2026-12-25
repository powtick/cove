/**
 * What Claude Code writes, and how the decoder treats each kind of it: the
 * line types of its session record files, the subtypes of `system` lines,
 * the attachment types, and the hook events. The tables are exhaustive for
 * the versions recorded in `fixtures/claude-code/`; the adapter test fails
 * when a recording holds a type that is not listed, so a new type is looked
 * at before it is decoded or ignored.
 */
import { inputMatchText } from "@agent-bridge/adapter";
import { base64Decode, isJsonObject, type JsonObject, type JsonValue, utf8Decode } from "@agent-bridge/protocol";

/** How a record type is handled. */
export type Handling =
  /** Becomes timeline items or turns. */
  | "timeline"
  /** Changes the session (settings, title, context, commands, extras). */
  | "session"
  /** Says what the agent does (state, interactions, queue). */
  | "state"
  /** Bookkeeping or context for the model: read, nothing to show. */
  | "ignored";

/** Line types of a session record file (`type`). */
export const LINE_TYPES: Readonly<Record<string, Handling>> = {
  user: "timeline",
  assistant: "timeline",
  system: "timeline",
  attachment: "timeline",
  "queue-operation": "state",
  "permission-mode": "session",
  "ai-title": "session",
  "custom-title": "session",
  mode: "ignored",
  "atis-latch": "ignored",
  "last-prompt": "ignored",
  "agent-name": "ignored",
  "tools-used": "ignored",
  "file-history-snapshot": "ignored",
  "file-history-delta": "ignored",
  "cost-state": "ignored",
  "api-request": "ignored",
  "api-request-route": "ignored",
  "api-request-shape": "ignored",
  "api-request-blob": "ignored",
  summary: "ignored",
  // 2.1.353: bookkeeping lines that repeat a tool call's PreToolUse hook or
  // permission denial; the tool call and its permission interaction are
  // decoded from the assistant line and the user line's permissionDecision.
  "call-started": "ignored",
  "declined-call": "ignored",
};

/** Subtypes of `system` lines. */
export const SYSTEM_SUBTYPES: Readonly<Record<string, Handling>> = {
  agents_killed: "ignored",
  // The prompt it announces follows as a `user` line.
  scheduled_task_fire: "ignored",
  turn_duration: "state",
  compact_boundary: "timeline",
  local_command: "timeline",
  informational: "timeline",
  api_error: "timeline",
  stop_hook_summary: "timeline",
};

/** Attachment types (context the agent adds for the model). */
export const ATTACHMENT_TYPES: Readonly<Record<string, Handling>> = {
  queued_command: "timeline",
  goal_status: "session",
  skill_listing: "session",
  hook_non_blocking_error: "timeline",
  auto_mode: "ignored",
  read_truncation_notice: "ignored",
  environment: "ignored",
  model: "ignored",
  date: "ignored",
  session_context: "ignored",
  remote_session_change: "ignored",
  prompt_snapshot: "ignored",
  deferred_tools_delta: "ignored",
  deferred_tools_record: "ignored",
  agent_listing_delta: "ignored",
  mcp_instructions_delta: "ignored",
  instructions: "ignored",
  file: "ignored",
  compact_file_reference: "ignored",
  edited_text_file: "ignored",
  plan_mode: "ignored",
  plan_mode_exit: "ignored",
  plan_mode_reentry: "ignored",
  hook_success: "ignored",
  hook_cancelled: "ignored",
  hook_permission_decision: "ignored",
  todo_reminder: "ignored",
  task_reminder: "ignored",
};

/** Hook events. */
export const HOOK_EVENTS: Readonly<Record<string, Handling>> = {
  SessionStart: "state",
  UserPromptSubmit: "timeline",
  PreToolUse: "timeline",
  PermissionRequest: "timeline",
  PermissionDenied: "timeline",
  PostToolUse: "timeline",
  PostToolUseFailure: "timeline",
  Notification: "ignored",
  SubagentStart: "state",
  SubagentStop: "state",
  PreCompact: "state",
  PostCompact: "session",
  Stop: "state",
  StopFailure: "timeline",
  Elicitation: "timeline",
  ElicitationResult: "timeline",
  SessionEnd: "state",
  MessageDisplay: "ignored",
};

export const str = (value: JsonValue | undefined): string | undefined => (typeof value === "string" ? value : undefined);
export const num = (value: JsonValue | undefined): number | undefined => (typeof value === "number" && Number.isFinite(value) ? value : undefined);
export const obj = (value: JsonValue | undefined): JsonObject | undefined => (isJsonObject(value) ? value : undefined);

/** `text` cut to `max` characters, ending in an ellipsis when it was longer. */
export const shorten = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/** Reasoning efforts, lowest first: the order ←/→ move through in the `/model` picker, and the words the records and screens use. */
export const EFFORT_LEVELS = ["low", "medium", "high", "xhigh", "max"] as const;
/** The effort levels as a regex alternation, for the records and the screens that name one. */
export const EFFORT_ALTERNATION = EFFORT_LEVELS.join("|");
/** Permission modes Shift+Tab cycles through, in order. */
export const CYCLE_MODES = ["default", "acceptEdits", "plan", "auto"] as const;
/** Permission modes Shift+Tab cycles through when the session started with bypass enabled. */
export const BYPASS_CYCLE_MODES = [...CYCLE_MODES, "bypassPermissions"] as const;
const MODE_LABELS = { default: "Manual", acceptEdits: "Accept edits", plan: "Plan", auto: "Auto", bypassPermissions: "Bypass Permissions" };
const modeChoice = (value: (typeof BYPASS_CYCLE_MODES)[number]) => ({ value, label: MODE_LABELS[value], ...(value === "bypassPermissions" ? { full_access: true } : {}) });
export const MODE_CHOICES = CYCLE_MODES.map(modeChoice);
export const BYPASS_MODE_CHOICES = BYPASS_CYCLE_MODES.map(modeChoice);

/** Text between `<tag>` and `</tag>` in a string, if both are there. */
export function tagged(text: string, tag: string): string | undefined {
  const start = text.indexOf(`<${tag}>`);
  if (start < 0) return undefined;
  const end = text.indexOf(`</${tag}>`, start);
  if (end < 0) return undefined;
  return text.slice(start + tag.length + 2, end);
}

/** Terminal styling escapes removed (local command output keeps them). */
function plain(text: string): string {
  return text.replace(/\u001b\[[0-9;]*[A-Za-z]/g, "");
}

/** What a `user` line is. */
export type UserLine =
  | { readonly kind: "prompt"; readonly text: string; readonly images: readonly JsonObject[] }
  | { readonly kind: "command"; readonly text: string; readonly name: string; readonly args: string }
  | { readonly kind: "command_output"; readonly text: string }
  | { readonly kind: "interrupt"; readonly tool: boolean }
  | { readonly kind: "tool_result"; readonly results: readonly JsonObject[]; readonly texts: readonly string[] }
  | { readonly kind: "context" };

const INTERRUPTED = "[Request interrupted by user";

/** A command line as typed: `/name args`. */
function commandOf(text: string): { name: string; args: string } | undefined {
  const name = tagged(text, "command-name");
  if (name === undefined) return undefined;
  return { name: name.replace(/^\//, "").trim(), args: (tagged(text, "command-args") ?? "").trim() };
}

/** Classifies a `user` line. A meta line is context, unless it names where a prompt came from: one the agent delivered itself (a schedule that came due, for example). */
export function userLine(line: JsonObject): UserLine {
  const context = line.isMeta === true && str(line.promptSource) === undefined;
  if (context || line.isCompactSummary === true || line.isVisibleInTranscriptOnly === true) return { kind: "context" };
  const parsed = messageContent(obj(line.message)?.content);
  return parsed.kind === "prompt" && parsed.images.length === 0 ? stringLine(parsed.text) : parsed;
}

/** A queued command carries the same content as a user message, without command markup. */
export function queuedPrompt(content: JsonValue | undefined) {
  const parsed = messageContent(content);
  return parsed.kind === "prompt" ? parsed : undefined;
}

function messageContent(content: JsonValue | undefined): UserLine {
  if (typeof content === "string") return { kind: "prompt", text: content, images: [] };
  if (!Array.isArray(content)) return { kind: "context" };
  const blocks = content.filter(isJsonObject);
  const results = blocks.filter((b) => b.type === "tool_result");
  const texts = blocks.flatMap((b) => (b.type === "text" && typeof b.text === "string" ? [b.text] : []));
  if (results.length > 0) return { kind: "tool_result", results, texts };
  if (texts.length === 1 && texts[0]!.startsWith(INTERRUPTED)) return { kind: "interrupt", tool: texts[0]!.includes("for tool use") };
  const images = blocks.filter((b) => b.type === "image");
  if (texts.length === 0 && images.length === 0) return { kind: "context" };
  return { kind: "prompt", text: texts.join("\n"), images };
}

function stringLine(text: string): UserLine {
  if (text.startsWith(INTERRUPTED)) return { kind: "interrupt", tool: text.includes("for tool use") };
  const command = commandOf(text);
  if (command) return { kind: "command", text: `/${command.name}${command.args === "" ? "" : ` ${command.args}`}`, ...command };
  const bash = tagged(text, "bash-input");
  if (bash !== undefined) return { kind: "command", text: `!${bash}`, name: "!", args: bash };
  const stdout = tagged(text, "local-command-stdout") ?? tagged(text, "local-command-stderr");
  if (stdout !== undefined) return { kind: "command_output", text: plain(stdout).trim() };
  const bashOut = tagged(text, "bash-stdout");
  if (bashOut !== undefined) {
    const err = tagged(text, "bash-stderr") ?? "";
    return { kind: "command_output", text: plain([bashOut, err].filter((t) => t !== "").join("\n")).trim() };
  }
  if (text.startsWith("<local-command-caveat>")) return { kind: "context" };
  return { kind: "prompt", text, images: [] };
}

/** A system `local_command` line: a command typed, or its output. */
export function localCommand(content: string): UserLine {
  return stringLine(content);
}

/** The parts of a `<task-notification>` (a background task or sub-agent finished). */
export interface TaskNotification {
  readonly event?: string;
  readonly task?: string;
  readonly tool_use?: string;
  readonly status?: string;
  readonly summary?: string;
  readonly result?: string;
}

/** Reads a task notification, if the text is one. */
export function taskNotification(text: string): TaskNotification | undefined {
  if (!text.trimStart().startsWith("<task-notification>")) return undefined;
  const part = (tag: string) => tagged(text, tag)?.trim();
  return {
    ...(part("event") === undefined ? {} : { event: part("event")! }),
    ...(part("task-id") === undefined ? {} : { task: part("task-id")! }),
    ...(part("tool-use-id") === undefined ? {} : { tool_use: part("tool-use-id")! }),
    ...(part("status") === undefined ? {} : { status: part("status")! }),
    ...(part("summary") === undefined ? {} : { summary: part("summary")! }),
    ...(part("result") === undefined ? {} : { result: part("result")! }),
  };
}

/** Normalized text for comparing what a hook and a record say was typed. */
export function sameText(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/**
 * Claude Code can frame an expanded paste with a pair of tagged lines.
 * A submission reuses the same id. Split at its openings so a missing
 * close cannot consume the next paste or strip a quoted, nested example.
 * At the edges of the record the surrounding LFs can be absent. Between
 * blocks the next opening owns two LFs, even if the close has its own LF.
 */
export function unwrapPastedContent(text: string): string {
  const opening = /(?:^|\n\n)(<pasted_content id="([0-9a-f]{4})">\n)/.exec(text);
  if (!opening) return text;
  const [first, tag, id] = opening;
  const blocks = text.slice(opening.index + first.length).split(`\n\n${tag}`);
  const close = `\n</pasted_content id="${id}">`;
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i]!;
    const end = block.indexOf(close);
    if (end < 0) return text;
    const rest = block.slice(end + close.length);
    if (rest !== "" && rest !== "\n" && !rest.startsWith("\n\n")) return text;
    blocks[i] = block.slice(0, end) + rest.slice(2);
  }
  return text.slice(0, opening.index) + blocks.join("");
}

/** Only delivery matching ignores whitespace differences, image markers and paths. */
export function recordedMatchText(text: string): string {
  return inputMatchText(unwrapPastedContent(text));
}

/** How much of a signature is read (192 bytes): in the longest header seen the kind ends at byte 105, while a signature can take tens of KB. */
const SIGNATURE_HEAD_CHARS = 256;

/**
 * The kind of a `thinking` block (`thinking`, `narration`), as the header of
 * its signature names it. The signature is a base64 protobuf message: field 2
 * holds the header as its field 1, and field 8 of the header is the kind.
 * `undefined` for a signature of another form (some model services write a UUID).
 */
export function signatureKind(signature: string): string | undefined {
  let bytes = base64Decode(signature.slice(0, SIGNATURE_HEAD_CHARS));
  for (const field of [2, 1, 8]) bytes = bytes && protobufField(bytes, field);
  return bytes && utf8Decode(bytes);
}

/** The first length-delimited `field` of a protobuf message, as far as `bytes` reach. */
function protobufField(bytes: Uint8Array, field: number): Uint8Array | undefined {
  let at = 0;
  const varint = () => {
    let value = 0;
    for (let scale = 1; at < bytes.length; scale *= 128) {
      const byte = bytes[at++]!;
      value += (byte % 128) * scale;
      if (byte < 128) break;
    }
    return value;
  };
  while (at < bytes.length) {
    const tag = varint();
    switch (tag % 8) {
      case 0:
        varint();
        break;
      case 1:
        at += 8;
        break;
      case 2: {
        const size = varint();
        if (tag === field * 8 + 2) return bytes.subarray(at, at + size);
        at += size;
        break;
      }
      case 5:
        at += 4;
        break;
      default:
        return undefined;
    }
  }
  return undefined;
}
