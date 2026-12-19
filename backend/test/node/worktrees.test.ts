// The node's worktree operations against real git in temporary directories (docs/architecture/api.md §3.3).
import { afterAll, beforeAll, describe, expect, onTestFinished, test } from "bun:test";
import { cp, lstat, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { JsonValue } from "@agent-bridge/protocol";
import { RequestLedger } from "../../src/node/requests/ledger.js";
import { listBranches, parseGitWorktreePorcelain } from "../../src/node/worktrees/git-parse.js";
import { makeWorktree } from "../../src/node/worktrees/make.js";
import { WorktreeOps } from "../../src/node/worktrees/ops.js";
import { RepoRegistry } from "../../src/node/worktrees/repos.js";
import { WorktreeScanner } from "../../src/node/worktrees/scanner.js";
import { OPS } from "../../src/ops/index.js";
import { createBunCommandRunner } from "../../src/platform/process.js";
import { WorktreeDiscardResultSchema } from "../../src/shared/schemas/node.js";
import type { CoveWorkspace } from "../../src/shared/schemas/workspace.js";
import { FakeClock, flushMicrotasks } from "./helpers.js";

const real = createBunCommandRunner();
const gitEnv: Record<string, string> = {
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_TERMINAL_PROMPT: "0",
  GIT_AUTHOR_NAME: "Cove Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.invalid",
  GIT_COMMITTER_NAME: "Cove Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.invalid",
  GIT_AUTHOR_DATE: "2026-12-10T00:00:00Z",
  GIT_COMMITTER_DATE: "2026-12-10T00:00:00Z",
};
const runner = { exec: (program: string, args: readonly string[], options?: Parameters<typeof real.exec>[2]) => real.exec(program, args, { ...options, env: { ...options?.env, ...gitEnv } }) };

async function git(cwd: string, ...args: string[]): Promise<string> {
  const out = await runner.exec("git", args, { cwd });
  expect(out.exitCode, out.stderr).toBe(0);
  return out.stdout.trim();
}

// Only the linked checkout has absolute paths. Create it in the case's private copy.
let templates: string;
afterAll(async () => {
  if (templates) await rm(templates, { recursive: true, force: true });
});
beforeAll(async () => {
  templates = await realpath(await mkdtemp(join(tmpdir(), "cove-git-templates-")));
  // Resolve Apple's Git once so each scan can run the tool directly instead of going through /usr/bin/git.
  if (process.platform === "darwin") gitEnv.PATH = `${await git(templates, "--exec-path")}:/usr/bin:/bin`;
  const main = join(templates, "main");
  const branches = join(templates, "branches");
  const upstream = join(templates, "upstream");
  for (const repo of [main, upstream]) {
    await git(templates, "init", "--template=", "-b", "main", repo);
    await git(repo, "commit", "--allow-empty", "-m", repo === main ? "first" : "upstream");
  }
  await cp(main, branches, { recursive: true });
  await git(upstream, "branch", "remote-only");
  await git(branches, "remote", "add", "origin", upstream);
  await git(branches, "fetch", "origin");
  await git(branches, "remote", "set-head", "origin", "main");
  await git(branches, "branch", "zeta");
});

const exists = (path: string) =>
  lstat(path).then(
    () => true,
    () => false,
  );

/** A home with a repository (`main`, one commit), the node's registry, scanner and operations on it. */
async function fixture(
  options: {
    readonly branches?: boolean;
    readonly symlinkHome?: boolean;
    readonly runner?: typeof runner;
    readonly onChanged?: (workspaces: CoveWorkspace[]) => void;
    readonly liveSessionsForPath?: (path: string) => number;
  } = {},
) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "cove-worktrees-")));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const root = options.symlinkHome ? join(dir, "home") : dir;
  if (options.symlinkHome) {
    await mkdir(join(dir, "physical"));
    await symlink(join(dir, "physical"), root);
  }
  const repo = join(root, "repo");
  await cp(join(templates, options.branches ? "branches" : "main"), repo, { recursive: true });
  let next = 0;
  const repos = new RepoRegistry({ path: join(root, "repos.json"), clock: new FakeClock(), generateId: () => `ws-${++next}` });
  const exec = options.runner ?? runner;
  const liveSessionsForPath = options.liveSessionsForPath ?? (() => 0);
  const scanner = new WorktreeScanner({
    deviceId: "dev-1",
    repos,
    runner: exec,
    worktreesDir: join(root, "worktrees"),
    liveSessionsForPath,
    ...(options.onChanged === undefined ? {} : { onChanged: options.onChanged }),
  });
  const ledger = new RequestLedger({ path: join(root, "requests.json"), clock: new FakeClock() });
  const ops = new WorktreeOps({ repos, scanner, runner: exec, ledger, liveSessionsForPath });
  const add = async (path: string) => {
    const out = await ops.addRepo({ device: "dev-1", path });
    if (!out.ok) throw new Error(`repo/add failed: ${out.error.name}`);
    return OPS["repo/add"].result.parse(out.result).workspace;
  };
  return { root, repo, repos, scanner, ledger, ops, add };
}

