// One tool call can contain multiple edits to the same file. Keep their order and original
// content indices: item/content addresses the first of patch, new_text, old_text per block.
import { readToolField } from "./item-content.js";

/** @typedef {import("./item-content.js").Bounded} Bounded */
/** @typedef {{ field: string, change: string, path: {path: string}, patch?: Bounded | undefined, old_text?: Bounded | undefined, new_text?: Bounded | undefined }} Fragment */
/** @typedef {{ path: string, add: number, del: number, diff: string[], deleted?: boolean, partial?: boolean, pending?: Fragment[] }} Change */

/** @param {Fragment} part */
function readableField(part) {
  const field = part.patch ? "patch" : part.new_text ? "new_text" : "old_text";
  return part[field]?.truncated === "bridge" ? field : undefined;
}

/** @param {Bounded | undefined} value @param {boolean} fetching */
function lines(value, fetching) {
  if (!value?.text) return [];
  const text = fetching ? value.text.split("\n…\n", 1)[0] : value.text;
  return text ? text.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n") : [];
}

/** @param {Fragment} part @param {boolean} fetching */
function rows(part, fetching) {
  const field = fetching && readableField(part);
  const added = part.change === "add";
  if (part.patch?.text) {
    const patch = lines(part.patch, field === "patch");
    const start = patch.findIndex((line) => line.startsWith("@@"));
    const body = start < 0 ? patch : patch.slice(start);
    return added ? body.filter((line) => line.startsWith("+")).map((line) => ` ${line.slice(1)}`) : body;
  }
  return [...lines(part.old_text, field === "old_text").map((line) => `-${line}`), ...lines(part.new_text, field === "new_text").map((line) => `${added ? " " : "+"}${line}`)];
}

/** @param {string} path @param {Fragment[]} parts @param {boolean} canRead @returns {Change} */
function fileChange(path, parts, canRead) {
  const fetching = canRead && parts.some(readableField);
  const diff = parts.flatMap((part) => rows(part, fetching));
  const partial = parts.some((p) => (p.patch ? p.patch.truncated : p.old_text?.truncated || p.new_text?.truncated));
  return {
    path,
    diff,
    add: parts[0]?.change === "add" ? diff.length : diff.filter((line) => line.startsWith("+")).length,
    del: diff.filter((line) => line.startsWith("-")).length,
    ...(parts[0]?.change === "delete" && { deleted: true }),
    ...(fetching ? { pending: parts } : partial && { partial: true }),
  };
}

/** @param {Fragment[]} fragments @param {boolean} canRead */
export function editsOf(fragments, canRead) {
  /** @type {Map<string, Fragment[]>} */
  const files = new Map();
  for (const part of fragments) {
    const path = part.path.path;
    const file = files.get(path);
    if (file) file.push(part);
    else files.set(path, [part]);
  }
  return Array.from(files, ([path, parts]) => fileChange(path, parts, canRead));
}

/** @param {Change} change @param {import("./item-content.js").ReadPage} read @param {number} maxBytes */
export async function completeChange(change, read, maxBytes) {
  if (!change.pending) return change;
  const parts = [];
  for (const part of change.pending) {
    const key = readableField(part);
    const value = key && part[key];
    parts.push(key && value ? { ...part, [key]: await readToolField(part.field, value.bytes, read, maxBytes) } : part);
  }
  return fileChange(change.path, parts, false);
}

/** @typedef {{ kind: "hunk" | "marker" | "add" | "del" | "ctx", number: number | null, sign: string, text: string }} DiffRow */

/** New line numbers, except on removed lines. Hunk headers and no-newline markers have none.
 * @param {string[]} diff
 * @returns {DiffRow[]}
 */
export function diffRows(diff) {
  let before = 1;
  let after = 1;
  return diff.map((line) => {
    if (line.startsWith("@@")) {
      const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
      if (hunk) {
        before = Number(hunk[1]);
        after = Number(hunk[2]);
      }
      return { kind: "hunk", number: null, sign: "", text: line };
    }
    if (line.startsWith("\\ No newline")) return { kind: "marker", number: null, sign: "", text: line };
    const text = line.slice(1);
    if (line[0] === "-") return { kind: "del", number: before++, sign: "-", text };
    if (line[0] === "+") return { kind: "add", number: after++, sign: "+", text };
    before++;
    return { kind: "ctx", number: after++, sign: line[0] ?? " ", text };
  });
}
