// Scans registered local workspaces and git worktrees, reporting `ReportedWorkspace[]` only when changed.
import { basename, dirname, join, resolve } from "node:path";
import { type ReportedWorkspace, ReportedWorkspaceSchema } from "../../ops/types/checkout.js";
import { sha256Hex } from "../../platform/crypto.js";
import type { CommandRunner } from "../../platform/process.js";
import { GIT_INSPECT_TIMEOUT_MS } from "../../shared/constants.js";
import { samePathFor } from "../../shared/path-forms.js";
import type { Worktree } from "../../shared/schemas/workspace.js";
import { resolveCanonicalPath } from "../fs/policy.js";
import { countGitStatusChanges, parseGitRemote, parseGitWorktreePorcelain } from "./git-parse.js";
import type { RepoEntry, RepoRegistry } from "./repos.js";

export interface WorktreeScannerOptions {
  readonly deviceId: string;
  readonly repos: RepoRegistry;
  readonly runner: CommandRunner;
  /** The device's worktree root: new worktrees go in `<root>/<the repository's directory>/<name>`. */
  readonly worktreesDir: string;
  readonly topicsDir?: string;
  readonly physicalPath?: (path: string) => Promise<string>;
  readonly liveSessionsForPath: (absPath: string) => number;
  readonly platform?: NodeJS.Platform;
  readonly onChanged?: (workspaces: ReportedWorkspace[]) => void;
}

/** Deterministic worktree id derived from workspace id and normalized checkout path. */
export function worktreeIdOf(workspaceId: string, absPath: string): string {
  return `wt_${sha256Hex(`${workspaceId}:${resolve(absPath)}`).slice(0, 16)}`;
}

export class WorktreeScanner {
  /** Bring paths supplied by the node or terminal into the same form as Git's checkout paths. */
  readonly physicalPath: (path: string) => Promise<string>;
  readonly platform: NodeJS.Platform;
  readonly #deviceId: string;
  readonly #topicsDir: string | undefined;
  readonly #repos: RepoRegistry;
  readonly #runner: CommandRunner;
  readonly #worktreesDir: string;
  readonly #liveSessionsForPath: (absPath: string) => number;
  readonly #onChanged: ((workspaces: ReportedWorkspace[]) => void) | undefined;

  #lastWorkspaces: ReportedWorkspace[] = [];
  #lastSnapshotJson: string | undefined;
  /** The scan running or last run: the next one starts after it. */
  #scanning: Promise<unknown> = Promise.resolve();

  constructor(options: WorktreeScannerOptions) {
    this.#deviceId = options.deviceId;
    this.#topicsDir = options.topicsDir;
    this.#repos = options.repos;
    this.#runner = options.runner;
    this.#worktreesDir = resolve(options.worktreesDir);
    this.physicalPath = options.physicalPath ?? resolveCanonicalPath;
    this.platform = options.platform ?? process.platform;
    this.#liveSessionsForPath = options.liveSessionsForPath;
    this.#onChanged = options.onChanged;
  }

