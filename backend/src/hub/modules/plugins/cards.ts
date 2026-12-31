// Plugin content is untrusted. Keep the wire ids unchanged and normalize display strings only.
import type { JsonObject } from "@agent-bridge/protocol";
import * as z from "zod";
import { type CardBlock, cardSelections, choiceProperty, PluginApprovalResultSchema, type PluginTool, pluginFileFields, previewInput } from "../../../ops/index.js";
import { CARD } from "../../../shared/constants.js";
import type { FrozenCall } from "../../db/repos/plugin-approvals.js";
import { argumentProblem } from "./tools.js";

const controls = /[\p{Cc}\p{Cf}\u2028\u2029]|\u034f/gu;

function emojiJoiner(line: string, i: number) {
  return /\p{Extended_Pictographic}[\uFE0F\p{Emoji_Modifier}]?$/u.test(line.slice(Math.max(0, i - 4), i)) && /^\p{Extended_Pictographic}/u.test(line.slice(i + 1, i + 3));
}

function marker(c: string, count = 1) {
  const code = (c.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0");
  return `‹U+${code}${count > 1 ? ` ×${count}` : ""}›`;
}

function control(c: string, line: string, index: number, multiline: boolean) {
  if (c === "\t") return multiline ? c : " ";
  if (c === "\n" || c === "\u2028" || c === "\u2029") return multiline ? "\n" : " ";
  if (c === "\u200d" && emojiJoiner(line, index)) return c;
  if (/\p{Bidi_Control}|\p{Cc}/u.test(c)) return marker(c);
  return undefined;
}

export function visible(s: string, multiline = false) {
  const line = s.replace(/\r\n?/g, "\n");
  const parts: string[] = [];
  let end = 0;
  let first = "";
  let count = 0;
  for (const { 0: c, index } of line.matchAll(controls)) {
    const gap = line.slice(end, index);
    end = index + c.length;
    // Mail preheaders alternate invisible padding with spaces. Count only the invisible characters.
    const replacement = control(c, line, index, multiline);
    if (count && replacement === undefined && /^[ \u00a0]*$/.test(gap)) {
      count++;
      continue;
    }
    if (count) parts.push(marker(first, count));
    count = 0;
    parts.push(gap);
    if (replacement === undefined) {
      first = c;
      count = 1;
    } else parts.push(replacement);
  }
  if (count) parts.push(marker(first, count));
  parts.push(line.slice(end));
  return parts.join("");
}

const fallbackInput = previewInput.omit({ verb: true });

function fallback(tool: PluginTool, args: JsonObject) {
  const props = tool.input_schema.properties;
  const blocks: CardBlock[] = [];
  const files = pluginFileFields(tool.input_schema);
  for (const [key, arg] of Object.entries(args)) {
    if (files.has(key)) continue;
    const prop = props && typeof props === "object" && !Array.isArray(props) ? props[key] : undefined;
    const label = prop && typeof prop === "object" && !Array.isArray(prop) && typeof prop.title === "string" ? prop.title : key;
    const value = typeof arg === "string" ? arg : JSON.stringify(arg, null, 2);
    if ((arg !== null && typeof arg === "object") || value.length > CARD.label || /[\r\n]/.test(value)) {
      blocks.push({ kind: "text", label, text: value });
      continue;
    }
    const last = blocks.at(-1);
    if (last?.kind === "fields" && last.items.length < CARD.items) last.items.push({ label, value });
    else blocks.push({ kind: "fields", items: [{ label, value }] });
  }
  return { title: tool.title, blocks: blocks.length ? blocks : [{ kind: "text", text: tool.description }] };
}

function parse<T extends z.ZodType>(schema: T, value: unknown): z.output<T> {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    if (!issue) throw new Error("Invalid card.");
    throw new Error("card." + issue.path.join(".") + ": " + issue.message);
  }
  return parsed.data;
}

type CardFile = { ref: string; path: string; name: string; size: number; type: string };
function fileItem(file: CardFile) {
  return { text: visible(file.name), file: "tool-" + file.ref, size: file.size, type: file.type };
}

export function makeCard(tool: PluginTool, args: JsonObject, raw?: unknown, identity: { plugin: string; account?: string; device?: string } = { plugin: tool.name }, files: readonly CardFile[] = []) {
  const input: z.infer<typeof fallbackInput> & { verb?: string } = raw === undefined ? parse(fallbackInput, fallback(tool, args)) : parse(previewInput, raw);
  return normalize(input, args, identity, tool, files);
}

export function eventBlocks(blocks: unknown) {
  if (blocks === undefined) return undefined;
  try {
    const input = parse(fallbackInput, { title: "Event", blocks });
    return normalize(input, {}, { plugin: "Event" }).blocks;
  } catch {
    // A bad optional rendering must never reject a service event or stop the cursor.
    return undefined;
  }
}