/** `main` and `zeta` local, `feat/a` checked out in a linked worktree, and `origin` with `main` and `remote-only`. */
async function withBranches() {
  const f = await fixture({ branches: true });
  const linked = join(f.root, "linked");
  await git(f.repo, "worktree", "add", "-b", "feat/a", linked);
  const workspace = await f.add(f.repo);
  const tree = (path: string) => workspace.worktrees.find((wt) => wt.path === path)?.id;
  const list = async (params: Record<string, JsonValue>) => {
    const out = await f.ops.branches({ workspace: workspace.id, ...params });
    if (!out.ok) throw new Error(`repo/branches failed: ${out.error.name}`);
    return OPS["repo/branches"].result.parse(out.result);
  };
  return { ...f, workspace, list, main: tree(f.repo), linked: tree(linked) };
}

function errorName(out: { ok: true; result: JsonValue } | { ok: false; error: { name: string } }): string | undefined {
  return out.ok ? undefined : out.error.name;
}

test("repo/move persists the node's import order and only reports changed positions", async () => {
  const reports: string[][] = [];
  const f = await fixture({ onChanged: (workspaces) => reports.push(workspaces.map((ws) => ws.id)) });
  const first = await f.repos.register(f.repo, "discovered", "z-first");
  const notes = join(f.root, "notes");
  await mkdir(notes);
  const last = await f.add(notes);
  expect(reports.at(-1)).toEqual([first.id, last.id]);
  const move = (workspace: string, before?: string) => f.ops.moveRepo({ workspace, ...(before && { before }) });
  expect((await move(last.id, first.id)).ok).toBe(true);
  const count = reports.length;
  expect(reports.at(-1)).toEqual([last.id, first.id]);
  expect((await move(last.id, first.id)).ok).toBe(true);
  expect((await move(first.id, first.id)).ok).toBe(true);
  expect(errorName(await move(last.id, "absent"))).toBe("not_found");
  expect(errorName(await move("absent"))).toBe("not_found");
  expect(reports.length).toBe(count);
  await f.repos.load();
  expect(f.repos.list().map((w) => w.id)).toEqual([last.id, first.id]);
  await Promise.all([move(last.id), f.repos.register(f.root, "added", "a-new"), f.repos.register(f.root, "discovered")]);
  await f.repos.load();
  expect(f.repos.list().map((w) => w.id)).toEqual([first.id, last.id, "a-new"]);
});

test("repo/remove checks every checkout, only unregisters the project and publishes the empty list", async () => {
  const active = new Set<string>();
  const reports: string[][] = [];
  const f = await fixture({ liveSessionsForPath: (path) => Number(active.has(path)), onChanged: (items) => reports.push(items.map((ws) => ws.id)) });
  const linked = join(f.root, "linked");
  await git(f.repo, "worktree", "add", "-b", "feature", linked);
  await writeFile(join(linked, "local.txt"), "uncommitted");
  const project = await f.add(f.repo);
  const remove = () => f.ops.removeRepo({ workspace: project.id });
  expect(errorName(await f.ops.removeRepo({}))).toBe("invalid_params");
  for (const path of [f.repo, linked]) {
    active.add(path);
    expect(await remove()).toMatchObject({ ok: false, error: { name: "repo_has_sessions", sessions: active.size } });
  }
  expect(reports).toEqual([[project.id]]);
  active.clear();
  expect(await remove()).toEqual({ ok: true, result: {} });
  expect(reports).toEqual([[project.id], []]);
  expect(errorName(await remove())).toBe("not_found");
  await f.repos.load();
  expect(f.repos.list()).toEqual([]);
  expect(await exists(join(linked, "local.txt"))).toBe(true);
  expect(await git(linked, "branch", "--show-current")).toBe("feature");
  const notes = join(f.root, "notes");
  await mkdir(notes);
  const plain = await f.add(notes);
  active.add(notes);
  expect(errorName(await f.ops.removeRepo({ workspace: plain.id }))).toBe("repo_has_sessions");
  const imported = await f.add(f.repo);
  expect(imported.position).toBe(1);
  expect(imported.worktrees.map((tree) => tree.path)).toEqual([f.repo, linked]);
  expect(f.repos.list().map((ws) => ws.id)).toEqual([plain.id, imported.id]);
});

