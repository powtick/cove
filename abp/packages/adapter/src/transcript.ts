/**
 * Session record files as a raw source (terminal form). The adapter says
 * where the agent keeps them, which paths may be read, which directories to
 * list for more files, how a file splits into records, and how to recognize
 * a file that was replaced; the product only reads bytes when asked.
 */
import { isJsonObject, type JsonObject, utf8Decode } from "@agent-bridge/protocol";

import type { FollowRequest } from "./decoder.js";
import type { Env } from "./resolve.js";

/** What path rules get. */
export interface PathContext {
  /** Home directory of the user the agent runs as. */
  readonly home: string;
  /** Agent version and facts from the product (config directories, …). */
  readonly env: Env;
}

/** A file the bridge reads for a session, as it follows it. */
export interface TranscriptFile {
  readonly path: string;
  /** `main`, the role a decoder's follow request named, `watch` for a file found by listing a watched directory, or `base` for another session's file read once (`DecodeOutput.bases`). */
  readonly role: FollowRequest["role"] | "watch" | "base";
  /** The follow request's key (a sub-agent id, a tool call id). */
  readonly key?: string;
}

/** Complete records found in a buffer, and how many bytes they used. */
export interface SplitResult {
  readonly records: readonly Uint8Array[];
  readonly consumed: number;
}

export interface TranscriptSource {
  /** Directories the bridge may read, as configured (config directory facts come through `env.facts`). */
  roots(ctx: PathContext): readonly string[];
  /** Whether `path` may be read. Default: {@link pathWithin} the roots. A forged hook cannot make the bridge read other files. */
  accepts?(path: string, ctx: PathContext): boolean;
  /** Directories to list for files of this session (sub-agent files, new segments in a new date directory). */
  watch?(main: string, ctx: PathContext & { readonly now_ms: number }): string[];
  /**
   * Whether a new file found in a watched directory belongs to the session
   * whose main file is `main` (a watched directory may be shared with other
   * sessions). Default: every file {@link accepts} allows.
   */
  belongs?(main: string, path: string): boolean;
  /**
   * Splits buffered bytes of a file into complete records. Default:
   * {@link splitLines}. A source whose files differ (session records, and
   * plain text the agent saved) tells them apart by the role the file was
   * followed in.
   */
  split?(buffer: Uint8Array, file: TranscriptFile): SplitResult;
  /** Fingerprint of a file from its first complete record, to notice a replaced file. Default: {@link recordDigest}. */
  ident?(first_record: Uint8Array): string;
}

/** A stored record is at most this large. A larger one is stored without the image data that does not fit ({@link trimRecord}). */
export const MAX_RECORD_BYTES = 2 * 1024 * 1024;
/** The longest record the bridge reads to trim it. A longer one is dropped (a `record_dropped` raw record says where). */
export const MAX_READ_RECORD_BYTES = 32 * 1024 * 1024;

/** Shorter runs of base64 characters are text, a path or an id. */
const MIN_DATA_BYTES = 4096;
const BASE64 = new Uint8Array(256);
for (const char of "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=") BASE64[char.charCodeAt(0)] = 1;

/**
 * The record with base64 data left out until it fits `max`: from the first
 * image on, those that fit stay. The rest of the record is unchanged, so its
 * text still decodes. Nothing when it is too large even without them.
 */