function normalize(
  input: z.infer<typeof fallbackInput> & { verb?: string },
  args: JsonObject,
  identity: { plugin: string; account?: string; device?: string },
  tool?: PluginTool,
  files: readonly CardFile[] = [],
) {
  const remaining = new Map(files.map((f) => [f.path, f]));
  const ids = new Set<string>();
  const blocks = input.blocks.map((b, i): CardBlock => {
    const fail = (why: string): never => {
      throw new Error("card.blocks." + i + ": " + why);
    };
    switch (b.kind) {
      case "text":
        return { ...b, ...(b.label && { label: visible(b.label) }), text: visible(b.text, true) };
      case "source":
        return { ...b, label: visible(b.label), text: visible(b.text, true), ...(b.from && { from: visible(b.from) }) };
      case "list":
        return {
          ...b,
          ...(b.label && { label: visible(b.label) }),
          items: b.items.map((item) => {
            if (item.file === undefined) return { ...item, text: visible(item.text), ...(item.note && { note: visible(item.note) }) };
            const file = remaining.get(item.file);
            if (!file) return fail("Unknown or repeated file.");
            remaining.delete(item.file);
            return fileItem(file);
          }),
        };
      case "fields":
        return {
          ...b,
          items: b.items.map((f, j) => {
            if (f.format === "time" && [f.value, f.before].some((t) => t !== undefined && !z.iso.datetime({ offset: true }).safeParse(t).success)) fail("items." + j + " requires an ISO timestamp");
            return { ...f, label: visible(f.label), value: visible(f.value), ...(f.before !== undefined && { before: visible(f.before) }) };
          }),
        };
      case "choice": {
        if (!tool) return fail("event choice");
        return choiceBlock(b, tool, args, ids, fail);
      }
      default:
        return fail("unknown block");
    }
  });
  if (remaining.size) blocks.push({ kind: "list", items: [...remaining.values()].map(fileItem) });
  const card = { ...input, ...identity, title: visible(input.title), ...(input.verb !== undefined && { verb: visible(input.verb) }), blocks };
  parse(PluginApprovalResultSchema, card);
  const encoded = JSON.stringify(card);
  if (files.some((f) => encoded.includes(JSON.stringify(f.path).slice(1, -1)))) throw new Error("Use the file field for a temporary path.");
  if (Buffer.byteLength(encoded) > CARD.bytes) throw new Error("card exceeds " + CARD.bytes + " UTF-8 bytes");
  return card;
}

export function choose(call: FrozenCall, input: unknown = {}) {
  const answers = parse(cardSelections, input);
  const blocks = call.card.blocks.filter((b) => b.kind === "choice");
  if (Object.keys(answers).some((k) => !blocks.some((b) => b.id === k))) throw new Error("Choice is not on the card.");
  const choices: JsonObject = {};
  for (const b of blocks) {
    const answer = Object.hasOwn(answers, b.id) ? answers[b.id] : b.multi ? b.selected : b.selected[0];
    const values = Array.isArray(answer) ? answer : [answer];
    if (answer === undefined || !!b.multi !== Array.isArray(answer) || new Set(values).size !== values.length || values.some((v) => !b.options.some((o) => o.id === v)))
      throw new Error("Invalid selection for " + b.id);
    choices[b.id] = answer;
  }
  const args = { ...call.arguments, ...choices };
  const issue = argumentProblem(call.tool, args);
  if (issue) throw new Error(issue);
  return { args, choices };
}

function choiceBlock(b: Extract<z.infer<typeof previewInput>["blocks"][number], { kind: "choice" }>, tool: PluginTool, args: JsonObject, ids: Set<string>, fail: (reason: string) => never): CardBlock {
  const property = choiceProperty(tool, b.id);
  if (!property || !tool.choices?.includes(b.id) || ids.has(b.id) || property.multi !== !!b.multi) return fail("undeclared, repeated or mismatched choice");
  ids.add(b.id);
  const offered = new Set(b.options.map((o) => o.id));
  if (offered.size !== b.options.length) return fail("duplicate option id");
  const original = args[b.id];
  const values = (Array.isArray(original) ? original : [original]).filter((v): v is string => typeof v === "string" && offered.has(v));
  const defaults = b.options.filter((o) => o.recommended).map((o) => o.id);
  const selected = values.length ? [...new Set(values)] : b.multi && Array.isArray(original) && !original.length ? [] : defaults;
  return {
    ...b,
    label: visible(b.label),
    options: b.options.map((o) => ({ ...o, label: visible(o.label), ...(o.detail && { detail: visible(o.detail) }) })),
    selected: b.multi ? selected : selected.slice(0, 1),
    minimum: property.minimum,
  };
}
