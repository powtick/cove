// Pure parsers for `git status --porcelain=v1 -b -uall -z`, unified `git diff` hunks,
// binary sniffing (8 KiB NUL check), and MIME type detection for B7 node `fs/*` operations.
import { FS_BINARY_SNIFF_BYTES } from "../../shared/constants.js";
import { isWindowsAbsolutePath, joinRelativePathFor } from "../../shared/path-forms.js";

export type GitMark = "A" | "M" | "D" | "U";

export interface ParsedGitStatusItem {
  readonly path: string;
  readonly status: GitMark;
}

export interface ParsedGitStatus {
  readonly branch?: string;
  readonly items: readonly ParsedGitStatusItem[];
}

export interface DiffHunk {
  readonly old_start: number;
  readonly old_lines: number;
  readonly new_start: number;
  readonly new_lines: number;
  readonly lines: readonly string[];
}

function joinGitPath(root: string, rel: string, platform: string): string {
  return joinRelativePathFor(platform, root, rel.replace(/^[\\/]+/, ""));
}

function parseBranchHeader(header: string): string | undefined {
  const body = header.slice(3).trim();
  if (body.length === 0 || body.startsWith("HEAD (no branch)") || body.startsWith("(no branch)")) return undefined;
  const unbornPrefix = "No commits yet on ";
  if (body.startsWith(unbornPrefix)) {
    const name = body.slice(unbornPrefix.length).trim();
    return name.length > 0 ? name : undefined;
  }
  const initialPrefix = "Initial commit on ";
  if (body.startsWith(initialPrefix)) {
    const name = body.slice(initialPrefix.length).trim();
    return name.length > 0 ? name : undefined;
  }
  const dots = body.indexOf("...");
  const branch = (dots >= 0 ? body.slice(0, dots) : body).trim();
  return branch.length > 0 ? branch : undefined;
}

function classifyPorcelainCode(x: string, y: string): GitMark | undefined {
  if (x === "?" && y === "?") return "U";
  if (x === "!" && y === "!") return undefined;
  if (x === "D" || y === "D") return "D";
  if (x === "A" || y === "A") return "A";
  if (x === "M" || y === "M" || x === "T" || y === "T" || x === "U" || y === "U") return "M";
  return undefined;
}

function applyPorcelainEntry(tokens: readonly string[], index: number, repoRoot: string, platform: string, byPath: Map<string, GitMark>): number {
  const entry = tokens[index] ?? "";
  if (entry.length < 4) return index;
  const x = entry[0] ?? " ";
  const y = entry[1] ?? " ";
  const relPath = entry.slice(3);
  if (relPath.length === 0) return index;

  if (x === "R" || x === "C") {
    // In `-z` porcelain v1 format, rename/copy emits `XY <new>\0<old>\0`.
    const oldRel = tokens[index + 1] ?? "";
    byPath.set(joinGitPath(repoRoot, relPath, platform), "A");
    if (x === "R" && oldRel.length > 0) {
      byPath.set(joinGitPath(repoRoot, oldRel, platform), "D");
    }
    return index + 1;
  }

  const mark = classifyPorcelainCode(x, y);
  if (mark !== undefined) {
    byPath.set(joinGitPath(repoRoot, relPath, platform), mark);
  }
  return index;
}

/** Parses `git status --porcelain=v1 -b -uall -z` output into absolute paths relative to `repoRoot`. */
export function parseGitStatusPorcelainZ(stdout: string, repoRoot: string, platform: string = isWindowsAbsolutePath(repoRoot) ? "win32" : "linux"): ParsedGitStatus {
  const tokens = stdout.split("\0");
  let branch: string | undefined;
  const byPath = new Map<string, GitMark>();

  for (let i = 0; i < tokens.length; i += 1) {
    const entry = tokens[i] ?? "";
    if (entry.length === 0) continue;
    if (entry.startsWith("## ")) {
      branch = parseBranchHeader(entry);
      continue;
    }
    i = applyPorcelainEntry(tokens, i, repoRoot, platform, byPath);
  }

  const items: ParsedGitStatusItem[] = [...byPath.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([path, status]) => ({ path, status }));

  return {
    ...(branch === undefined ? {} : { branch }),
    items,
  };
}

const HUNK_HEADER_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