export function trimRecord(record: Uint8Array, max: number = MAX_RECORD_BYTES): Uint8Array | undefined {
  if (record.length <= max) return record;
  const runs: [start: number, end: number][] = [];
  let room = max - record.length;
  for (let i = 0; i < record.length; i++) {
    if (!BASE64[record[i]!]) continue;
    const start = i;
    while (i < record.length && BASE64[record[i]!]) i++;
    if (i - start < MIN_DATA_BYTES) continue;
    runs.push([start, i]);
    room += i - start;
  }
  if (room < 0) return undefined;
  const parts: Uint8Array[] = [];
  let at = 0;
  for (const [start, end] of runs) {
    if (end - start <= room) {
      room -= end - start;
      continue;
    }
    parts.push(record.subarray(at, start));
    at = end;
  }
  parts.push(record.subarray(at));
  const out = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/**
 * Splits on `\n`. Each complete line is one record (without the newline;
 * empty lines are dropped); a trailing partial line stays in the buffer.
 */
export function splitLines(buffer: Uint8Array): SplitResult {
  const records: Uint8Array[] = [];
  let start = 0;
  for (let i = 0; i < buffer.length; i++) {
    if (buffer[i] !== 0x0a) continue;
    if (i > start) records.push(buffer.slice(start, i));
    start = i + 1;
  }
  return { records, consumed: start };
}

/** FNV-1a (64 bit) of the bytes, as 16 hex digits: a fingerprint, not a security measure. */
export function recordDigest(bytes: Uint8Array): string {
  // 64-bit FNV-1a as two 32-bit halves. The prime is 0x100000001b3 = 0x100·2^32 + 0x1b3.
  let hi = 0xcbf29ce4;
  let lo = 0x84222325;
  for (const b of bytes) {
    lo = (lo ^ b) >>> 0;
    const [carry, low] = mul32(lo, 0x1b3);
    hi = (Math.imul(hi, 0x1b3) + carry + Math.imul(lo, 0x100)) >>> 0;
    lo = low;
  }
  return hi.toString(16).padStart(8, "0") + lo.toString(16).padStart(8, "0");
}

/** 32×32 → 64 bits as `[high, low]` (no BigInt). */
function mul32(a: number, b: number): [number, number] {
  const al = a & 0xffff;
  const ah = a >>> 16;
  const bl = b & 0xffff;
  const bh = b >>> 16;
  const u = al * bl;
  const v = ah * bl + Math.floor(u / 0x10000);
  const w = al * bh + (v & 0xffff);
  const hi = (ah * bh + Math.floor(v / 0x10000) + Math.floor(w / 0x10000)) >>> 0;
  const lo = (((w & 0xffff) << 16) | (u & 0xffff)) >>> 0;
  return [hi, lo];
}

/** Whether a path uses Windows syntax (drive letter or UNC). */
export function isWindowsPath(path: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(path) || path.startsWith("\\\\");
}

/** Lower-cased Windows path segments (drive or UNC prefix first); undefined when invalid or not absolute. */
function windowsSegments(path: string): string[] | undefined {
  const normalized = path.replace(/\\/g, "/");
  let prefix: string;
  let rest: string;
  const drive = /^[A-Za-z]:\//.exec(normalized);
  if (drive) {
    prefix = drive[0].toLowerCase();
    rest = normalized.slice(drive[0].length);
  } else if (normalized.startsWith("//")) {
    const [server, share, ...remaining] = normalized.slice(2).split("/");
    if (server === undefined || share === undefined || server === "" || share === "") return undefined;
    prefix = `//${server.toLowerCase()}/${share.toLowerCase()}`;
    rest = remaining.join("/");
  } else return undefined;
  if (rest === "") return [prefix];
  const segments = rest.split("/");
  if (segments.some((s) => s === "" || s === "." || s === "..")) return undefined;
  return [prefix, ...segments.map((s) => s.toLowerCase())];
}

/**
 * Whether `path` is an absolute POSIX path strictly inside one of `roots`, or a Windows absolute path
 * (drive letter or UNC) inside a Windows root; Windows compares case-insensitively and accepts either
 * separator. Paths with `.` or `..` segments, empty segments or NUL are refused outright rather than normalised.
 */
export function pathWithin(path: string, roots: readonly string[]): boolean {
  if (path.includes("\0")) return false;
  if (isWindowsPath(path)) {
    const segments = windowsSegments(path);
    if (segments === undefined) return false;
    return roots.some((root) => {
      if (!isWindowsPath(root)) return false;
      const base = windowsSegments(root);
      return base !== undefined && segments.length > base.length && base.every((segment, i) => segments[i] === segment);
    });
  }
  if (!path.startsWith("/") || /[\\\0]/.test(path)) return false;
  const segments = path.split("/").slice(1);
  if (segments.some((s) => s === "" || s === "." || s === "..")) return false;
  return roots.some((root) => {
    const base = root.endsWith("/") ? root : `${root}/`;
    return root.startsWith("/") && path.startsWith(base) && path.length > base.length;
  });
}

/** The last segment of a path (`/a/b/c` → `c`; a trailing slash is dropped first). */
export function baseName(path: string): string {
  if (isWindowsPath(path)) {
    const trimmed = path.replace(/[\\/]+$/, "");
    return trimmed.slice(Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\")) + 1);
  }
  return path.replace(/\/+$/, "").slice(path.replace(/\/+$/, "").lastIndexOf("/") + 1);
}

/** The directory part of a path (`/a/b/c` → `/a/b`); `""` for a bare name. */
export function dirName(path: string): string {
  if (isWindowsPath(path)) {
    const trimmed = path.replace(/[\\/]+$/, "");
    const at = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
    if (at < 0) return "";
    return at === 2 && /^[A-Za-z]:[\\/]/.test(trimmed) ? trimmed.slice(0, 3) : trimmed.slice(0, at);
  }
  const trimmed = path.replace(/\/+$/, "");
  return trimmed.slice(0, trimmed.lastIndexOf("/"));
}

/** Joins a base path and relative segments in the base path's syntax (Windows bases use `\`, POSIX `/`). */
export function joinPath(base: string, ...parts: readonly string[]): string {
  if (parts.length === 0) return base;
  const windows = isWindowsPath(base);
  const sep = windows ? "\\" : "/";
  const names = parts.map((part) => part.replace(windows ? /^[\\/]+|[\\/]+$/g : /^\/+|\/+$/g, "")).filter((part) => part.length > 0);
  if (names.length === 0) return base;
  if (windows) {
    const trimmed = base.replace(/\//g, "\\").replace(/\\+$/, "");
    const joined = names.map((name) => name.replace(/\//g, "\\")).join(sep);
    return trimmed.length === 0 ? joined : `${trimmed}${sep}${joined}`;
  }
  const trimmed = base.replace(/\/+$/, "");
  const joined = names.join(sep);
  return trimmed.length === 0 ? `/${joined}` : `${trimmed}${sep}${joined}`;
}

/** Joins a home directory and a relative path with the platform's separator (exactly one). */
export function underHome(home: string, relative: string): string {
  const base = home.replace(/[\\/]+$/, "");
  const rel = relative.replace(/^[\\/]+/, "");
  if (isWindowsPath(home) || (base.length === 0 && home.startsWith("\\"))) return `${base}\\${rel.replace(/\//g, "\\")}`;
  return `${home.replace(/\/+$/, "")}/${rel}`;
}

/** The complete JSON objects of a chunk of JSON lines (a line cut by the chunk, or not an object, is skipped). */
export function jsonLines(bytes: Uint8Array): JsonObject[] {
  const out: JsonObject[] = [];
  for (const text of utf8Decode(bytes).split("\n")) {
    if (text.trim() === "") continue;
    try {
      const value = JSON.parse(text) as unknown;
      if (isJsonObject(value)) out.push(value);
    } catch {
      // a line cut by the chunk
    }
  }
  return out;
}

/** Whether a transcript source accepts `path` (its own rule, or within its roots). */
export function transcriptAccepts(source: TranscriptSource, path: string, ctx: PathContext): boolean {
  return source.accepts ? source.accepts(path, ctx) : pathWithin(path, source.roots(ctx));
}
