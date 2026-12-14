// `worktree/discard` on the node: a session failed to start in a worktree just made for it (api.md §3.2). If nothing
// has touched the worktree since (no changes, no untracked files, still on its branch at the commit it started at),
// it goes again, with the branch that request made; a local branch it checked out stays. The ledger forgets the
// request, so the same request makes it anew. Anything else, or a worktree the ledger no longer knows, stays.
import type { JsonValue } from "@agent-bridge/protocol";

import { OPS } from "../../ops/index.js";
import type { CommandRunner } from "../../platform/process.js";
import { WorktreeDiscardParamsSchema } from "../../shared/schemas/node.js";
import type { OpCallOutcome } from "../hub-link/control.js";
import type { RequestLedger } from "../requests/ledger.js";
import { MadeWorktreeSchema } from "./make.js";
import type { RepoRegistry } from "./repos.js";
import type { WorktreeScanner } from "./scanner.js";

export interface DiscardDeps {
  readonly repos: RepoRegistry;
  readonly scanner: WorktreeScanner;
  readonly runner: CommandRunner;
  readonly ledger: Pick<RequestLedger, "get" | "forget">;
}

const kept: OpCallOutcome = { ok: true, result: { discarded: false } };

export async function discardWorktree(deps: DiscardDeps, rawParams: JsonValue): Promise<OpCallOutcome> {
  const parsed = WorktreeDiscardParamsSchema.safeParse(rawParams);
  if (!parsed.success) return { ok: false, error: { name: "invalid_params", retryable: false, message: parsed.error.message } };
  const step = parsed.data.made_by;
  const entry = deps.ledger.get(step);
  const answer = OPS["worktree/create"].result.safeParse(entry?.state === "done" ? entry.result : undefined);
  const made = MadeWorktreeSchema.safeParse(entry?.memo);
  const repo = made.success ? deps.repos.getById(made.data.workspace) : undefined;
  if (!answer.success || !made.success || repo === undefined) return kept;
  const { path, branch } = answer.data.worktree;
  const { start, branch: madeBranch } = made.data;
  const git = (cwd: string, ...args: string[]) => deps.runner.exec("git", ["-C", cwd, ...args], { timeoutMs: 5000 });
  const status = await git(path, "status", "--porcelain", "--untracked-files=all");
  if (status.exitCode !== 0 || status.stdout.trim() !== "") return kept;
  const head = await git(path, "rev-parse", "HEAD");
  const on = await git(path, "symbolic-ref", "-q", "HEAD");
  if (branch === undefined || head.stdout.trim() !== start || on.stdout.trim() !== `refs/heads/${branch}`) return kept;
  const removed = await deps.runner.exec("git", ["-C", repo.path, "worktree", "remove", path], { timeoutMs: 15_000 });
  if (removed.exitCode !== 0) return kept;
  // Deleted only while it still points where this request made it.
  if (madeBranch !== undefined) await git(repo.path, "update-ref", "-d", `refs/heads/${madeBranch}`, start);
  await deps.ledger.forget(step);
  await deps.scanner.scanNow();
  return { ok: true, result: { discarded: true } };
}