interface MutableDiffHunk {
  old_start: number;
  old_lines: number;
  new_start: number;
  new_lines: number;
  lines: string[];
}

function parseHunkHeader(line: string): MutableDiffHunk | undefined {
  const header = HUNK_HEADER_RE.exec(line);
  if (!header) return undefined;
  return {
    old_start: Number(header[1] ?? 0),
    old_lines: header[2] === undefined ? 1 : Number(header[2]),
    new_start: Number(header[3] ?? 0),
    new_lines: header[4] === undefined ? 1 : Number(header[4]),
    lines: [],
  };
}

function isDiffBodyLine(line: string): boolean {
  return line.startsWith("+") || line.startsWith("-") || line.startsWith(" ") || line.startsWith("\\ No newline at end of file");
}

/** Parses standard unified `git diff` output into structured hunks. */
export function parseUnifiedDiffHunks(stdout: string): DiffHunk[] {
  const hunks: DiffHunk[] = [];
  let current: MutableDiffHunk | undefined;

  for (const rawLine of stdout.split("\n")) {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    const nextHunk = parseHunkHeader(line);
    if (nextHunk) {
      if (current) hunks.push(current);
      current = nextHunk;
      continue;
    }
    if (!current) continue;
    if (isDiffBodyLine(line)) {
      current.lines.push(line);
    } else if (line.startsWith("diff --git ")) {
      hunks.push(current);
      current = undefined;
    }
  }
  if (current) hunks.push(current);
  return hunks;
}

/** Synthesizes a single all-added hunk for an untracked non-binary text file. */
export function buildUntrackedFileHunks(text: string): DiffHunk[] {
  if (text.length === 0) return [];
  const rawLines = text.endsWith("\n") ? text.slice(0, -1).split("\n") : text.split("\n");
  return [
    {
      old_start: 0,
      old_lines: 0,
      new_start: 1,
      new_lines: rawLines.length,
      lines: rawLines.map((l) => `+${l}`),
    },
  ];
}

/** Returns true when a NUL byte (`0x00`) appears within the first `FS_BINARY_SNIFF_BYTES` (8 KiB). */
export function isBinaryContent(bytes: Uint8Array): boolean {
  const limit = Math.min(bytes.byteLength, FS_BINARY_SNIFF_BYTES);
  for (let i = 0; i < limit; i += 1) {
    if (bytes[i] === 0) return true;
  }
  return false;
}

const EXT_MIME: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".pdf": "application/pdf",
  ".zip": "application/zip",
  ".gz": "application/gzip",
  ".json": "application/json",
  ".md": "text/markdown; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".ts": "text/typescript; charset=utf-8",
};

function matchesPrefix(bytes: Uint8Array, prefix: readonly number[]): boolean {
  if (bytes.byteLength < prefix.length) return false;
  for (let i = 0; i < prefix.length; i += 1) {
    if (bytes[i] !== prefix[i]) return false;
  }
  return true;
}

function sniffMagicMime(head: Uint8Array): string | undefined {
  if (matchesPrefix(head, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (matchesPrefix(head, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (matchesPrefix(head, [0x47, 0x49, 0x46, 0x38])) return "image/gif";
  if (matchesPrefix(head, [0x25, 0x50, 0x44, 0x46, 0x2d])) return "application/pdf";
  if (matchesPrefix(head, [0x50, 0x4b, 0x03, 0x04])) return "application/zip";
  if (matchesPrefix(head, [0x1f, 0x8b])) return "application/gzip";
  if (head.byteLength >= 12 && matchesPrefix(head, [0x52, 0x49, 0x46, 0x46]) && head[8] === 0x57 && head[9] === 0x45 && head[10] === 0x42 && head[11] === 0x50) {
    return "image/webp";
  }
  return undefined;
}

/** Detects a file's MIME type from magic bytes first, then filename extension, then text/binary fallback. */
export function detectMimeType(filePath: string, head: Uint8Array, binary: boolean): string {
  const magic = sniffMagicMime(head);
  if (magic !== undefined) return magic;
  const dot = filePath.lastIndexOf(".");
  if (dot >= 0) {
    const ext = filePath.slice(dot).toLowerCase();
    const mapped = EXT_MIME[ext];
    if (mapped !== undefined) return mapped;
  }
  return binary ? "application/octet-stream" : "text/plain; charset=utf-8";
}
