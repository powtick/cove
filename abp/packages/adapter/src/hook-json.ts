// Edit validated JSON while retaining the source spelling and order of untouched members.
import { isJsonObject, type JsonObject, type JsonValue, jsonEqual } from "@agent-bridge/protocol";

interface Part {
  start: number;
  end: number;
  children: { key?: string; start: number; part: Part }[];
}

// JSON.parse has already validated the document. Tokens only locate the original byte ranges.
function parts(text: string): Part {
  const tokens = text.matchAll(/"(?:\\[\s\S]|[^"\\])*"|[{}[\],:]|[^\s{}[\],:"]+/g);
  let token = tokens.next().value!;
  function read(): Part {
    const start = token.index;
    const kind = token[0];
    const part: Part = { start, end: start + kind.length, children: [] };
    token = tokens.next().value!;
    if (kind !== "{" && kind !== "[") return part;
    while (token[0] !== "}" && token[0] !== "]") {
      const fieldStart = token.index;
      let key: string | undefined;
      if (kind === "{") {
        key = JSON.parse(token[0]) as string;
        tokens.next(); // colon
        token = tokens.next().value!;
      }
      part.children.push({ ...(key === undefined ? {} : { key }), start: fieldStart, part: read() });
      if (token[0] === ",") token = tokens.next().value!;
    }
    part.end = token.index + 1;
    token = tokens.next().value!;
    return part;
  }
  return read();
}

export type HookJsonPath = readonly (string | number)[];
export type HookJsonFields = (path: HookJsonPath) => readonly string[];

/** Native deserializers can distinguish repeated fields and original number tokens. */
export function hookJsonFields(text: string): HookJsonFields {
  let root: Part | undefined;
  return (path) => {
    root ??= parts(text);
    let nodes = [root];
    for (const key of path) {
      nodes = nodes.flatMap((node) => {
        if (typeof key === "number") return node.children[key]?.part ?? [];
        return node.children.filter((field) => field.key === key).map((field) => field.part);
      });
    }
    return nodes.map((node) => text.slice(node.start, node.end));
  };
}

export function editHookJson(text: string, before: JsonObject, after: JsonObject): string {
  if (jsonEqual(before, after)) return text;
  const root = parts(text);
  function render(node: Part, old: JsonValue, next: JsonValue): string {
    if (jsonEqual(old, next)) return text.slice(node.start, node.end);
    const first = node.children[0];
    const last = node.children.at(-1);
    const leading = text.slice(node.start + 1, first?.start ?? node.end - 1);
    const trailing = last ? text.slice(last.part.end, node.end - 1) : "";
    const rows: string[] = [];
    const append = (value: string, i?: number) => {
      const prior = i === undefined || i === 0 ? undefined : node.children[i - 1];
      const current = i === undefined ? undefined : node.children[i];
      const sep = prior && current ? text.slice(prior.part.end, current.start) : `,${leading}`;
      rows.push((rows.length ? sep : "") + value);
    };
    if (isJsonObject(old) && isJsonObject(next)) {
      // JSON readers use the last occurrence. Keep earlier spellings opaque when editing the effective value.
      const members = new Map(node.children.map((item, index) => [item.key!, index]));
      for (const [i, child] of node.children.entries()) {
        const key = child.key!;
        if (!Object.hasOwn(next, key)) continue;
        const value = members.get(key) === i ? render(child.part, old[key]!, next[key]!) : text.slice(child.part.start, child.part.end);
        append(text.slice(child.start, child.part.start) + value, i);
      }
      for (const [key, value] of Object.entries(next)) {
        if (!members.has(key)) append(`${JSON.stringify(key)}: ${JSON.stringify(value)}`);
      }
    } else if (Array.isArray(old) && Array.isArray(next)) {
      // The plan keeps user handlers in order. A partially edited matcher still shares its surviving handlers.
      let cursor = 0;
      for (const item of next) {
        const i = old.findIndex((entry, index) => index >= cursor && (jsonEqual(entry, item) || sharedHandler(entry, item)));
        if (i < 0) append(JSON.stringify(item));
        else {
          append(render(node.children[i]!.part, old[i]!, item), i);
          cursor = i + 1;
        }
      }
    } else return JSON.stringify(next);
    if (rows.length === 0) return Array.isArray(next) ? "[]" : "{}";
    return text[node.start] + leading + rows.join("") + trailing + text[node.end - 1];
  }
  return text.slice(0, root.start) + render(root, before, after) + text.slice(root.end);
}

function sharedHandler(old: JsonValue, next: JsonValue): boolean {
  if (!isJsonObject(old) || !isJsonObject(next) || !Array.isArray(old.hooks) || !Array.isArray(next.hooks)) return false;
  const previous = old.hooks;
  return next.hooks.some((h) => previous.includes(h));
}
