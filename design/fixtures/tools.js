// What a tool line opens to (design/components.md §6 “Tool row detail”), shared by the desktop renderer
// and tests. A step in transcripts*.json is shaped after ABP's `tool_call`: the command and its output
// (`command` block), the change (`diff`), search hits (`matches`), the verbatim `input`, the output
// and the `error`. Long parts show their first PREVIEW_LINES lines and 「展开全部 N 行」; the product
// reads the rest with `item/content` (item.full_content@1), a sample can supply the same pages.

import { completeChange } from "./diffs.js";
import { readToolField } from "./item-content.js";

/** How many lines a long part shows before 「展开全部 N 行」. */
export const PREVIEW_LINES = 20;

/** @typedef {"think" | "read" | "run" | "edit" | "write" | "search" | "fetch" | "mcp" | "todo" | "other" | "create"} Tool */
/** @typedef {{ path: string, from?: number, to?: number }} FileRange a file read, and which lines (all when absent) */
/** @typedef {{ path: string, line: number, text: string }} Hit */
/** @typedef {{ id?: string, text: string, status: string, activeText?: string }} TodoItem */
/** @typedef {import("./diffs.js").Change} Change */
/** @typedef {{ field: string, value: import("./item-content.js").Bounded }} OutputField */
/** @typedef {{ pending?: OutputField[], partial?: boolean }} OutputState */

/**
 * @typedef {object} Step
 * @property {Tool} tool
 * @property {string} label
 * @property {string} [result]
 * @property {number} [ms] how long the call took
 * @property {string} [command] run: the whole command
 * @property {string[]} [output] run: its output, ANSI colors kept; fetch, mcp, other: text output
 * @property {OutputState} [outputState] read each truncated field using its original index
 * @property {unknown} [json] fetch, mcp, other: output that is JSON
 * @property {number} [exit] run: the exit code
 * @property {string} [path] edit, write: the file
 * @property {Change[]} [edits] edit: one change per file of this call
 * @property {string[]} [diff] edit: the unified diff, when the turn's changes do not have this file
 * @property {string[]} [content] write: the new file
 * @property {FileRange[]} [files] read
 * @property {string} [query] search: what was searched for
 * @property {string} [where] search: where
 * @property {Hit[]} [hits] search
 * @property {Record<string, unknown>} [input] fetch, mcp, other: the input, verbatim
 * @property {{ server: string, tool: string }} [mcp] mcp: which server and tool
 * @property {string} [name] other: the tool's own name
 * @property {string} [error] a failed call: the error, verbatim
 * @property {TodoItem[]} [todos] todo: the step list snapshot written by this call
 * @property {string} [thinking] think: what the agent thought, in Markdown (components §6 “Thinking”)
 * @property {boolean} [summary] think: true when `thinking` is a concise summary shown inline in the process stream
 * @property {string} [session] create: the session the agent started with `cove create` (components §6 “Creation”); the line names it, nothing opens under it
 */

/**
 * @typedef {({ kind: "command", command: string, lines: string[], exit?: number | undefined, ms?: number | undefined } & OutputState)
 *   | { kind: "diff", change: Change }
 *   | { kind: "file", path: string, lines: string[] }
 *   | { kind: "files", files: FileRange[] }
 *   | { kind: "matches", query: string, where?: string | undefined, hits: Hit[] }
 *   | { kind: "todo", entries: TodoItem[] }
 *   | { kind: "input", entries: [string, string][] }
 *   | ({ kind: "output", lines: string[] } & OutputState)
 *   | { kind: "error", lines: string[] }
 *   | { kind: "thinking", markdown: string }} Part
 */

/**
 * The parts a tool line opens to, in order: think → what it thought (Markdown); run → the command, its output, exit code and time; edit →
 * the diff; write → the new file; read → the files and their lines; search → what, where and the
 * hits; fetch, MCP and other tools → the input (key: value) and the output (text or JSON); a failed
 * call ends with the error.
 * @param {Step} step
 * @param {{ changes?: Change[] }} turn
 * @returns {Part[]}
 */
