import { expect, onTestFinished, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handleFsBrowse, PathPolicy, RepoRegistry, WorktreeOps, WorktreeScanner } from "../../src/node/index.js";
import { RequestLedger } from "../../src/node/requests/ledger.js";
import type { CommandRunner } from "../../src/platform/process.js";
import { expandProjectHome, projectLocation, validProjectName } from "../../src/shared/project-path.js";
import { createBrowseOptions, FakeClock } from "./helpers.js";

async function fixture() {
  const home = await realpath(await mkdtemp(join(tmpdir(), "cove-project-")));
  onTestFinished(() => rm(home, { recursive: true, force: true }));
  const nodeDir = join(home, ".node");
  await mkdir(nodeDir);
  const clock = new FakeClock();
  const pathPolicy = new PathPolicy({ homeDir: home, nodeDir });
  const repos = new RepoRegistry({ path: join(nodeDir, "repos.json"), clock, generateId: () => "ws-new" });
  const runner: CommandRunner = { exec: async () => ({ exitCode: 128, stdout: "", stderr: "not a git repository" }) };
  const device = "dev-1";
  const scanner = new WorktreeScanner({ deviceId: device, repos, runner, worktreesDir: join(home, "worktrees"), liveSessionsForPath: () => 0 });
  const ledger = new RequestLedger({ path: join(nodeDir, "requests.json"), clock });
  const ops = new WorktreeOps({ repos, scanner, runner, ledger, pathPolicy, liveSessionsForPath: () => 0 });
  const add = (path: string, create?: boolean) => ops.addRepo({ device, path, ...(create !== undefined && { create }) });
  const browse = (path: string) => handleFsBrowse({ device, path }, createBrowseOptions(pathPolicy));
  return { home, repos, scanner, add, browse };
}

test("repo/add creates only on request, fs/browse and repo/add resolve the device home", async () => {
  const { home, add, browse, repos } = await fixture();
  const path = join(home, "Budget 2027");
  expect(await add(path)).toMatchObject({ ok: false, error: { name: "not_found" } });
  expect(await add(path, false)).toMatchObject({ ok: false, error: { name: "not_found" } });
  expect(await add("~/Budget 2027", true)).toMatchObject({ ok: true, result: { workspace: { kind: "dir", path, worktrees: [] } } });
  expect(await readdir(path)).toEqual([]);
  expect(await browse("~")).toMatchObject({ ok: true, result: { path: home } });
  expect(await browse("~/Budget 2027")).toMatchObject({ ok: true, result: { path } });
  expect(await add("~/Budget 2027")).toMatchObject({ ok: true });
  expect(await add(path, true)).toMatchObject({ ok: false, error: { name: "file_exists" } });
  expect(repos.list()).toHaveLength(1);
});

test("repo/add rejects missing or protected parents, bad names and collisions without registering", async () => {
  const { home, add, repos } = await fixture();
  await writeFile(join(home, "file"), "keep");
  await mkdir(join(home, "existing"));
  for (const name of ["existing", "file"]) expect(await add(join(home, name), true)).toMatchObject({ ok: false, error: { name: "file_exists" } });
  expect(await add("~/missing/child", true)).toMatchObject({ ok: false, error: { name: "not_found" } });
  for (const path of ["~/.node/project", "~/.ssh"]) expect(await add(path, true)).toMatchObject({ ok: false, error: { name: "path_denied" } });
  for (const path of ["~/", "~/.", "~/..", "~/   ", "~/a\\b", "relative"]) expect(await add(path, true)).toMatchObject({ ok: false, error: { name: "invalid_params" } });
  expect((await readdir(home)).sort()).toEqual([".node", "existing", "file"]);
  expect(repos.list()).toEqual([]);
});

test("failed registration removes only the new empty directory, never a replacement or a file inside it", async () => {
  const { home, add, repos } = await fixture();
  const register = spyOn(repos, "register").mockImplementation(async (path) => {
    if (path === join(home, "filled")) await writeFile(join(path, "keep"), "mine");
    if (path === join(home, "swapped")) {
      await rename(path, join(home, "moved"));
      await mkdir(path);
    }
    throw new Error("registry unavailable");
  });
  try {
    for (const name of ["empty", "filled", "swapped"]) await expect(add(join(home, name), true)).rejects.toThrow("registry unavailable");
    expect((await readdir(home)).sort()).toEqual([".node", "filled", "moved", "swapped"]);
    expect(await readdir(join(home, "filled"))).toEqual(["keep"]);
  } finally {
    register.mockRestore();
  }
});

test("a failed scan rolls back both the new registry entry and its empty folder", async () => {
  const { home, add, repos, scanner } = await fixture();
  const scan = spyOn(scanner, "scanNow").mockResolvedValueOnce([]);
  try {
    expect(await add("~/fresh", true)).toMatchObject({ ok: false, error: { name: "internal" } });
    expect(repos.list()).toEqual([]);
    expect(await readdir(home)).toEqual([".node"]);
  } finally {
    scan.mockRestore();
  }
});

test("project paths follow the remote device syntax and preserve the last component", () => {
  const win = "windows";
  expect(expandProjectHome(win, "C:\\Users\\dev", "~\\source")).toBe("C:\\Users\\dev\\source");
  expect(expandProjectHome("linux", "/home/dev", "~other/x")).toBe("~other/x");
  expect(projectLocation(win, "D:\\media\\My Project")).toEqual({ parent: "D:\\media", name: "My Project" });
  expect(projectLocation(win, "\\\\server\\share\\app")).toEqual({ parent: "\\\\server\\share", name: "app" });
  for (const path of ["D:\\", "D:/dir/..", "D:relative", "\\\\server\\share", "C:/x/CON", "D:\\abc."]) expect(projectLocation(win, path)).toBeUndefined();
  for (const name of ["", "..", ".", "a/b", "a\\b", "file:stream"]) expect(validProjectName(win, name)).toBe(false);
});