test.each(["discover", "reimport"] as const)("restore resolves the project root from a linked checkout path: %s", async (mode) => {
  const f = await fixture();
  const path = join(f.root, "linked");
  await git(f.repo, "worktree", "add", "-b", "feature", path);
  const original = await f.add(f.repo);
  const worktree = original.worktrees.find((tree) => tree.path === path)!.id;
  const checkout = { workspace: original.id, path, branch: "feature" };
  expect(await f.ops.removeRepo({ workspace: original.id })).toEqual({ ok: true, result: {} });
  const imported = mode === "reimport" ? await f.add(f.repo) : undefined;
  const before = f.repos.list();
  expect(await f.ops.restore({ checkout, worktree, preview: true })).toMatchObject({ ok: true, result: { needs: "ready" } });
  expect(f.repos.list()).toEqual(before);

  const restored = await f.ops.restore({ checkout, worktree, preview: false });
  expect(f.repos.list()).toMatchObject([{ path: f.repo, source: imported ? "added" : "discovered" }]);
  const project = f.scanner.latest[0]!;
  expect(project.id).not.toBe(original.id);
  if (imported) expect(project.id).toBe(imported.id);
  const linked = project.worktrees.find((tree) => tree.path === path)!;
  expect(restored).toMatchObject({
    ok: true,
    result: { needs: "ready", worktree: linked.id, checkout: { workspace: project.id, project_path: f.repo, path, branch: "feature" } },
  });
});

test("restore of a main checkout records the project path only once", async () => {
  const f = await fixture();
  const original = await f.add(f.repo);
  const worktree = original.worktrees[0]!.id;
  expect(await f.ops.removeRepo({ workspace: original.id })).toEqual({ ok: true, result: {} });
  const restored = await f.ops.restore({ checkout: { workspace: original.id, path: f.repo }, worktree, preview: false });
  const project = f.scanner.latest[0]!;
  expect(project.id).not.toBe(original.id);
  expect(restored).toEqual({
    ok: true,
    result: { needs: "ready", worktree: project.worktrees[0]!.id, checkout: { workspace: project.id, path: f.repo, branch: "main" } },
  });
});

test("restore leaves a removed project unregistered when its directory is gone", async () => {
  const f = await fixture();
  const path = join(f.root, "notes");
  await mkdir(path);
  const { id: workspace } = await f.add(path);
  expect(await f.ops.removeRepo({ workspace })).toEqual({ ok: true, result: {} });
  await rm(path, { recursive: true });
  for (const preview of [true, false]) {
    expect(errorName(await f.ops.restore({ checkout: { workspace, path }, preview }))).toBe("not_resumable");
  }
  expect(f.repos.list()).toEqual([]);
});

test("first session discovery inside a linked checkout registers the main project once", async () => {
  const f = await fixture();
  const linked = join(f.root, "feature");
  await git(f.repo, "worktree", "add", "-b", "feature", linked);
  const cwd = join(linked, "src");
  await mkdir(cwd);
  const found = await f.ops.discoverRepo({ cwd });
  expect(found).toMatchObject({ ok: true, result: { cwd, workspace: { path: f.repo, position: 0, kind: "git" } } });
  const explicit = await f.add(f.repo);
  expect(f.repos.list()).toMatchObject([{ id: explicit.id, source: "discovered" }]);
  expect(explicit.worktrees.map((tree) => tree.path)).toEqual([f.repo, linked]);
});

describe("plain directories", () => {
  test("register as a directory without checkouts, and refuse a worktree with not_a_repo", async () => {
    const f = await fixture();
    const plain = join(f.root, "notes");
    await mkdir(plain);
    const workspace = await f.add(plain);
    expect(workspace).toMatchObject({ kind: "dir", path: plain, worktrees: [] });
    expect(workspace).not.toHaveProperty("worktrees_dir");
    expect(errorName(await f.ops.create({ request_id: "r1", workspace: workspace.id, name: "topic" }))).toBe("not_a_repo");
  });
});

