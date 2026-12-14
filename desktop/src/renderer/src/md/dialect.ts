import { linkedFile } from "@design/fixtures/files.js";
import remarkCjkFriendly from "remark-cjk-friendly";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";

/*
 * Parsing and rendering with react-markdown use the same plugins (design/foundations.md).
 * The CJK rule lets strong emphasis close next to Chinese punctuation.
 */

export const REMARK_PLUGINS = [remarkGfm, remarkCjkFriendly];

const processor = unified().use(remarkParse).use(REMARK_PLUGINS);

/** The syntax tree (mdast) of a piece of Markdown. */
type MdRoot = ReturnType<typeof processor.parse>;

export function parse(markdown: string): MdRoot {
  return processor.parse(markdown);
}

interface MdNode {
  type: string;
  depth?: number;
  value?: string;
  alt?: string | null | undefined;
  children?: MdNode[];
}

/** The text of a node, marks dropped: what a heading reads as in a list of contents. */
export function plainText(node: MdNode): string {
  if (node.value !== undefined) return node.value;
  if (node.type === "image") return node.alt ?? "";
  return (node.children ?? []).map(plainText).join("");
}

export interface Heading {
  level: number;
  text: string;
  /** h1, h2, …: every heading in document order, the same count the renderer anchors them with. */
  id: string;
}

/** Every heading, in order. */
export function headings(markdown: string): Heading[] {
  const out: Heading[] = [];
  const walk = (node: MdNode) => {
    if (node.type === "heading") out.push({ level: node.depth ?? 1, text: plainText(node), id: `h${out.length + 1}` });
    else for (const child of node.children ?? []) walk(child);
  };
  walk(parse(markdown));
  return out;
}

/** A plan's contents: the headings under its title (levels 2 and deeper). */
export function tableOfContents(markdown: string): Heading[] {
  return headings(markdown).filter((h) => h.level > 1);
}

/**
 * Markdown still arriving, made whole for drawing: an open code fence is closed, so the rest of the
 * reply does not flash as code and back (foundations §Type “Conversation body”, streaming output).
 */
export function closeOpen(markdown: string): string {
  const fences = markdown.split("\n").filter((line) => /^\s{0,3}(```|~~~)/.test(line)).length;
  return fences % 2 === 1 ? `${markdown}\n\`\`\`` : markdown;
}

/** A file path written in a reply (`src/export/csv.ts`, `/tmp/events.csv`): drawn as a file, not as code. */
export function isFilePath(text: string): boolean {
  return /^(?:~|\.{1,2})?\/?(?:[\w@.-]+\/)+[\w@.-]+\.[A-Za-z0-9]+(?::\d+)?$/.test(text);
}

/** The language a code fence names, as shiki knows it; unknown names stay plain text. */
export const LANGUAGES: Record<string, string> = {
  ts: "typescript",
  typescript: "typescript",
  tsx: "tsx",
  js: "javascript",
  javascript: "javascript",
  jsx: "jsx",
  json: "json",
  sh: "shellscript",
  bash: "shellscript",
  zsh: "shellscript",
  shell: "shellscript",
  console: "shellscript",
  py: "python",
  python: "python",
  swift: "swift",
  go: "go",
  rs: "rust",
  rust: "rust",
  sql: "sql",
  yml: "yaml",
  yaml: "yaml",
  toml: "toml",
  diff: "diff",
  css: "css",
  html: "html",
  md: "markdown",
  markdown: "markdown",
};

/** ABP links refer to the session host. No authorities, network paths or other URI schemes. */
export function fileLink(href: string): string | undefined {
  const uri = /^file:\/\/\/(?!\/)/i.test(href);
  if (!uri && !isFilePath(href)) return undefined;
  try {
    const parts = uri ? new URL(href) : undefined;
    if (parts && (parts.host || parts.search)) return undefined;
    const path = decodeURIComponent(parts?.pathname ?? href);
    if (!path || path.startsWith("//") || path.includes("\\") || path.includes("\0")) return undefined;
    return path + (parts?.hash ?? "");
  } catch {
    return undefined;
  }
}

/** A display path for a file chip, without its line anchor. */
export function sessionFile(path: string, cwd: string | undefined): string | undefined {
  return linkedFile(path, cwd, cwd)?.path;
}
