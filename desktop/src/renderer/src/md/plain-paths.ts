import { isWindowsPlatform, textPaths } from "../shared";

/*
 * Full paths in the plain text of a reply or a document become file links (design/files.md §6). The rule reads a
 * block's words as they are drawn, across bold and the like, so a path joined to a word in another style stays text;
 * inline code, links and pictures count as a word beside it. Only a path whole within one style becomes a link.
 */

export interface HastNode {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
  data?: unknown;
  position?: { start: { offset?: number | undefined }; end: { offset?: number | undefined } } | undefined;
}

/** Elements whose text is read as part of the line around them. */
const STYLES = new Set(["strong", "em", "del", "sup", "sub", "span"]);
/** Elements that are a word of their own, never looked into. */
const WORDS = new Set(["a", "code", "img"]);
const BREAKS = new Set(["br", "input"]);

type Role = "text" | "style" | "word" | "break" | "code" | "block";

function roleOf({ type, tagName = "" }: HastNode): Role {
  if (type === "text") return "text";
  if (type === "raw" || BREAKS.has(tagName)) return "break";
  if (STYLES.has(tagName)) return "style";
  if (WORDS.has(tagName)) return "word";
  return tagName === "pre" ? "code" : "block";
}

interface Piece {
  node: HastNode;
  parent: HastNode;
  start: number;
}

/** One block's words and the text nodes they come from. */
interface Line {
  text: string;
  pieces: Piece[];
}

/** Every block's words in document order; null stands for a code block. */
function linesOf(tree: HastNode): (Line | null)[] {
  const lines: (Line | null)[] = [];
  let line: Line = { text: "", pieces: [] };
  const flush = () => {
    if (line.text.trim()) lines.push(line);
    line = { text: "", pieces: [] };
  };
  const read = (node: HastNode, parent: HastNode) => {
    const role = roleOf(node);
    if (role === "text") {
      line.pieces.push({ node, parent, start: line.text.length });
      line.text += node.value ?? "";
    } else if (role === "word") line.text += "x";
    else if (role === "break") line.text += "\n";
    else if (role === "style") walk(node);
    else {
      flush();
      if (role === "code") lines.push(null);
      else walk(node);
      flush();
    }
  };
  const walk = (parent: HastNode) => {
    for (const node of parent.children ?? []) read(node, parent);
  };
  walk(tree);
  flush();
  return lines;
}

/** A character Markdown takes a `\` before as an escape. */
const PUNCTUATION = /[!-/:-@[-`{-~]/;

/**
 * Markdown takes a `\` at the end of a line for a line break, but on Windows a folder's path ends in one there. The `\`
 * is put back as text before the break.
 */
function keepLastBackslashes(parent: HastNode, source: string) {
  const children: HastNode[] = [];
  for (const node of parent.children ?? []) {
    const at = node.position?.start.offset;
    if (node.tagName === "br" && at !== undefined && source[at] === "\\") {
      const before = children.at(-1);
      const end = { offset: at + 1 };
      if (before?.type === "text") Object.assign(before, { value: `${before.value}\\`, position: before.position && { start: before.position.start, end } });
      else children.push({ type: "text", value: "\\", position: { start: { offset: at }, end } });
    }
    children.push(node);
    keepLastBackslashes(node, source);
  }
  if (parent.children) parent.children = children;
}

/** Where `path` ends in `source` when it is written from `at` on, an escape or not; -1 when it isn't. */
function writtenTo(path: string, source: string, at: number): number {
  let end = at;
  for (const ch of path) {
    if (source[end] === "\\" && source[end + 1] === ch && PUNCTUATION.test(ch)) end += 2;
    else if (source.startsWith(ch, end)) end += ch.length;
    else return -1;
  }
  return end;
}

/**
 * Gives the paths of a text node, asked for in order, as the source between two places has them. Markdown takes the `\`
 * before punctuation for an escape, so `C:\a\.cove\b.md` draws as `C:\a.cove\b.md`; the link keeps the path that was
 * written, unless the source escaped it on purpose.
 */
function pathsAsWritten({ node, parent }: Piece, source: string, platform: string | undefined) {
  // A node cut at a web address has no position of its own.
  const { start, end } = (node.position ?? parent.position) || {};
  const raw = source.slice(start?.offset ?? 0, end?.offset ?? 0);
  let at = 0;
  return (path: string) => {
    for (let from = raw.indexOf(path.charAt(0), at); from >= 0; from = raw.indexOf(path.charAt(0), from + 1)) {
      const to = writtenTo(path, raw, from);
      if (to < 0) continue;
      at = to;
      const written = raw.slice(from, to);
      return textPaths(written, platform)[0]?.link === written ? written : path;
    }
    return path;
  };
}

/** A text node cut at the paths in it (`found`, in the node's own places). */
function linkPaths(piece: Piece, found: ReturnType<typeof textPaths>, source: string, platform: string | undefined): HastNode[] {
  const value = piece.node.value ?? "";
  const written = isWindowsPlatform(platform) ? pathsAsWritten(piece, source, platform) : (path: string) => path;
  const parts: HastNode[] = [];
  let done = 0;
  for (const { start, end, link } of found) {
    parts.push({ type: "text", value: value.slice(done, start) });
    parts.push({ type: "element", tagName: "a", properties: { dataPath: written(link) }, children: [{ type: "text", value: value.slice(start, end) }] });
    done = end;
  }
  parts.push({ type: "text", value: value.slice(done) });
  return parts.filter((part) => part.value !== "");
}

/** Links the paths in one line's text nodes: gives each node with some the parts that take its place. */
function linkLine({ text, pieces }: Line, live: boolean, source: string, platform: string | undefined): [Piece, HastNode[]][] {
  const found = textPaths(text, platform, live);
  const linked: [Piece, HastNode[]][] = [];
  let next = 0;
  for (const piece of pieces) {
    const { node, start } = piece;
    const end = start + (node.value ?? "").length;
    const inside: typeof found = [];
    for (let path = found[next]; path && path.start < end; path = found[++next]) {
      // One that reaches into another style or a word beside it is none.
      if (path.start >= start && path.end <= end) inside.push({ ...path, start: path.start - start, end: path.end - start });
    }
    if (inside.length > 0) linked.push([piece, linkPaths(piece, inside, source, platform)]);
  }
  return linked;
}

/** The rehype step: each path becomes an `a` that carries it as `dataPath`. `live`: the text is still arriving. */
export function linkTextPaths({ platform, live }: { platform: string | undefined; live: boolean }) {
  return (tree: HastNode, file: { toString(): string }) => {
    const source = String(file);
    if (isWindowsPlatform(platform)) keepLastBackslashes(tree, source);
    const lines = linesOf(tree);
    const linked = lines.flatMap((line, i) => (line ? linkLine(line, live && i === lines.length - 1, source, platform) : []));
    const parts = new Map(linked.map(([{ node }, nodes]) => [node, nodes]));
    for (const parent of new Set(linked.map(([piece]) => piece.parent))) parent.children = parent.children?.flatMap((node) => parts.get(node) ?? [node]) ?? [];
  };
}