describe("worktree/create", () => {
  async function make(f: Awaited<ReturnType<typeof withBranches>>, params: Record<string, JsonValue>) {
    const out = await f.ops.create({ request_id: "r1", workspace: f.workspace.id, ...params });
    if (!out.ok) throw new Error(`worktree/create failed: ${out.error.name} ${out.error.message ?? ""}`);
    return OPS["worktree/create"].result.parse(out.result).worktree;
  }

  test("with no branch: a new branch named after the worktree, from the repository's current branch", async () => {
    const f = await withBranches();
    expect(f.workspace.worktrees_dir).toBe(join(f.root, "worktrees", "repo"));
    const made = await make(f, { name: "fix-a" });
    expect(made).toMatchObject({ name: "fix-a", path: join(f.workspace.worktrees_dir ?? "", "fix-a"), branch: "fix-a", main: false });
    expect(await git(f.repo, "rev-parse", "fix-a")).toBe(await git(f.repo, "rev-parse", "main"));
  });

  test("a symlinked home uses the same checkout for create, discovery, session counts and removal", async () => {
    let active: string | undefined;
    const f = await fixture({ symlinkHome: true, liveSessionsForPath: (path) => Number(path === active) });
    const workspace = await f.add(f.repo);
    const out = await f.ops.create({ request_id: "r1", workspace: workspace.id, name: "topic" });
    if (!out.ok) throw new Error(out.error.message);
    const tree = OPS["worktree/create"].result.parse(out.result).worktree;
    const directory = join(await realpath(f.root), "worktrees", "repo");
    expect(workspace.worktrees_dir).toBe(directory);
    expect(tree.path).toBe(join(directory, "topic"));
    expect(f.scanner.findWorktree(tree.id)?.worktree).toEqual(tree);
    const listed = parseGitWorktreePorcelain(await git(f.repo, "worktree", "list", "--porcelain")).map((entry) => resolve(entry.path));
    expect(listed).toContain(tree.path);

    const cwd = join(f.root, "worktrees", "repo", "topic", "src");
    await mkdir(cwd);
    expect(await f.ops.discoverRepo({ cwd })).toMatchObject({
      ok: true,
      result: { cwd: join(tree.path, "src"), workspace: { id: workspace.id, path: await realpath(f.repo) } },
    });
    expect(f.repos.list()).toHaveLength(1);
    expect(await f.ops.branches({ workspace: workspace.id, query: "topic" })).toMatchObject({ ok: true, result: { items: [{ name: "topic", worktree: tree.id }] } });
    active = tree.path;
    const remove = () => f.ops.remove({ worktree: tree.id });
    expect(errorName(await remove())).toBe("worktree_has_sessions");
    expect(f.scanner.findWorktree(tree.id)?.worktree.live_sessions).toBe(1);
    active = undefined;
    expect(await remove()).toEqual({ ok: true, result: {} });
    expect(f.scanner.findWorktree(tree.id)).toBeUndefined();
    expect(await exists(tree.path)).toBe(false);
    expect(await git(f.repo, "branch", "--list", "topic")).toBe("topic");
  });

  test.each([{ new: "feat/new" }, { existing: "origin/remote-only" }, { existing: "zeta" }])("a missing checkout after add rolls back only what this request created (%j)", async (branch) => {
    let added = false;
    const f = await fixture({
      branches: true,
      runner: {
        async exec(program, args, options) {
          if (added && args[2] === "worktree" && args[3] === "list") {
            added = false;
            return { exitCode: 1, stdout: "", stderr: "forced scan failure" };
          }
          const result = await runner.exec(program, args, options);
          if (args[2] === "worktree" && args[3] === "add" && result.exitCode === 0) added = true;
          return result;
        },
      },
    });
    const workspace = await f.add(f.repo);
    const trees = () => git(f.repo, "worktree", "list", "--porcelain");
    const refs = () => git(f.repo, "show-ref");
    const beforeTrees = await trees();
    const beforeRefs = await refs();
    const out = await f.ops.create({ request_id: "r1", workspace: workspace.id, name: "topic", branch });
    expect(out).toMatchObject({ ok: false, error: { name: "git_failed", message: "the new worktree is not in git worktree list" } });
    expect(await exists(join(f.root, "worktrees", "repo", "topic"))).toBe(false);
    expect(await trees()).toBe(beforeTrees);
    expect(await refs()).toBe(beforeRefs);
    expect(f.scanner.latest[0]?.worktrees).toEqual(workspace.worktrees);
  });

  test("a thrown error after publishing the checkout survives rollback and a second reporting error", async () => {
    const original = new Error("cannot publish new checkout");
    let publishing = false;
    const f = await fixture({
      onChanged: (workspaces) => {
        if (publishing) throw workspaces[0]?.worktrees.length === 2 ? original : new Error("cannot publish rollback");
      },
    });
    const workspace = await f.add(f.repo);
    publishing = true;
    await expect(f.ops.create({ request_id: "r1", workspace: workspace.id, name: "topic" })).rejects.toBe(original);
    expect(await git(f.repo, "branch", "--list", "topic")).toBe("");
    expect(await exists(join(f.root, "worktrees", "repo", "topic"))).toBe(false);
    expect(f.scanner.latest[0]?.worktrees).toEqual(workspace.worktrees);
  });

  test("failure reading the starting commit rolls back the add and returns Git's error", async () => {
    const f = await fixture({
      runner: {
        async exec(program, args, options) {
          if (args[2] === "rev-parse" && args[3] === "HEAD") return { exitCode: 1, stdout: "", stderr: "cannot read HEAD\n" };
          return runner.exec(program, args, options);
        },
      },
    });
    const workspace = await f.add(f.repo);
    const out = await f.ops.create({ request_id: "r1", workspace: workspace.id, name: "topic" });
    expect(out).toMatchObject({ ok: false, error: { name: "git_failed", message: "cannot read HEAD" } });
    expect(await git(f.repo, "branch", "--list", "topic")).toBe("");
    expect(await exists(join(f.root, "worktrees", "repo", "topic"))).toBe(false);
    expect(f.scanner.latest[0]?.worktrees).toEqual(workspace.worktrees);
  });

  test("a refused rollback keeps the worktree, its branch and the original creation error", async () => {
    let removeExit: number | undefined;
    const f = await fixture({
      runner: {
        async exec(program, args, options) {
          if (args[2] === "rev-parse" && args[3] === "HEAD") {
            await writeFile(join(args[1]!, "notes.txt"), "keep me");
            return { exitCode: 1, stdout: "", stderr: "cannot read HEAD\n" };
          }
          const result = await runner.exec(program, args, options);
          if (args[2] === "worktree" && args[3] === "remove") removeExit = result.exitCode;
          return result;
        },
      },
    });
    const workspace = await f.add(f.repo);
    const path = join(f.root, "worktrees", "repo", "topic");
    const out = await f.ops.create({ request_id: "r1", workspace: workspace.id, name: "topic" });
    expect(out).toMatchObject({ ok: false, error: { name: "git_failed", message: "cannot read HEAD" } });
    expect(removeExit).toBeGreaterThan(0);
    expect(await git(path, "status", "--porcelain")).toBe("?? notes.txt");
    expect(await git(f.repo, "rev-parse", "--verify", "refs/heads/topic")).toBe(await git(f.repo, "rev-parse", "main"));
    expect(f.scanner.latest[0]?.worktrees.find((tree) => tree.path === path)).toMatchObject({ branch: "topic", uncommitted: 1 });
  });

  test("a new branch of another name, from a named base", async () => {
    const f = await withBranches();
    const made = await make(f, { name: "x", branch: { new: "feat/x", base: "origin/remote-only" } });
    expect(made).toMatchObject({ name: "x", path: join(f.root, "worktrees", "repo", "x"), branch: "feat/x" });
    expect(await git(f.repo, "rev-parse", "feat/x")).toBe(await git(f.repo, "rev-parse", "origin/remote-only"));
  });

  test("an existing local branch", async () => {
    const f = await withBranches();
    expect(await make(f, { name: "z", branch: { existing: "zeta" } })).toMatchObject({ name: "z", branch: "zeta" });
  });

  test("a remote branch gets a local branch of the same name tracking it", async () => {
    const f = await withBranches();
    const made = await make(f, { name: "r", branch: { existing: "origin/remote-only" } });
    expect(made).toMatchObject({ name: "r", branch: "remote-only" });
    expect(await git(made.path, "rev-parse", "--abbrev-ref", "@{upstream}")).toBe("origin/remote-only");
  });

  test("refusals make nothing", async () => {
    const f = await withBranches();
    await mkdir(join(f.root, "worktrees", "repo", "taken"), { recursive: true });
    const before = await git(f.repo, "branch", "--list", "--all");
    const cases: { label: string; params: Record<string, JsonValue>; error: string; data?: Record<string, JsonValue> }[] = [
      {
        label: "a branch checked out in a linked worktree",
        params: { name: "a", branch: { existing: "feat/a" } },
        error: "branch_checked_out",
        data: { worktree: { id: f.linked ?? "", branch: "feat/a" } },
      },
      { label: "a branch checked out in the main worktree", params: { name: "a", branch: { existing: "main" } }, error: "branch_checked_out", data: { worktree: { id: f.main ?? "", main: true } } },
      { label: "a new branch that exists", params: { name: "a", branch: { new: "zeta" } }, error: "branch_exists", data: { branch: "zeta" } },
      { label: "a name whose branch exists", params: { name: "zeta" }, error: "branch_exists", data: { branch: "zeta" } },
      { label: "a remote branch whose local namesake exists", params: { name: "a", branch: { existing: "origin/main" } }, error: "branch_exists", data: { branch: "main" } },
      { label: "a branch that is not there", params: { name: "a", branch: { existing: "nope" } }, error: "not_found" },
      { label: "a base that is not there", params: { name: "a", branch: { base: "nope" } }, error: "not_found" },
      { label: "a new branch git does not take", params: { name: "a", branch: { new: "bad..name" } }, error: "invalid_params" },
      { label: "a branch that reads as an option", params: { name: "a", branch: { existing: "-x" } }, error: "invalid_params" },
      { label: "an empty existing branch", params: { name: "a", branch: { existing: "" } }, error: "invalid_params" },
      { label: "a misspelt key", params: { name: "a", branch: { exisitng: "zeta" } }, error: "invalid_params" },
      { label: "an existing branch and a new one", params: { name: "a", branch: { existing: "zeta", new: "b" } }, error: "invalid_params" },
      { label: "an existing branch and a base", params: { name: "a", branch: { existing: "zeta", base: "main" } }, error: "invalid_params" },
      { label: "a name outside the safe characters", params: { name: "Bad" }, error: "invalid_params" },
      { label: "no name", params: {}, error: "invalid_params" },
      { label: "the name of a checkout outside the managed root", params: { name: "linked" }, error: "file_exists" },
      { label: "a directory that exists", params: { name: "taken" }, error: "file_exists" },
    ];
    for (const c of cases) {
      const out = await f.ops.create({ request_id: "r1", workspace: f.workspace.id, ...c.params });
      expect(out.ok ? undefined : out.error, c.label).toMatchObject({ name: c.error, ...c.data });
    }
    expect(await git(f.repo, "branch", "--list", "--all")).toBe(before);
    expect(await git(f.repo, "worktree", "list", "--porcelain")).not.toContain(join(f.root, "worktrees"));
  });
});

