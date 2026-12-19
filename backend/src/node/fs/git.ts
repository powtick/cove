// Node-side git helpers for B7 file panel: `fs/git_status`, `fs/git_diff`, and git-mark lookup for `fs/list`.
import { stat } from "node:fs/promises";
import { dirname } from "node:path";
import type { JsonValue } from "@agent-bridge/protocol";

import { OPS } from "../../ops/index.js";
import type { CommandRunner } from "../../platform/process.js";
import { hashFileHandle, readSliceFromHandle } from "../../platform/safe-fs.js";
import { FS_BINARY_SNIFF_BYTES, FS_CHUNK_BYTES, FS_DIFF_MAX_BYTES, FS_EDIT_MAX_BYTES } from "../../shared/constants.js";
import { pathComparisonKey, relativePathFor } from "../../shared/path-forms.js";
import type { OpCallOutcome } from "../hub-link/control.js";
import { buildUntrackedFileHunks, type GitMark, isBinaryContent, type ParsedGitStatusItem, parseGitStatusPorcelainZ, parseUnifiedDiffHunks } from "./git-diff-parse.js";
import { type PathPolicy, resolveCanonicalPath } from "./policy.js";
import { paginateSortedItems } from "./policy-rules.js";

const EMPTY_GIT_TREE_SHA = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

export interface FsGitDeps {
  readonly runner: CommandRunner;
  readonly policy: PathPolicy;
  readonly resolveSessionCwd: (session: string) => string | undefined;
  readonly platform?: NodeJS.Platform;
}

export interface RepoGitStatusSnapshot {
  readonly repoRoot: string;
  readonly branch?: string;
  readonly items: readonly ParsedGitStatusItem[];
  readonly byPath: ReadonlyMap<string, GitMark>;
}

/** Resolves the canonical git repository root enclosing `dir`, or `undefined` if not in a git repo. */
export async function findGitRepoRoot(dir: string, runner: CommandRunner): Promise<string | undefined> {
  const res = await runner.exec("git", ["-C", dir, "rev-parse", "--show-toplevel"], { timeoutMs: 5000 });
  if (res.exitCode !== 0) return undefined;
  const raw = res.stdout.trim();
  if (raw.length === 0) return undefined;
  return resolveCanonicalPath(raw);
}

/** Runs `git status --porcelain=v1 -b -uall -z` for the repo containing `dir`, filtering denied paths. */
export async function readRepoGitStatus(dir: string, runner: CommandRunner, policy: PathPolicy, platform: NodeJS.Platform = process.platform): Promise<RepoGitStatusSnapshot | undefined> {
  const repoRoot = await findGitRepoRoot(dir, runner);
  if (repoRoot === undefined) return undefined;
  const run = await runner.exec("git", ["-C", repoRoot, "status", "--porcelain=v1", "-b", "-uall", "-z"], { timeoutMs: 5000 });
  if (run.exitCode !== 0) return undefined;
  const parsed = parseGitStatusPorcelainZ(run.stdout, repoRoot, platform);

  const visibleItems: ParsedGitStatusItem[] = [];
  const byPath = new Map<string, GitMark>();
  for (const item of parsed.items) {
    if (await policy.isDenied(item.path)) continue;
    visibleItems.push(item);
    byPath.set(pathComparisonKey(platform, item.path), item.status);
  }
  return {
    repoRoot,
    ...(parsed.branch === undefined ? {} : { branch: parsed.branch }),
    items: visibleItems,
    byPath,
  };
}

export async function handleFsGitStatus(rawParams: JsonValue, deps: FsGitDeps): Promise<OpCallOutcome> {
  const parsed = OPS["fs/git_status"].params.safeParse(rawParams);
  if (!parsed.success) {
    return { ok: false, error: { name: "invalid_params", retryable: false, message: parsed.error.message } };
  }

  const cwd = deps.resolveSessionCwd(parsed.data.session);
  if (cwd === undefined) {
    return { ok: false, error: { name: "not_found", retryable: false, message: `session ${parsed.data.session} cwd is unknown` } };
  }

  const status = await readRepoGitStatus(cwd, deps.runner, deps.policy, deps.platform ?? process.platform);
  if (status === undefined) {
    return { ok: false, error: { name: "not_a_repo", retryable: false, message: "session directory is not a git repository" } };
  }

  const page = paginateSortedItems(status.items, (item) => item.path, {
    ...(parsed.data.after === undefined ? {} : { after: parsed.data.after }),
    ...(parsed.data.limit === undefined ? {} : { limit: parsed.data.limit }),
  });

  return {
    ok: true,
    result: {
      ...(status.branch === undefined ? {} : { branch: status.branch }),
      items: page.items.map((item) => ({ path: item.path, status: item.status })),
      ...(page.next === undefined ? {} : { next: page.next }),
    },
  };
}