  /** Git lists physical paths. Resolve the parent even before the first checkout creates it. */
  worktreesDirOf(repoPath: string): Promise<string> {
    return this.physicalPath(join(this.#worktreesDir, basename(repoPath)));
  }

  /** Main checkout for an unregistered cwd, including a subdirectory of a linked worktree. */
  async projectRoot(cwd: string): Promise<string> {
    const git = await this.#runner.exec("git", ["-C", cwd, "worktree", "list", "--porcelain"], { timeoutMs: GIT_INSPECT_TIMEOUT_MS });
    if (git.exitCode !== 0) return cwd;
    const main = parseGitWorktreePorcelain(git.stdout).find((tree) => !tree.bare);
    return main === undefined ? cwd : resolve(main.path);
  }

  get latest(): readonly ReportedWorkspace[] {
    return this.#lastWorkspaces;
  }

  /** Finds a worktree and its owning workspace by worktree id in the latest scan. */
  findWorktree(worktreeId: string): { readonly workspace: ReportedWorkspace; readonly worktree: Worktree } | undefined {
    for (const workspace of this.#lastWorkspaces) {
      for (const worktree of workspace.worktrees) {
        if (worktree.id === worktreeId) return { workspace, worktree };
      }
    }
    return undefined;
  }

  /**
   * Scans all registered workspaces, updating cache and emitting `onChanged` only on change. Scans run one at a time,
   * in the order asked: one asked for after a change (a worktree made) reports after every scan that started before
   * it, so an older list never lands last.
   */
  scanNow(): Promise<ReportedWorkspace[]> {
    const scan = this.#scanning.then(() => this.#scanAll());
    this.#scanning = scan.catch(() => undefined);
    return scan;
  }

  async #scanAll(): Promise<ReportedWorkspace[]> {
    const workspaces: ReportedWorkspace[] = [];
    for (const entry of this.#repos.list()) {
      workspaces.push(await this.scanOne(entry));
    }
    this.refreshCounts(workspaces);
    return this.#lastWorkspaces;
  }

  /** Publish session changes immediately, also picking up launches/exits that happened during a Git scan. */
  refreshCounts(snapshot = this.#lastWorkspaces): void {
    const workspaces = snapshot.map((ws) => ({
      ...ws,
      worktrees: ws.worktrees.map((tree) => ({ ...tree, live_sessions: this.#liveSessionsForPath(tree.path) })),
    }));
    const json = JSON.stringify(workspaces);
    this.#lastWorkspaces = workspaces;
    if (json !== this.#lastSnapshotJson) {
      this.#lastSnapshotJson = json;
      this.#onChanged?.(workspaces);
    }
  }

  async #topic(root: string) {
    return this.#topicsDir && samePathFor(this.platform, dirname(root), await this.physicalPath(this.#topicsDir)) ? { home_topic: basename(root) } : {};
  }

  async scanOne(entry: Pick<RepoEntry, "id" | "path">): Promise<ReportedWorkspace> {
    const rootPath = resolve(entry.path);
    const home = await this.#topic(rootPath);
    const listRun = await this.#runner.exec("git", ["-C", rootPath, "worktree", "list", "--porcelain"], { timeoutMs: GIT_INSPECT_TIMEOUT_MS });
    if (listRun.exitCode !== 0) {
      return ReportedWorkspaceSchema.parse({
        ...home,
        id: entry.id,
        device: this.#deviceId,
        kind: "dir",
        name: basename(rootPath) || rootPath,
        path: rootPath,
        worktrees: [],
      });
    }

    const parsed = parseGitWorktreePorcelain(listRun.stdout).filter((wt) => !wt.bare);
    const remoteRun = await this.#runner.exec("git", ["-C", rootPath, "remote", "get-url", "origin"], { timeoutMs: GIT_INSPECT_TIMEOUT_MS });
    const repoMeta = remoteRun.exitCode === 0 ? parseGitRemote(remoteRun.stdout) : {};
    const repoField = repoMeta.name !== undefined || repoMeta.identity !== undefined ? repoMeta : undefined;

    const refs = await this.#runner.exec("git", ["-C", rootPath, "for-each-ref", "--format=%(refname:lstrip=2)", "refs/heads"], { timeoutMs: GIT_INSPECT_TIMEOUT_MS });
    const worktrees: Worktree[] = [];
    for (let i = 0; i < parsed.length; i++) {
      const wt = parsed[i];
      if (!wt) continue;
      const absWt = resolve(wt.path);
      const statusRun = await this.#runner.exec("git", ["-C", absWt, "status", "--porcelain"], { timeoutMs: GIT_INSPECT_TIMEOUT_MS });
      const uncommitted = statusRun.exitCode === 0 ? countGitStatusChanges(statusRun.stdout) : undefined;
      worktrees.push({
        id: worktreeIdOf(entry.id, absWt),
        name: basename(absWt),
        path: absWt,
        ...(wt.branch === undefined ? {} : { branch: wt.branch }),
        ...(wt.detached ? { detached: true } : {}),
        main: i === 0,
        ...(uncommitted === undefined ? {} : { uncommitted }),
        live_sessions: this.#liveSessionsForPath(absWt),
      });
    }

    return ReportedWorkspaceSchema.parse({
      ...home,
      id: entry.id,
      device: this.#deviceId,
      kind: "git",
      name: repoMeta.name ?? (basename(rootPath) || rootPath),
      path: rootPath,
      ...(repoField === undefined ? {} : { repo: repoField }),
      worktrees_dir: await this.worktreesDirOf(rootPath),
      ...(refs.exitCode === 0 ? { local_branches: refs.stdout.split("\n").filter(Boolean) } : {}),
      worktrees,
    });
  }
}