describe("worktree/discard", () => {
  const step = "r1/worktree";

  /** Makes a worktree as the hub's step does, the ledger keeping the answer and the memo as the control link would. */
  async function made(f: Awaited<ReturnType<typeof withBranches>>, params: Record<string, JsonValue>) {
    const out = await f.ops.create({ request_id: step, workspace: f.workspace.id, ...params });
    if (!out.ok) throw new Error(`worktree/create failed: ${out.error.name}`);
    await f.ledger.recordDone(step, "worktree/create", out.result, out.memo);
    return OPS["worktree/create"].result.parse(out.result).worktree;
  }

  async function discard(f: Awaited<ReturnType<typeof withBranches>>) {
    const out = await f.ops.discard({ made_by: step });
    if (!out.ok) throw new Error(`worktree/discard failed: ${out.error.name}`);
    return WorktreeDiscardResultSchema.parse(out.result).discarded;
  }

  const branches = (f: Awaited<ReturnType<typeof withBranches>>) => git(f.repo, "branch", "--list", "--format=%(refname:short)");
  const trees = (f: Awaited<ReturnType<typeof withBranches>>) => f.scanner.latest.flatMap((ws) => ws.worktrees.map((wt) => wt.path));

  const untouched: { label: string; params: Record<string, JsonValue>; branch: string; stays: boolean }[] = [
    { label: "on a new branch: the directory and the branch go", params: { name: "fresh" }, branch: "fresh", stays: false },
    { label: "on a remote branch: the directory and the tracking branch made for it go", params: { name: "r", branch: { existing: "origin/remote-only" } }, branch: "remote-only", stays: false },
    { label: "on an existing local branch: only the directory goes", params: { name: "z", branch: { existing: "zeta" } }, branch: "zeta", stays: true },
  ];
  for (const c of untouched) {
    test(`untouched, ${c.label}; the same request makes it anew`, async () => {
      const f = await withBranches();
      const tip = await git(f.repo, "rev-parse", "zeta");
      const wt = await made(f, c.params);
      expect(await discard(f)).toBe(true);
      expect(await exists(wt.path)).toBe(false);
      expect((await branches(f)).split("\n").includes(c.branch)).toBe(c.stays);
      if (c.stays) expect(await git(f.repo, "rev-parse", c.branch)).toBe(tip);
      expect(trees(f)).not.toContain(wt.path);
      expect(f.ledger.get(step)).toBeUndefined();
      expect((await made(f, c.params)).path).toBe(wt.path);
    });
  }

  const touched: { label: string; touch: (path: string) => Promise<unknown> }[] = [
    {
      label: "an uncommitted change",
      touch: async (path) => {
        await writeFile(join(path, "a.txt"), "a");
        await git(path, "add", "a.txt");
      },
    },
    { label: "an untracked file", touch: (path) => writeFile(join(path, "notes.txt"), "n") },
    { label: "a new commit", touch: (path) => git(path, "commit", "--allow-empty", "-m", "work") },
  ];
  for (const c of touched) {
    test(`touched by ${c.label}: the worktree and its branch stay`, async () => {
      const f = await withBranches();
      const wt = await made(f, { name: "fresh" });
      await c.touch(wt.path);
      expect(await discard(f)).toBe(false);
      expect(await exists(wt.path)).toBe(true);
      expect((await branches(f)).split("\n")).toContain("fresh");
      expect(f.ledger.get(step)).toBeDefined();
    });
  }

  test("a step the ledger does not know: nothing goes", async () => {
    const f = await withBranches();
    const out = await f.ops.create({ request_id: "other", workspace: f.workspace.id, name: "fresh" });
    expect(out.ok).toBe(true);
    expect(await discard(f)).toBe(false);
    expect(await exists(join(f.root, "worktrees", "repo", "fresh"))).toBe(true);
  });
});

