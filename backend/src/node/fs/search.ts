// M1 `@` file search (`fs/search`): searches tracked & untracked non-ignored files in a session's directory.
import { dirname, join, resolve } from "node:path";
import type { JsonValue } from "@agent-bridge/protocol";

import { OPS } from "../../ops/index.js";
import type { CommandRunner } from "../../platform/process.js";
import { FS_SEARCH_DEFAULT_LIMIT } from "../../shared/constants.js";
import type { OpCallOutcome } from "../hub-link/control.js";

export interface FsSearchOptions {
  readonly runner: CommandRunner;
  readonly resolveSessionCwd: (session: string) => string | undefined;
}

function collectMatches(stdout: string, root: string, needle: string, maxItems: number): { path: string; kind: "file" | "dir" }[] {
  const seenDirs = new Set<string>();
  const items: { path: string; kind: "file" | "dir" }[] = [];
  const matches = (value: string) => needle.length === 0 || value.toLowerCase().includes(needle);

  for (const rawLine of stdout.split("\n")) {
    const rel = rawLine.trim();
    if (rel.length === 0) continue;

    const dir = dirname(rel);
    if (dir !== "." && !seenDirs.has(dir)) {
      seenDirs.add(dir);
      if (matches(dir)) {
        items.push({ path: join(root, dir), kind: "dir" });
        if (items.length >= maxItems) break;
      }
    }

    if (matches(rel)) {
      items.push({ path: join(root, rel), kind: "file" });
      if (items.length >= maxItems) break;
    }
  }
  return items;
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

  const root = resolve(cwd);
  const run = await options.runner.exec("git", ["-C", root, "ls-files", "--cached", "--others", "--exclude-standard"], { timeoutMs: 5000 });
  if (run.exitCode !== 0) {
    return { ok: true, result: { items: [] } };
  }

  const items = collectMatches(run.stdout, root, query.trim().toLowerCase(), limit ?? FS_SEARCH_DEFAULT_LIMIT);
  return { ok: true, result: { items } };
}
