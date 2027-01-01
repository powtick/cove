// Node-side repository and worktree operations forwarded by the hub.
import { lstat, mkdir, rmdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { type JsonValue, JsonValueSchema } from "@agent-bridge/protocol";

import { CoveWorkspaceSchema, OPS } from "../../ops/index.js";
import type { CommandRunner } from "../../platform/process.js";
import { errnoCode, isAccessDeniedErrno, sameFileIdentity } from "../../platform/safe-fs.js";
import { GIT_WORKTREE_TIMEOUT_MS } from "../../shared/constants.js";
import { samePathFor } from "../../shared/path-forms.js";
import { projectLocation } from "../../shared/project-path.js";
import { RepoDiscoverParamsSchema } from "../../shared/schemas/node.js";
import type { PathPolicy } from "../fs/policy.js";
import { paginateSortedItems } from "../fs/policy-rules.js";
import type { OpCallOutcome } from "../hub-link/control.js";
import type { RequestLedger } from "../requests/ledger.js";
import { discardWorktree } from "./discard.js";
import { countGitStatusChanges, listBranches, parseGitWorktreePorcelain } from "./git-parse.js";
import { makeWorktree } from "./make.js";
import type { RepoEntry, RepoRegistry } from "./repos.js";
import { restoreCheckout } from "./restore.js";
import { type WorktreeScanner, worktreeIdOf } from "./scanner.js";

export interface WorktreeOpsOptions {
  readonly repos: RepoRegistry;
  readonly scanner: WorktreeScanner;
  readonly runner: CommandRunner;
  /** The request ledger: what a made worktree started from, for `worktree/discard`. */
  readonly ledger: Pick<RequestLedger, "get" | "forget">;
  readonly liveSessionsForPath: (absPath: string, projectIds?: ReadonlySet<string>) => number;
  readonly pathPolicy?: PathPolicy;
}

function fail(name: string, message: string, extra?: Record<string, JsonValue>): OpCallOutcome {
  return { ok: false, error: { name, retryable: false, message, ...(extra ?? {}) } };
}

function creationFailure(error: unknown): OpCallOutcome {
  const code = errnoCode(error);
  if (code === "EEXIST") return fail("file_exists", "file or folder already exists");
  if (code === "ENOENT" || code === "ENOTDIR") return fail("not_found", "parent directory not found");
  if (isAccessDeniedErrno(code) || code === "EROFS") return fail("path_denied", "cannot create a folder here");
  if (code === "EINVAL" || code === "ENAMETOOLONG") return fail("invalid_params", "invalid folder name");
  throw error;
}

export class WorktreeOps {
  readonly #repos: RepoRegistry;
  readonly #scanner: WorktreeScanner;
  readonly #runner: CommandRunner;
  readonly #ledger: Pick<RequestLedger, "get" | "forget">;
  readonly #liveSessionsForPath: WorktreeOpsOptions["liveSessionsForPath"];
  readonly #pathPolicy: PathPolicy | undefined;

  constructor(options: WorktreeOpsOptions) {
    this.#repos = options.repos;
    this.#scanner = options.scanner;
    this.#runner = options.runner;
    this.#ledger = options.ledger;
    this.#liveSessionsForPath = options.liveSessionsForPath;
    this.#pathPolicy = options.pathPolicy;
  }

  /** Resolve a diagnostic path without touching disk or asking Git. */
  pathOf({ workspace, worktree, made_by }: Record<string, JsonValue>): string | undefined {
    if (typeof made_by === "string") {
      const entry = this.#ledger.get(made_by);
      const answer = OPS["worktree/create"].result.safeParse(entry?.state === "done" ? entry.result : undefined);
      return answer.data?.worktree.path;
    }
    if (typeof worktree === "string") return this.#scanner.findWorktree(worktree)?.worktree.path;
    return typeof workspace === "string" ? this.#repos.getById(workspace)?.path : undefined;
  }

  create(rawParams: JsonValue): Promise<OpCallOutcome> {
    return makeWorktree({ repos: this.#repos, scanner: this.#scanner, runner: this.#runner }, rawParams);
  }

  restore(rawParams: JsonValue): Promise<OpCallOutcome> {
    return restoreCheckout({ repos: this.#repos, scanner: this.#scanner, runner: this.#runner }, rawParams, (root, use) =>
      this.#withDirectory(root, (path, verify) => use(path, () => this.#registerVerifiedRepo(path, verify, { source: "discovered" }))),
    );
  }

  discard(rawParams: JsonValue): Promise<OpCallOutcome> {
    return discardWorktree({ repos: this.#repos, scanner: this.#scanner, runner: this.#runner, ledger: this.#ledger }, rawParams);
  }

  async remove(rawParams: JsonValue): Promise<OpCallOutcome> {
    const parsed = OPS["worktree/remove"].params.safeParse(rawParams);
    if (!parsed.success) return fail("invalid_params", parsed.error.message);

    const { worktree: worktreeId, force } = parsed.data;
    await this.#scanner.scanNow();
    const found = this.#scanner.findWorktree(worktreeId);
    if (!found) return fail("not_found", `worktree ${worktreeId} not found`);

    if (found.worktree.main) {
      return fail("is_main_worktree", "cannot remove the main worktree");
    }

    const liveSessions = this.#liveSessionsForPath(found.worktree.path);
    if (liveSessions > 0) {
      return fail("worktree_has_sessions", "worktree still has live sessions", { sessions: liveSessions });
    }

    if (!force) {
      const statusRun = await this.#runner.exec("git", ["-C", found.worktree.path, "status", "--porcelain"], { timeoutMs: 5000 });
      const dirty = statusRun.exitCode === 0 ? countGitStatusChanges(statusRun.stdout) : 0;
      if (dirty > 0) {
        return fail("uncommitted_changes", "worktree has uncommitted changes", { files: dirty });
      }
    }

    const rmArgs = ["-C", found.workspace.path, "worktree", "remove"];
    if (force) rmArgs.push("--force");
    rmArgs.push(found.worktree.path);

    const rmRun = await this.#runner.exec("git", rmArgs, { timeoutMs: GIT_WORKTREE_TIMEOUT_MS });
    if (rmRun.exitCode !== 0) {
      return fail("git_failed", rmRun.stderr.trim() || "git worktree remove failed");
    }

    await this.#scanner.scanNow();
    return { ok: true, result: {} };
  }

  async branches(rawParams: JsonValue): Promise<OpCallOutcome> {
    const parsed = OPS["repo/branches"].params.safeParse(rawParams);
    if (!parsed.success) return fail("invalid_params", parsed.error.message);
    const { workspace, query, after, limit } = parsed.data;
    const repo = this.#repos.getById(workspace);
    if (!repo) return fail("not_found", `workspace ${workspace} is not registered on this node`);
    const git = (...args: string[]) => this.#runner.exec("git", ["-C", repo.path, ...args], { timeoutMs: 5000 });
    const refs = await git("for-each-ref", "--format=%(refname)", "refs/heads", "refs/remotes");
    if (refs.exitCode !== 0) return fail("not_a_repo", `${repo.path} is not a git repository`);
    const remotes = (await git("remote")).stdout.split("\n").filter((line) => line.trim().length > 0);
    const trees = parseGitWorktreePorcelain((await git("worktree", "list", "--porcelain")).stdout);
    const checkedOut = new Map(trees.flatMap((tree) => (tree.branch === undefined || tree.bare ? [] : [[tree.branch, worktreeIdOf(workspace, tree.path)] as const])));
    const needle = query?.toLowerCase();
    const listed = listBranches(refs.stdout, remotes, checkedOut).filter((branch) => needle === undefined || branch.name.toLowerCase().includes(needle));
    const page = paginateSortedItems(listed, (branch) => branch.key, { ...(after === undefined ? {} : { after }), ...(limit === undefined ? {} : { limit }) });
    const items = page.items.map(({ key: _key, ...branch }) => branch);
    return { ok: true, result: JsonValueSchema.parse({ items, ...(page.next === undefined ? {} : { next: page.next }) }) };
  }

  async moveRepo(rawParams: JsonValue): Promise<OpCallOutcome> {
    const parsed = OPS["repo/move"].params.safeParse(rawParams);
    if (!parsed.success) return fail("invalid_params", parsed.error.message);
    if (!(await this.#repos.move(parsed.data.workspace, parsed.data.before))) return fail("not_found", "workspace or anchor is not registered on this node");
    await this.#scanner.scanNow();
    return { ok: true, result: {} };
  }

  async removeRepo(rawParams: JsonValue): Promise<OpCallOutcome> {
    const parsed = OPS["repo/remove"].params.safeParse(rawParams);
    if (!parsed.success) return fail("invalid_params", parsed.error.message);
    const { workspace } = parsed.data;
    const repo = this.#repos.getById(workspace);
    if (!repo) return fail("not_found", "workspace is not registered on this node");

    // Also catch terminals started locally before their sessions reach the hub.
    const project = this.#scanner.latest.find((ws) => ws.id === workspace) ?? (await this.#scanner.scanOne(repo));
    const roots = new Set([repo.path, ...project.worktrees.map((tree) => tree.path)]);
    const ids = new Set([workspace, ...project.worktrees.map((tree) => tree.id)]);
    let sessions = 0;
    for (const path of roots) sessions += this.#liveSessionsForPath(path, ids);
    if (sessions > 0) return fail("repo_has_sessions", "project still has open sessions", { sessions });
    if (!(await this.#repos.remove(workspace))) return fail("not_found", "workspace is not registered on this node");
    await this.#scanner.scanNow();
    return { ok: true, result: {} };
  }

  async addRepo(rawParams: JsonValue): Promise<OpCallOutcome> {
    const parsed = OPS["repo/add"].params.safeParse(rawParams);
    if (!parsed.success) return fail("invalid_params", parsed.error.message);
    const { path, create } = parsed.data;
    const expanded = this.#pathPolicy?.projectPath(path) ?? path;
    if (!create) return this.registerDirectory(expanded);
    const target = projectLocation(this.#scanner.platform, expanded);
    if (!target || path === "~") return fail("invalid_params", "expected a parent directory and a single folder name");
    return this.#withDirectory(target.parent, (parent, verify) => this.#createProject(join(parent, target.name), verify));
  }

  /** Reserve only the final name. Keep the same access policy and registration as an existing import. */
  async #createProject(path: string, verifyParent: () => Promise<boolean>): Promise<OpCallOutcome> {
    const allowed = await this.#pathPolicy?.resolveForRead(path);
    if (allowed && !allowed.ok) return fail(allowed.error, allowed.message);
    if (!(await verifyParent())) return fail("path_denied", "parent directory changed before creation");
    try {
      await mkdir(path);
    } catch (error) {
      return creationFailure(error);
    }

    const created = await lstat(path);
    const stillOurs = async () => {
      const now = await lstat(path).catch(() => undefined);
      return now?.isDirectory() === true && sameFileIdentity(now, created) && (await verifyParent());
    };
    const known = this.#repos.getByPath(path);
    let registered = false;
    try {
      const result = await this.#withDirectory(path, async (resolved, verify) => {
        if (!samePathFor(this.#scanner.platform, path, resolved)) return fail("path_denied", "new directory changed");
        return this.#registerVerifiedRepo(resolved, async () => (await verify()) && (await stillOurs()), { source: "added" });
      });
      registered = result.ok;
      return result;
    } finally {
      if (!registered && (await stillOurs())) {
        const entry = this.#repos.getByPath(path);
        if (!known && entry) await this.#repos.remove(entry.id);
        // A concurrent writer can make this fail. Never remove its files.
        if (await stillOurs()) await rmdir(path).catch(() => undefined);
      }
    }
  }

  /** Local paths have already been routed to this device. Validate their identity just as for repo/add. */
  registerDirectory(directory: string): Promise<OpCallOutcome> {
    return this.#withDirectory(directory, (path, verify) => this.#registerVerifiedRepo(path, verify, { source: "added" }));
  }

  async discoverRepo(rawParams: JsonValue): Promise<OpCallOutcome> {
    const parsed = RepoDiscoverParamsSchema.safeParse(rawParams);
    if (!parsed.success) return fail("invalid_params", parsed.error.message);
    return this.#withDirectory(parsed.data.cwd, async (cwd, verifyCwd) => {
      const root = await this.#scanner.projectRoot(cwd);
      const registration = { source: "discovered", reportCwd: cwd } as const;
      if (samePathFor(this.#scanner.platform, root, cwd)) return this.#registerVerifiedRepo(cwd, verifyCwd, registration);
      return this.#withDirectory(root, (path, verifyRoot) => this.#registerVerifiedRepo(path, async () => (await verifyCwd()) && (await verifyRoot()), registration));
    });
  }

  async #withDirectory(rawPath: string, use: (realPath: string, verify: () => Promise<boolean>) => Promise<OpCallOutcome>): Promise<OpCallOutcome> {
    if (this.#pathPolicy !== undefined) {
      const policy = this.#pathPolicy;
      const opened = await policy.openVerifiedDir(rawPath);
      if (!opened.ok) return fail(opened.error, opened.message);
      try {
        return await use(opened.realPath, () => policy.verifyPathIdentity(opened.realPath, opened.stat));
      } finally {
        await opened.handle.close().catch(() => undefined);
      }
    }

    const targetPath = await this.#scanner.physicalPath(rawPath);
    let info: Awaited<ReturnType<typeof stat>>;
    try {
      info = await stat(targetPath);
    } catch (err) {
      const code = typeof err === "object" && err !== null ? Object.getOwnPropertyDescriptor(err, "code")?.value : undefined;
      if (code === "EACCES" || code === "EPERM") return fail("path_denied", "directory is not accessible");
      return fail("not_found", "directory not found");
    }
    if (!info.isDirectory()) return fail("not_found", "path is not a directory");

    return use(targetPath, async () => true);
  }

  async #registerVerifiedRepo(targetPath: string, verifyStillValid: () => Promise<boolean>, { source, reportCwd }: { source: RepoEntry["source"]; reportCwd?: string }): Promise<OpCallOutcome> {
    if (!(await verifyStillValid())) return fail("path_denied", "directory identity changed before registration");
    const entry = await this.#repos.register(targetPath, source);
    const workspaces = await this.#scanner.scanNow();
    if (!(await verifyStillValid())) {
      await this.#repos.remove(entry.id);
      await this.#scanner.scanNow();
      return fail("path_denied", "directory identity changed during registration");
    }
    const position = workspaces.findIndex((ws) => ws.id === entry.id);
    const workspace = workspaces[position];
    if (!workspace) return fail("internal", "registered workspace missing from scan");
    return {
      ok: true,
      result: JsonValueSchema.parse({ workspace: CoveWorkspaceSchema.parse(workspace.home_topic ? workspace : { ...workspace, position }), ...(reportCwd === undefined ? {} : { cwd: reportCwd }) }),
    };
  }
}