describe("repo/branches", () => {
  test("lists local branches, then remote ones without a local namesake, with the worktree each is in", async () => {
    const f = await withBranches();
    expect(f.main).toBeString();
    expect(f.linked).toBeString();
    expect(await f.list({})).toEqual({
      items: [{ name: "feat/a", worktree: f.linked }, { name: "main", worktree: f.main }, { name: "zeta" }, { name: "origin/remote-only", remote: "origin" }],
    });
  });

  test("filters by name ignoring case, and pages without loss or repeats", async () => {
    const f = await withBranches();
    expect((await f.list({ query: "FEAT" })).items).toEqual([{ name: "feat/a", worktree: f.linked }]);
    expect((await f.list({ query: "only" })).items).toEqual([{ name: "origin/remote-only", remote: "origin" }]);
    const first = await f.list({ limit: 3 });
    expect(first.items.map((b) => b.name)).toEqual(["feat/a", "main", "zeta"]);
    if (first.next === undefined) throw new Error("no second page");
    expect(await f.list({ limit: 3, after: first.next })).toEqual({ items: [{ name: "origin/remote-only", remote: "origin" }] });
  });

  test("a plain directory is not_a_repo; an unknown workspace is not_found", async () => {
    const f = await fixture();
    const plain = join(f.root, "notes");
    await mkdir(plain);
    const workspace = await f.add(plain);
    expect(errorName(await f.ops.branches({ workspace: workspace.id }))).toBe("not_a_repo");
    expect(errorName(await f.ops.branches({ workspace: "missing" }))).toBe("not_found");
  });
});