export function toolDetail(step, turn) {
  /** @type {Part[]} */
  const parts = [];
  switch (step.tool) {
    case "think":
      if (step.thinking?.trim()) parts.push({ kind: "thinking", markdown: step.thinking });
      break;
    case "run":
      parts.push({ ...step.outputState, kind: "command", command: step.command ?? "", lines: step.output ?? [], exit: step.exit, ms: step.ms });
      break;
    case "edit": {
      if (step.edits) {
        for (const change of step.edits) parts.push({ kind: "diff", change });
      } else {
        const change = editChange(step, turn);
        if (change) parts.push({ kind: "diff", change });
      }
      break;
    }
    case "write":
      parts.push({ kind: "file", path: step.path ?? "", lines: step.content ?? [] });
      break;
    case "read":
      parts.push({ kind: "files", files: step.files ?? [] });
      break;
    case "search":
      parts.push({ kind: "matches", query: step.query ?? "", where: step.where, hits: step.hits ?? [] });
      break;
    case "todo":
      if (step.todos !== undefined) parts.push({ kind: "todo", entries: step.todos });
      else if (step.output?.length || step.outputState) parts.push({ ...step.outputState, kind: "output", lines: step.output ?? [] });
      break;
    default: {
      if (step.input) parts.push({ kind: "input", entries: Object.entries(step.input).map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v)]) });
      const out = step.json !== undefined ? JSON.stringify(step.json, null, 2).split("\n") : step.output;
      if (out?.length || step.outputState) parts.push({ ...step.outputState, kind: "output", lines: out ?? [] });
    }
  }
  if (step.error) parts.push({ kind: "error", lines: step.error.split("\n") });
  return parts;
}

/** @param {string} text */
export const outputLines = (text) => (text ? text.replace(/\n$/, "").split("\n") : []);

/** Apply the reader byte limit to sample output already available in full.
 * @param {Step} step @param {number} maxBytes @returns {Step}
 */
export function readerOutput(step, maxBytes) {
  const text = step.json !== undefined ? JSON.stringify(step.json, null, 2) : step.output?.join("\n");
  // Each UTF-16 code unit needs at most three UTF-8 bytes. Avoid allocating for small samples.
  if (!text || text.length * 3 <= maxBytes) return step;
  const { read } = new TextEncoder().encodeInto(text, new Uint8Array(maxBytes));
  return read === text.length ? step : { ...step, json: undefined, output: outputLines(text.slice(0, read)), outputState: { partial: true } };
}

/**
 * Rebuild only the part that requested the read. An agent-cut field beside it stays partial.
 * @param {Part} part @param {import("./item-content.js").ReadPage} read @param {number} maxBytes
 * @returns {Promise<Part>}
 */
export async function completePart(part, read, maxBytes) {
  if (part.kind === "diff") return { kind: "diff", change: await completeChange(part.change, read, maxBytes) };
  if (!("pending" in part) || !part.pending) return part;
  const { pending, ...rest } = part;
  const fields = [];
  for (const { field, value } of pending) {
    fields.push(value.truncated === "bridge" ? await readToolField(field, value.bytes, read, maxBytes) : value);
  }
  return { ...rest, lines: fields.flatMap((f) => outputLines(f.text)), partial: fields.some((f) => !!f.truncated) };
}

/**
 * An edit's change: its own diff, or the turn's change to the same file.
 * @param {Step} step
 * @param {{ changes?: Change[] }} turn
 * @returns {Change | null}
 */
export function editChange(step, turn) {
  if (step.diff) {
    const add = step.diff.filter((l) => l[0] === "+").length;
    const del = step.diff.filter((l) => l[0] === "-").length;
    return { path: step.path ?? "", add, del, diff: step.diff };
  }
  return turn.changes?.find((c) => c.path === step.path) ?? null;
}

/**
 * The lines of a part that 「展开全部 N 行」 counts: output, diff, file and error lines. Lists (files,
 * hits, input) are short and show whole: 0.
 * @param {Part} part
 */
export function partLines(part) {
  switch (part.kind) {
    case "command":
    case "file":
    case "output":
    case "error":
      return part.lines.length;
    case "diff":
      return part.change.diff.length;
    default:
      return 0;
  }
}

/** @param {Part} part */
export const isLong = (part) => partLines(part) > PREVIEW_LINES;

/**
 * A part cut to its first PREVIEW_LINES lines (what shows before 「展开全部」); short parts as they are.
 * @param {Part} part
 * @returns {Part}
 */
export function preview(part) {
  if (!isLong(part)) return part;
  if (part.kind === "diff") return { ...part, change: { ...part.change, diff: part.change.diff.slice(0, PREVIEW_LINES) } };
  if ("lines" in part) return { ...part, lines: part.lines.slice(0, PREVIEW_LINES) };
  return part;
}

/** The sample hub accepts a prompt and starts the turn in the same event. Queued and held prompts have no step.
 * @param {{live?: boolean, stream?: string, steps?: readonly unknown[], held?: boolean, sending?: boolean, unsent?: unknown} | undefined} turn
 * @param {string} since
 */
export function sampleStep(turn, since) {
  if (turn?.held || turn?.sending || turn?.unsent) return;
  return { kind: turn?.live && !turn.stream && !turn.steps?.length ? "think" : "other", since };
}