async function resolveDiffTargetDir(realPath: string): Promise<string> {
  const info = await stat(realPath).catch(() => undefined);
  return info?.isDirectory() ? realPath : dirname(realPath);
}

async function diffUntrackedFile(rawPath: string, policy: PathPolicy) {
  const opened = await policy.openVerifiedFile(rawPath);
  if (!opened.ok) return [];
  try {
    if (opened.stat.size > FS_EDIT_MAX_BYTES) return [];
    const head = await readSliceFromHandle(opened.handle, 0, Math.min(opened.stat.size, FS_BINARY_SNIFF_BYTES));
    if (isBinaryContent(head)) return [];
    // An untracked file is entirely new. Its reader already has all these lines.
    if (opened.stat.size > FS_CHUNK_BYTES) return await hashFileHandle(opened.handle);
    const raw = opened.stat.size <= head.length ? head : await readSliceFromHandle(opened.handle, 0, opened.stat.size);
    return buildUntrackedFileHunks(Buffer.from(raw).toString("utf8"));
  } finally {
    await opened.handle.close().catch(() => undefined);
  }
}

export async function handleFsGitDiff(rawParams: JsonValue, deps: FsGitDeps): Promise<OpCallOutcome> {
  const parsed = OPS["fs/git_diff"].params.safeParse(rawParams);
  if (!parsed.success) {
    return { ok: false, error: { name: "invalid_params", retryable: false, message: parsed.error.message } };
  }

  const checked = await deps.policy.resolveForRead(parsed.data.path);
  if (!checked.ok) {
    return { ok: false, error: { name: checked.error, retryable: false, message: checked.message } };
  }

  const probeDir = await resolveDiffTargetDir(checked.realPath);
  const repoRoot = await findGitRepoRoot(probeDir, deps.runner);
  if (repoRoot === undefined) {
    return { ok: false, error: { name: "not_a_repo", retryable: false, message: "path is not inside a git repository" } };
  }

  const platform = deps.platform ?? process.platform;
  const relPath = relativePathFor(platform, repoRoot, checked.realPath);
  if (relPath === undefined || relPath.length === 0) {
    return { ok: false, error: { name: "not_a_repo", retryable: false, message: "path is outside git repository" } };
  }

  const headCheck = await deps.runner.exec("git", ["-C", repoRoot, "rev-parse", "--verify", "HEAD"], { timeoutMs: 5000 });
  const baseRef = headCheck.exitCode === 0 ? "HEAD" : EMPTY_GIT_TREE_SHA;
  const diffRun = await deps.runner.exec("git", ["-C", repoRoot, "diff", baseRef, "--unified=3", "--no-color", "--", relPath], { timeoutMs: 10_000, maxOutputBytes: FS_DIFF_MAX_BYTES });
  if (diffRun.outputExceeded) return { ok: true, result: { hunks: [] } };
  if (diffRun.exitCode !== 0) {
    return { ok: false, error: { name: "not_a_repo", retryable: false, message: diffRun.stderr.trim() || "git diff failed" } };
  }

  // Never send a comparison that would disconnect the file page. Check the raw size before
  // splitting a large diff and the JSON size after escaping, including added line prefixes.
  if (Buffer.byteLength(diffRun.stdout) > FS_DIFF_MAX_BYTES) return { ok: true, result: { hunks: [] } };
  let hunks = parseUnifiedDiffHunks(diffRun.stdout);
  if (hunks.length === 0) {
    const statusRun = await deps.runner.exec("git", ["-C", repoRoot, "status", "--porcelain=v1", "-z", "--", relPath], { timeoutMs: 5000 });
    if (statusRun.exitCode === 0 && statusRun.stdout.startsWith("?? ")) {
      const untracked = await diffUntrackedFile(checked.realPath, deps.policy);
      if (typeof untracked === "string") return { ok: true, result: { hunks: [], untracked_version: untracked } };
      hunks = untracked;
    }
  }

  if (Buffer.byteLength(JSON.stringify(hunks)) > FS_DIFF_MAX_BYTES) return { ok: true, result: { hunks: [] } };
  return {
    ok: true,
    result: {
      hunks: hunks.map((h) => ({
        old_start: h.old_start,
        old_lines: h.old_lines,
        new_start: h.new_start,
        new_lines: h.new_lines,
        lines: [...h.lines],
      })),
    },
  };
}