describe("listBranches", () => {
  const refs = (...names: string[]) => names.join("\n");
  const cases: { label: string; refs: string; remotes: string[]; checkedOut?: [string, string][]; names: string[] }[] = [
    { label: "nothing", refs: "", remotes: [], names: [] },
    { label: "locals by name", refs: refs("refs/heads/zeta", "refs/heads/main", "refs/heads/feat/a"), remotes: [], names: ["feat/a", "main", "zeta"] },
    { label: "remotes after locals", refs: refs("refs/remotes/origin/a", "refs/heads/z"), remotes: ["origin"], names: ["z", "origin/a"] },
    { label: "a remote branch with a local namesake folds into it", refs: refs("refs/heads/main", "refs/remotes/origin/main"), remotes: ["origin"], names: ["main"] },
    { label: "the remote's HEAD is left out", refs: refs("refs/remotes/origin/HEAD", "refs/remotes/origin/dev"), remotes: ["origin"], names: ["origin/dev"] },
    { label: "refs of a remote that is gone are left out", refs: refs("refs/remotes/old/dev"), remotes: ["origin"], names: [] },
    { label: "the longest remote name wins", refs: refs("refs/remotes/team/x/dev"), remotes: ["team", "team/x"], names: ["team/x/dev"] },
  ];
  for (const c of cases) {
    test(c.label, () => expect(listBranches(c.refs, c.remotes, new Map(c.checkedOut ?? [])).map((b) => b.name)).toEqual(c.names));
  }

  test("marks the worktree a local branch is checked out in, and the remote of a remote branch", () => {
    expect(listBranches(refs("refs/heads/main", "refs/remotes/team/x/dev"), ["team", "team/x"], new Map([["main", "wt-1"]]))).toEqual([
      { key: "l:main", name: "main", worktree: "wt-1" },
      { key: "r:team/x/dev", name: "team/x/dev", remote: "team/x" },
    ]);
  });
});

