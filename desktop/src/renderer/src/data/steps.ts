// A turn's tool calls as the session page draws them (design/fixtures/tools.js, components §6 tool row details):
// one step per call, including all its files. Pure.

import type { Item, KnownItemBody, ToolContent } from "@agent-bridge/protocol";
import { editsOf } from "@design/fixtures/diffs.js";
import { type OutputField, outputLines } from "@design/fixtures/tools.js";
import type { Step } from "../conversation";

export type Body<T extends KnownItemBody["type"]> = Extract<KnownItemBody, { type: T }>;

export const lines = (text: string | undefined): string[] => outputLines(text ?? "");

export const msBetween = (from: string, to: string): number => Math.max(0, Date.parse(to) - Date.parse(from));

export function streamedText(stored: string, stream: string | undefined): string {
  if (!stream) return stored;
  return stored ? `${stored}${stream}` : stream;
}

/** A `reasoning` item as a thinking step (components §6 Thinking); without `ms` when the record gives no length. */
export function thoughtStep(body: Body<"reasoning">, item: Item, stream?: string): Step {
  const live = !item.final || Boolean(stream);
  return {
    id: item.id,
    tool: "think",
    label: "",
    thinking: streamedText(body.text ?? "", stream),
    ...(body.summary ? { summary: true } : {}),
    ...(live ? { live: true } : {}),
    ...(body.duration_ms === undefined ? {} : { ms: body.duration_ms }),
  };
}

export const contentOf = <T extends ToolContent["type"]>(content: readonly ToolContent[] | undefined, type: T) => (content ?? []).find((c): c is Extract<ToolContent, { type: T }> => c.type === type);

export const field = (input: unknown, key: string): string | undefined => {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return undefined;
  const value: unknown = Reflect.get(input, key);
  return typeof value === "string" ? value : undefined;
};

const record = (input: unknown): Record<string, unknown> => (typeof input === "object" && input !== null && !Array.isArray(input) ? { ...input } : {});

const isDiff = (block: ToolContent): block is Extract<ToolContent, { type: "diff" }> => block.type === "diff";

/** A command's own output takes priority. Other tools can have both a text block and an output. */
function toolOutput(call: Body<"tool_call">, source: Step["source"], stream?: string) {
  const fields: OutputField[] = [];
  const block = contentOf(call.content, call.kind === "execute" && !call.mcp ? "command" : "text");
  if (block && call.content) {
    const value = block.type === "command" ? block.output : block.text;
    if (value) fields.push({ field: `content.${call.content.indexOf(block)}`, value });
  }
  if (call.output && !(block?.type === "command" && block.output)) fields.push({ field: "output", value: call.output });
  const output = fields.flatMap(({ value }) => outputLines(value.text));
  if (stream && call.status === "running") {
    const extra = outputLines(stream);
    if (extra.length) output.push(...extra);
  }
  if (source && fields.some(({ value }) => value.truncated === "bridge")) return { output, source, outputState: { pending: fields } };
  if (fields.some(({ value }) => value.truncated)) return { output, outputState: { partial: true } };
  return { output };
}

function diffStep(base: Omit<Step, "tool">, call: Body<"tool_call">, source?: Step["source"]): Step | undefined {
  const fragments = call.content?.flatMap((block, index) => (isDiff(block) ? [{ ...block, field: `content.${index}` }] : []));
  if (!fragments?.length) return undefined;
  const edits = editsOf(fragments, !!source);
  const counts = edits.reduce((n, c) => ({ add: n.add + c.add, del: n.del + c.del }), { add: 0, del: 0 });
  const complete = edits.every((c) => !c.pending && !c.partial);
  return { ...base, tool: "edit", edits, ...(source && { source }), ...(complete && (counts.add || counts.del) ? { result: `+${counts.add} −${counts.del}` } : {}) };
}

function todoStep(base: Omit<Step, "tool">, call: Body<"tool_call">, source?: Step["source"], stream?: string): Step | undefined {
  const todoBlock = contentOf(call.content, "todo");
  if (call.kind !== "todo" && !todoBlock) return undefined;
  const todos = todoBlock?.entries.map((entry) => ({
    ...(entry.id ? { id: entry.id } : {}),
    text: entry.text,
    status: entry.status,
    ...(entry.active_text ? { activeText: entry.active_text } : {}),
  }));
  return { ...base, tool: "todo", ...(todos !== undefined ? { todos } : {}), ...toolOutput(call, source, stream) };
}

/** A tool call as a step of its turn (design/fixtures/tools.js). */
export function stepOf(call: Body<"tool_call">, source?: Step["source"], itemId?: string, stream?: string): Step {
  const base = {
    ...(itemId ? { id: itemId } : {}),
    label: call.title,
    kind: call.kind,
    ...(call.status === "failed" || call.status === "denied" ? { failed: true } : {}),
    ...(call.duration_ms === undefined ? {} : { ms: call.duration_ms }),
    ...(call.error ? { error: call.error } : {}),
  };
  const edited = diffStep(base, call, source);
  if (edited) return edited;
  if (call.mcp) return { ...base, tool: "mcp", mcp: call.mcp, input: record(call.input), ...toolOutput(call, source, stream) };
  const todo = todoStep(base, call, source, stream);
  if (todo) return todo;
  switch (call.kind) {
    case "execute": {
      const command = contentOf(call.content, "command");
      return {
        ...base,
        tool: "run",
        command: command?.command ?? field(call.input, "command") ?? call.title,
        ...toolOutput(call, source, stream),
        ...(command?.exit_code === undefined ? {} : { exit: command.exit_code }),
      };
    }
    case "edit":
    case "delete":
    case "move":
      return { ...base, tool: "edit", path: call.locations?.[0]?.path.path ?? "" };
    case "read":
      return { ...base, tool: "read", files: (call.locations ?? []).map((l) => ({ path: l.path.path, ...(l.line === undefined ? {} : { from: l.line }) })) };
    case "search": {
      const hits = contentOf(call.content, "matches")?.items ?? [];
      return {
        ...base,
        tool: "search",
        query: field(call.input, "pattern") ?? field(call.input, "query") ?? call.title,
        hits: hits.map((h) => ({ path: h.path?.path ?? h.url ?? "", line: h.line ?? 0, text: h.preview ?? h.title ?? "" })),
      };
    }
    case "fetch":
    case "web_search":
      return { ...base, tool: "fetch", input: record(call.input), ...toolOutput(call, source, stream) };
    default:
      return { ...base, tool: "other", name: call.name, input: record(call.input), ...toolOutput(call, source, stream) };
  }
}
