// `worktree/create` on the node: `<the repository's worktrees_dir>/<name>`, on a new branch or on an existing local or
// remote one (api.md §3.3). Every refusal is checked before git makes anything. The request ledger keeps, beside the
// answer, the commit it started at and the branch it made, for `worktree/discard`.
import { lstat } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { type JsonValue, JsonValueSchema } from "@agent-bridge/protocol";
import * as z from "zod";

import { OPS } from "../../ops/index.js";
import type { CommandResult, CommandRunner } from "../../platform/process.js";
import type { OpCallOutcome } from "../hub-link/control.js";
import { parseGitWorktreePorcelain, remoteOf } from "./git-parse.js";
import type { RepoRegistry } from "./repos.js";
import type { WorktreeScanner } from "./scanner.js";

export interface MakeDeps {
  readonly repos: RepoRegistry;
  readonly scanner: WorktreeScanner;
  readonly runner: CommandRunner;
}

type Git = (...args: string[]) => Promise<CommandResult>;

/** What the ledger keeps beside a made worktree: its repository, the commit it started at, and the branch it made. */
export const MadeWorktreeSchema = z.object({ workspace: z.string(), start: z.string(), branch: z.string().optional() });

/** The arguments `git worktree add` gets and the branch it makes, or the refusal. */
type Plan = { readonly ok: true; readonly args: string[]; readonly branch?: string } | { readonly ok: false; readonly refusal: OpCallOutcome };

function fail(name: string, message: string, extra?: Record<string, JsonValue>): OpCallOutcome {
  return { ok: false, error: { name, retryable: false, message, ...extra } };
}

function refuse(name: string, message: string, extra?: Record<string, JsonValue>): Plan {
  return { ok: false, refusal: fail(name, message, extra) };
}

async function exists(path: string): Promise<boolean> {
  return lstat(path).then(
    () => true,
    () => false,
  );
}

export async function makeWorktree(deps: MakeDeps, rawParams: JsonValue): Promise<OpCallOutcome> {
  const parsed = OPS["worktree/create"].params.safeParse(rawParams);
  if (!parsed.success) return fail("invalid_params", parsed.error.message);
  const { workspace, name, branch = {} } = parsed.data;
  // The hub always names it: the caller's name, or two words picked by the request id.
  if (name === undefined) return fail("invalid_params", "the worktree has no name");
  // A ref that starts with `-` would reach git as an option.
  if (Object.values(branch).some((ref) => ref?.startsWith("-"))) return fail("invalid_params", "a branch cannot start with -");
  const repo = deps.repos.getById(workspace);
  if (!repo) return fail("not_found", `workspace ${workspace} is not registered on this node`);
  const git: Git = (...args) => deps.runner.exec("git", ["-C", repo.path, ...args], { timeoutMs: 5000 });
  if ((await git("rev-parse", "--git-dir")).exitCode !== 0) return fail("not_a_repo", `${repo.path} is not a git repository`);
  const target = join(deps.scanner.worktreesDirOf(repo.path), name);
  if (await exists(target)) return fail("file_exists", `${target} already exists`);
  const entries = parseGitWorktreePorcelain((await git("worktree", "list", "--porcelain")).stdout);
  if (entries.some((tree) => basename(tree.path) === name)) return fail("file_exists", `a worktree named ${name} already exists`);
  const plan = "existing" in branch ? await checkOut(deps, git, workspace, branch.existing, target) : await newBranch(git, target, branch.new ?? name, branch.base);
  if (!plan.ok) return plan.refusal;
  const added = await deps.runner.exec("git", ["-C", repo.path, "worktree", "add", ...plan.args], { timeoutMs: 15_000 });
  if (added.exitCode !== 0) return fail("git_failed", added.stderr.trim() || "git worktree add failed");
  const start = await deps.runner.exec("git", ["-C", target, "rev-parse", "HEAD"], { timeoutMs: 5000 });
  const scanned = (await deps.scanner.scanNow()).find((ws) => ws.id === workspace);
  const created = scanned?.worktrees.find((wt) => wt.path === resolve(target));
  if (created === undefined) return fail("git_failed", "the new worktree is not in git worktree list");
  const made = { workspace, start: start.stdout.trim(), ...(plan.branch === undefined ? {} : { branch: plan.branch }) };
  return { ok: true, result: JsonValueSchema.parse({ worktree: created }), ...(start.exitCode === 0 ? { memo: JsonValueSchema.parse(made) } : {}) };
}

const has = async (git: Git, ref: string) => (await git("show-ref", "--verify", "--quiet", ref)).exitCode === 0;

/** An existing branch: a local one not checked out elsewhere, or a remote one that gets a local branch tracking it. */
async function checkOut(deps: MakeDeps, git: Git, workspace: string, existing: string, target: string): Promise<Plan> {
  if (await has(git, `refs/heads/${existing}`)) {
    const scanned = (await deps.scanner.scanNow()).find((ws) => ws.id === workspace);
    const holder = scanned?.worktrees.find((wt) => wt.branch === existing);
    if (holder !== undefined) return refuse("branch_checked_out", `${existing} is checked out in ${holder.path}`, { worktree: JsonValueSchema.parse(holder) });
    return { ok: true, args: [target, existing] };
  }
  if (!(await has(git, `refs/remotes/${existing}`))) return refuse("not_found", `no branch ${existing}`);
  const remotes = (await git("remote")).stdout.split("\n").filter((line) => line.length > 0);
  const found = remoteOf(existing, remotes);
  if (found === undefined) return refuse("not_found", `no remote for ${existing}`);
  const local = found.branch;
  if (await has(git, `refs/heads/${local}`)) return refuse("branch_exists", `branch ${local} already exists`, { branch: local });
  return { ok: true, args: ["--track", "-b", local, target, existing], branch: local };
}

/** A new branch from `base`, or from the repository's current branch. */
async function newBranch(git: Git, target: string, name: string, base: string | undefined): Promise<Plan> {
  if ((await git("check-ref-format", "--branch", name)).exitCode !== 0) return refuse("invalid_params", `${name} is not a valid branch name`);
  if (await has(git, `refs/heads/${name}`)) return refuse("branch_exists", `branch ${name} already exists`, { branch: name });
  if (base !== undefined && (await git("rev-parse", "--verify", "--quiet", `${base}^{commit}`)).exitCode !== 0) return refuse("not_found", `no branch or commit ${base}`);
  return { ok: true, args: ["-b", name, target, ...(base === undefined ? [] : [base])], branch: name };
}