describe("scans", () => {
  test("take turns: a worktree made while an older scan is out is in the last report by the time create answers", async () => {
    // `held` keeps the next `git worktree list` answer back once git has given it: a scan that read the repository
    // before the new worktree and would report after it. `added` says `git worktree add` has run.
    let held: { readonly read: () => void; readonly until: Promise<void> } | undefined;
    const added = Promise.withResolvers<void>();
    let lists = 0;
    const gated: typeof runner = {
      exec: async (program, args, options) => {
        const list = args.includes("worktree") && args.includes("list");
        if (list) lists++;
        const out = await runner.exec(program, args, options);
        if (args.includes("worktree") && args.includes("add")) added.resolve();
        const hold = list ? held : undefined;
        if (hold !== undefined) {
          held = undefined;
          hold.read();
          await hold.until;
        }
        return out;
      },
    };
    const reports: CoveWorkspace[][] = [];
    const f = await fixture({ runner: gated, onChanged: (workspaces) => reports.push(workspaces) });
    const workspace = await f.add(f.repo);

    const read = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    held = { read: read.resolve, until: release.promise };
    const older = f.scanner.scanNow();
    await read.promise;
    const listed = lists;
    const made = f.ops.create({ request_id: "r1", workspace: workspace.id, name: "fresh" });
    await added.promise;
    await flushMicrotasks();
    expect(lists, "only the name-conflict check ran before the pending scan finished").toBe(listed + 1);

    release.resolve();
    const out = await made;
    await older;
    const fresh = out.ok ? OPS["worktree/create"].result.parse(out.result).worktree : undefined;
    expect(fresh?.name).toBe("fresh");
    expect(
      reports
        .at(-1)
        ?.find((ws) => ws.id === workspace.id)
        ?.worktrees.map((wt) => wt.id),
    ).toContain(fresh?.id ?? "");
  });
});

test("worktree names compare case-insensitively on Windows", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cove-make-win-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const runner = {
    async exec(_program: string, args: readonly string[]) {
      if (args.includes("worktree") && args.includes("list")) {
        return {
          exitCode: 0,
          stdout: "worktree C:\\repo\nHEAD aaa\nbranch refs/heads/main\n\nworktree C:\\worktrees\\repo\\Feature\nHEAD bbb\nbranch refs/heads/feature\n\n",
          stderr: "",
        };
      }
      return { exitCode: 0, stdout: "", stderr: "" };
    },
  };
  const repos = new RepoRegistry({ path: join(dir, "repos.json"), clock: new FakeClock(), generateId: () => "ws-1", platform: "win32" });
  await repos.register("C:\\repo", "added", "ws-1");
  const scanner = new WorktreeScanner({ deviceId: "dev-1", repos, runner, worktreesDir: join(dir, "worktrees"), liveSessionsForPath: () => 0, platform: "win32" });
  expect(await makeWorktree({ repos, scanner, runner }, { request_id: "r1", workspace: "ws-1", name: "feature" })).toMatchObject({
    ok: false,
    error: { name: "file_exists", message: "a worktree named feature already exists" },
  });
});
