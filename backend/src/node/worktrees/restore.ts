// Inspect or restore an archive's original checkout. Never claim a directory that now belongs to something else.
import { lstat } from "node:fs/promises";
import { type JsonValue, JsonValueSchema } from "@agent-bridge/protocol";
import type * as z from "zod";
import { checkoutOf, type ReportedWorkspace, RestoreCheckoutParams } from "../../ops/types/checkout.js";
import { GIT_WORKTREE_TIMEOUT_MS } from "../../shared/constants.js";
import { isAbsolutePathFor, samePathFor } from "../../shared/path-forms.js";
import type { OpCallOutcome } from "../hub-link/control.js";
import type { MakeDeps } from "./make.js";
import { worktreeIdOf } from "./scanner.js";

function fail(name: string, message: string): OpCallOutcome {
  return { ok: false, error: { name, message, retryable: false } };
}

function pathAvailable(path: string): Promise<boolean> {
  return lstat(path).then(
    () => false,
    (err: NodeJS.ErrnoException) => err.code === "ENOENT",
  );
}

type Register = () => Promise<OpCallOutcome>;
type WithDirectory = (path: string, use: (path: string, register: Register) => Promise<OpCallOutcome>) => Promise<OpCallOutcome>;
type Restore = z.infer<typeof RestoreCheckoutParams>;

export async function restoreCheckout(deps: MakeDeps, raw: JsonValue, withDirectory: WithDirectory): Promise<OpCallOutcome> {
  const parsed = RestoreCheckoutParams.safeParse(raw);
  if (!parsed.success) return fail("invalid_params", "invalid checkout");
  const { checkout, worktree } = parsed.data;
  const platform = deps.scanner.platform;
  if (!isAbsolutePathFor(platform, checkout.path) || (worktree && worktreeIdOf(checkout.workspace, checkout.path) !== worktree)) return fail("not_resumable", "unknown checkout");
  const registered = deps.repos.getById(checkout.workspace);
  const fromRoot = async (root: string): Promise<OpCallOutcome> => {
    const repo = registered ?? deps.repos.getByPath(root);
    if (repo) {
      const ws = (await deps.scanner.scanNow()).find((item) => item.id === repo.id);
      if (!ws) return fail("not_resumable", "project is missing");
      return inspectCheckout(deps, ws, parsed.data);
    }

    // Preview a removed project without publishing it. Register only on resume.
    return withDirectory(root, async (path, register) => {
      if (!samePathFor(platform, path, root)) return fail("not_resumable", "project path changed");
      const ws = await deps.scanner.scanOne({ id: checkout.workspace, path });
      return inspectCheckout(deps, ws, parsed.data, register);
    });
  };

  // A checkout path alone can belong to a linked worktree. Verify it before asking Git for the main checkout.
  const outcome =
    !registered && worktree && checkout.project_path === undefined
      ? await withDirectory(checkout.path, async (path) => {
          if (!samePathFor(platform, path, checkout.path)) return fail("not_resumable", "checkout path changed");
          return fromRoot(await deps.scanner.projectRoot(path));
        })
      : await fromRoot(checkout.project_path ?? checkout.path);
  if (!outcome.ok && (outcome.error.name === "not_found" || outcome.error.name === "path_denied")) return fail("not_resumable", "project is missing or inaccessible");
  return outcome;
}

async function inspectCheckout(deps: MakeDeps, ws: ReportedWorkspace, { checkout, worktree, preview, location }: Restore, register?: Register): Promise<OpCallOutcome> {
  const { path, branch } = checkout;
  const platform = deps.scanner.platform;
  const ready = async (target?: string, added = false): Promise<OpCallOutcome> => {
    let project = ws;
    if (!preview && (register || added)) {
      if (register) {
        const registered = await register();
        if (!registered.ok) return registered;
      } else await deps.scanner.scanNow();
      const scanned = deps.scanner.latest.find((item) => samePathFor(platform, item.path, ws.path));
      if (!scanned) return fail("not_resumable", "project is missing");
      project = scanned;
    }
    const tree = target ? project.worktrees.find((item) => samePathFor(platform, item.path, target)) : undefined;
    if (target && !tree) return fail("git_failed", "restored checkout missing from Git");
    return { ok: true, result: JsonValueSchema.parse({ needs: "ready", checkout: checkoutOf(project.id, project.path, tree), ...(tree && { worktree: tree.id }) }) };
  };
  if (!worktree) return ready();
  const main = ws.worktrees.find((wt) => wt.main);
  if (!main) return fail("not_resumable", "repository is missing");
  if (ws.worktrees.some((wt) => samePathFor(platform, wt.path, path))) return ready(path);
  const git = (...args: string[]) => deps.runner.exec("git", ["-C", main.path, ...args], { timeoutMs: GIT_WORKTREE_TIMEOUT_MS });
  const freePath = await pathAvailable(path);
  const exists = branch !== undefined && (await git("show-ref", "--verify", "--quiet", `refs/heads/${branch}`)).exitCode === 0;
  const available = freePath && exists && !ws.worktrees.some((tree) => tree.branch === branch);
  const needs = available ? "checkout" : "location";
  if (preview || (!location && !available)) return { ok: true, result: { needs } };
  if (location === "main") return ready(main.path);
  if (!freePath) return fail("file_exists", "the original directory is occupied");
  if (!branch || (await git("check-ref-format", "--branch", branch)).exitCode !== 0) return fail("not_resumable", "the checkout has no usable branch");
  const args = available ? [path, branch] : ["-b", branch, path, "HEAD"];
  if (!available && exists) return { ok: false, error: { name: "branch_exists", branch, retryable: false } };
  const added = await git("worktree", "add", ...args);
  if (added.exitCode !== 0) return fail("git_failed", added.stderr.trim());
  return ready(path, true);
}
