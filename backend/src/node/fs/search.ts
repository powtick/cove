// M1 `@` file search (`fs/search`): walks the session's folder with the file system alone, skipping
// `.git` and files ignored by `.gitignore` files, and ranks matches by name then path.
import type { Dirent } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { JsonValue } from "@agent-bridge/protocol";

import { OPS } from "../../ops/index.js";
import { FS_SEARCH_DEFAULT_LIMIT, FS_SEARCH_MAX_ENTRIES } from "../../shared/constants.js";
import { isWindowsPlatform, joinRelativePathFor } from "../../shared/path-forms.js";
import type { OpCallOutcome } from "../hub-link/control.js";
import { type IgnoreRule, isIgnored, parseIgnoreFile } from "./gitignore.js";

export interface FsSearchOptions {
  readonly resolveSessionCwd: (session: string) => string | undefined;
  readonly isDenied?: (path: string) => Promise<boolean>;
  readonly platform?: NodeJS.Platform;
}

interface Hit {
  readonly path: string;
  readonly kind: "file" | "dir";
  readonly rank: number;
}

interface WalkState {
  readonly root: string;
  readonly platform: NodeJS.Platform;
  readonly needle: string;
  readonly maxEntries: number;
  readonly isDenied: ((path: string) => Promise<boolean>) | undefined;
  entries: number;
  readonly hits: Hit[];
}

function consider(state: WalkState, path: string, relative: string, kind: "file" | "dir"): void {
  const segments = relative.split("/");
  const name = (segments.at(-1) ?? "").toLowerCase();
  const rank = state.needle.length === 0 ? segments.length : name.startsWith(state.needle) ? 0 : name.includes(state.needle) ? 1 : relative.toLowerCase().includes(state.needle) ? 2 : -1;
  if (rank >= 0) state.hits.push({ path, kind, rank });
}

async function rulesFor(directory: string, relativeDir: string, entries: readonly Dirent[], inherited: readonly IgnoreRule[]): Promise<IgnoreRule[]> {
  const rules = [...inherited];
  if (!entries.some((entry) => entry.isFile() && entry.name === ".gitignore")) return rules;
  const text = await readFile(join(directory, ".gitignore"), "utf8").catch(() => undefined);
  if (text !== undefined) rules.push(...parseIgnoreFile(text, relativeDir));
  return rules;
}

async function visitEntry(state: WalkState, dir: string, relativeDir: string, entry: Dirent, rules: readonly IgnoreRule[]): Promise<boolean> {
  const isDirectory = entry.isDirectory();
  const isFile = entry.isFile() || entry.isSymbolicLink();
  if (!isDirectory && !isFile) return false;
  const relative = relativeDir.length === 0 ? entry.name : `${relativeDir}/${entry.name}`;
  if (isIgnored(rules, relative, entry.name, isDirectory)) return false;
  const full = join(dir, entry.name);
  const outPath = joinRelativePathFor(state.platform, state.root, relative);
  if (isDirectory && state.isDenied !== undefined && (await state.isDenied(full))) return false;
  state.entries += 1;
  if (isFile) {
    consider(state, outPath, relative, "file");
    return true;
  }
  if (!(await walkDirectory(state, full, relative, rules))) return false;
  consider(state, outPath, relative, "dir");
  return true;
}

async function walkDirectory(state: WalkState, dir: string, relativeDir: string, inheritedRules: readonly IgnoreRule[]): Promise<boolean> {
  if (state.entries >= state.maxEntries) return false;
  let entries: Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return false;
  }
  const rules = await rulesFor(dir, relativeDir, entries, inheritedRules);
  const visible = entries.filter((entry) => entry.name !== ".git").sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  let hasFile = false;
  for (const entry of visible) {
    if (state.entries >= state.maxEntries) break;
    if (await visitEntry(state, dir, relativeDir, entry, rules)) hasFile = true;
  }
  return hasFile;
}

export async function handleFsSearch(rawParams: JsonValue, options: FsSearchOptions): Promise<OpCallOutcome> {
  const parsed = OPS["fs/search"].params.safeParse(rawParams);
  if (!parsed.success) {
    return { ok: false, error: { name: "invalid_params", retryable: false, message: parsed.error.message } };
  }

  const { session, query, limit } = parsed.data;
  const cwd = options.resolveSessionCwd(session);
  if (cwd === undefined) {
    return { ok: false, error: { name: "not_found", retryable: false, message: `session ${session} cwd is unknown` } };
  }

  const platform = options.platform ?? process.platform;
  const root = resolve(cwd);
  const state: WalkState = {
    root,
    platform,
    // Relative paths are matched with `/`, so a Windows query may use either separator.
    needle: (isWindowsPlatform(platform) ? query.replace(/\\/g, "/") : query).trim().toLowerCase(),
    maxEntries: FS_SEARCH_MAX_ENTRIES,
    isDenied: options.isDenied,
    entries: 0,
    hits: [],
  };
  if (options.isDenied === undefined || !(await options.isDenied(root))) await walkDirectory(state, root, "", []);
  state.hits.sort((a, b) => a.rank - b.rank || a.path.length - b.path.length || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  const maxItems = limit ?? FS_SEARCH_DEFAULT_LIMIT;
  const items: { path: string; kind: "file" | "dir" }[] = [];
  for (const hit of state.hits) {
    if (items.length >= maxItems) break;
    if (options.isDenied !== undefined && (await options.isDenied(hit.path))) continue;
    items.push({ path: hit.path, kind: hit.kind });
  }
  return { ok: true, result: { items } };
}
