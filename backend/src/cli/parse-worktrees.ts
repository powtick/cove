// Repository and worktree subcommands.
import { CliRepoBranchesParamsSchema, CliWorktreeCreateParamsSchema, CliWorktreeRemoveParamsSchema } from "../ops/cli-worktree.js";
import type { WorktreeBranch } from "../ops/index.js";
import { type CliAction, errorAction, type ParseCliOptions } from "./actions.js";
import { type CliGlobalMeta, parseFlags, parsePositiveInt } from "./flags.js";
import { parsePagedList, validatedCall, validatedOpCall } from "./validate.js";

const BRANCHES_USAGE = "usage: cove repo branches [--query <text>] [--cwd <dir>] [--on <device>] [--limit <n>] [--after <cursor>]";
const WORKTREE_CREATE_USAGE =
  "usage: cove worktree create [--name <name>] [--branch <existing branch> | --new-branch <new branch>] [--base <branch>] [--cwd <dir>] [--on <device>] [--request-id <id>]";

/** The flags that pick a new worktree's branch, in `cove worktree create` and `cove create --new-worktree`. */
export const BRANCH_FLAGS = ["--branch", "--new-branch", "--base"] as const;

/** `--branch <existing>`, or a new branch: `--new-branch <name>` (default: the worktree's name) from `--base`. */
export function branchOf(values: Readonly<Record<string, string>>): { ok: true; branch?: WorktreeBranch } | { ok: false; message: string } {
  const { "--branch": existing, "--new-branch": name, "--base": base } = values;
  if (existing !== undefined)
    return name === undefined && base === undefined ? { ok: true, branch: { existing } } : { ok: false, message: "--branch checks out an existing branch; --new-branch and --base make a new one" };
  if (name === undefined && base === undefined) return { ok: true };
  return { ok: true, branch: { ...(name === undefined ? {} : { new: name }), ...(base === undefined ? {} : { base }) } };
}

/** Keep the distinction between the caller's default directory and an explicit --cwd, even for --cwd . */
export function cliDirectory(cwd: string | undefined, resolveCwd: ParseCliOptions["resolveCwd"]) {
  return { cwd: resolveCwd(cwd), ...(cwd === undefined && { implicit_cwd: true }) };
}

function parseWorktreeCreate(rest: readonly string[], meta: CliGlobalMeta, opts: ParseCliOptions): CliAction {
  const f = parseFlags(rest, { valueFlags: ["--name", ...BRANCH_FLAGS, "--cwd", "--on", "--request-id"] });
  if (!f.ok) return errorAction(f.message);
  if (f.positionals.length > 0) return errorAction(WORKTREE_CREATE_USAGE);
  const picked = branchOf(f.values);
  if (!picked.ok) return errorAction(picked.message);
  const { "--name": name, "--on": device } = f.values;
  const params = {
    request_id: f.values["--request-id"] ?? opts.generateRequestId(),
    ...cliDirectory(f.values["--cwd"], opts.resolveCwd),
    ...(device === undefined ? {} : { device }),
    ...(name === undefined ? {} : { name }),
    ...(picked.branch === undefined ? {} : { branch: picked.branch }),
  };
  return validatedCall("worktree/create", CliWorktreeCreateParamsSchema, params, meta);
}

function parseWorktreeRemove(rest: readonly string[], meta: CliGlobalMeta, opts: ParseCliOptions): CliAction {
  const f = parseFlags(rest, { boolFlags: ["--force"], valueFlags: ["--on", "--cwd"] });
  if (!f.ok) return errorAction(f.message);
  const [worktree] = f.positionals;
  if (!worktree || f.positionals.length !== 1) return errorAction("usage: cove worktree rm <name-or-id> [--cwd dir] [--on device] [--force]");
  const device = f.values["--on"];
  return validatedCall(
    "worktree/remove",
    CliWorktreeRemoveParamsSchema,
    { worktree, ...cliDirectory(f.values["--cwd"], opts.resolveCwd), ...(device !== undefined && { device }), ...(f.bools.has("--force") ? { force: true } : {}) },
    meta,
  );
}

export function parseWorktree(args: readonly string[], meta: CliGlobalMeta, opts: ParseCliOptions): CliAction {
  const [sub, ...rest] = args;
  if (sub === "ls" || sub === "list") return parsePagedList("worktree/list", rest, meta, ["--device"]);
  if (sub === "create") return parseWorktreeCreate(rest, meta, opts);
  if (sub === "rm" || sub === "remove") return parseWorktreeRemove(rest, meta, opts);
  return errorAction("usage: cove worktree <ls|create|rm> ...");
}

function parseBranches(rest: readonly string[], meta: CliGlobalMeta, opts: ParseCliOptions): CliAction {
  const f = parseFlags(rest, { valueFlags: ["--query", "--cwd", "--on", "--limit", "--after"] });
  if (!f.ok) return errorAction(f.message);
  if (f.positionals.length > 0) return errorAction(BRANCHES_USAGE);
  const limit = parsePositiveInt("--limit", f.values["--limit"]);
  if (!limit.ok) return errorAction(limit.message);
  const { "--query": query, "--on": device, "--after": after } = f.values;
  const params = {
    ...cliDirectory(f.values["--cwd"], opts.resolveCwd),
    ...(device === undefined ? {} : { device }),
    ...(query === undefined ? {} : { query }),
    ...(limit.value === undefined ? {} : { limit: limit.value }),
    ...(after === undefined ? {} : { after }),
  };
  return validatedCall("repo/branches", CliRepoBranchesParamsSchema, params, meta);
}

export function parseRepo(args: readonly string[], meta: CliGlobalMeta, opts: ParseCliOptions): CliAction {
  const [sub, ...rest] = args;
  if (sub === "branches") return parseBranches(rest, meta, opts);
  if (sub === "move") {
    const f = parseFlags(rest, { valueFlags: ["--before"] });
    if (!f.ok) return errorAction(f.message);
    const [workspace] = f.positionals;
    if (!workspace || f.positionals.length !== 1) return errorAction("usage: cove repo move <workspace> [--before <workspace>]");
    const before = f.values["--before"];
    return validatedOpCall("repo/move", { workspace, ...(before === undefined ? {} : { before }) }, meta);
  }
  if (sub === "remove") {
    const f = parseFlags(rest, {});
    if (!f.ok) return errorAction(f.message);
    const [workspace] = f.positionals;
    if (!workspace || f.positionals.length !== 1) return errorAction("usage: cove repo remove <workspace>");
    return validatedOpCall("repo/remove", { workspace }, meta);
  }
  if (sub !== "add") return errorAction("usage: cove repo <add|branches|move|remove> ...");
  const f = parseFlags(rest, { valueFlags: ["--device", "--path"] });
  if (!f.ok) return errorAction(f.message);
  const path = f.values["--path"] ?? f.positionals[0];
  return validatedOpCall("repo/add", { device: f.values["--device"], path }, meta);
}
