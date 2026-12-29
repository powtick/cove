import { describe, expect, test } from "bun:test";
import { WORKTREE_NAME_RE as OPS_NAME_RE } from "@cove/backend/ops";
import { buildTree, createSession, type Snapshot } from "../../design/fixtures/attention.js";
import { navRows } from "../../design/fixtures/nav-rows.js";
import { emptyLayout, navigation } from "../../design/fixtures/navigation.js";
import sampleJson from "../../design/fixtures/sample.json";
import {
  branchesOf,
  checkoutsOf,
  deviceTarget,
  firstAgent,
  firstTarget,
  foldersAt,
  formCheck,
  freshFor,
  freshName,
  freshTarget,
  importProject,
  isMain,
  nameAt,
  placeOf,
  projectOf,
  projectsOn,
  searchTargets,
  startTarget,
  WORKTREE_NAME_RE,
  withWorktree,
} from "../../design/fixtures/targets.js";

const sample = sampleJson as Snapshot;
const harbor = () => {
  const p = projectOf(sample, { machine: "mini", repo: "harbor", branch: "main" });
  if (!p) throw new Error("no harbor on mini");
  return p;
};

describe("projects and checkouts", () => {
  test("a device lists its projects in its own order; a plain directory is one of them", () => {
    expect(projectsOn(sample, "mbp").map((p) => p.name)).toEqual(["lantern", "harbor", "notes"]);
    const notes = projectOf(sample, { machine: "mbp", repo: "notes", branch: "" });
    expect(notes?.name).toBe("notes");
    expect(notes?.git).toBeUndefined();
  });

  test("checkouts: the main one first (named after the project), then the worktrees by their folder's name", () => {
    const outs = checkoutsOf(sample, harbor());
    expect(outs.map((c) => [c.name, c.branch, c.main])).toEqual([
      ["harbor", "main", true],
      ["fix-retry-backoff", "fix/retry-backoff", false],
      ["feat-export-csv", "feat/export-csv", false],
      ["chore-deps", "chore/deps", false],
    ]);
    expect(outs.find((c) => c.main)?.running).toBe(true);
    expect(outs.find((c) => c.branch === "chore/deps")?.running).toBe(false);
  });

  test("search matches a project, a folder or a branch, stays on the device and keeps the target", () => {
    const current = deviceTarget(sample, "mini");
    const all = searchTargets(sample, current, "HAR");
    expect(all.map((r) => r.label)).toEqual(["harbor · main", "harbor · fix-retry-backoff", "harbor · feat-export-csv", "harbor · chore-deps"]);
    expect(all[0]).toMatchObject({ target: current, checked: true, running: true, detail: "" });
    expect(searchTargets(sample, current, "Fix-Ret")).toEqual(all.slice(1, 2));
    expect(searchTargets(sample, current, "FIX/")).toEqual(all.slice(1, 2));
    expect(searchTargets(sample, current, "notes")).toEqual([]);
    expect(searchTargets(sample, deviceTarget(sample, "mbp"), "NoT")[0]?.label).toBe("notes");
  });

  test("branches: local ones say which checkout has them, then the remote ones", () => {
    const branches = branchesOf(sample, harbor());
    expect(branches.find((b) => b.name === "main")?.in).toBe("harbor");
    expect(branches.find((b) => b.name === "fix/retry-backoff")?.in).toBe("fix-retry-backoff");
    expect(branches.find((b) => b.name === "release/2.4")?.in).toBeNull();
    expect(branches.filter((b) => b.remote).map((b) => b.name)).toEqual(["origin/feat/webhooks", "origin/release/2.3"]);
  });
});

describe("where a new session starts", () => {
  test("a device starts at its first project's main checkout; with none, nowhere", () => {
    expect(deviceTarget(sample, "mbp")).toEqual({ machine: "mbp", repo: "lantern", branch: "main" });
    expect(deviceTarget(sample, "build-02")).toEqual({ machine: "build-02", repo: "", branch: "" });
  });

  test("with no session, the domain's first online device; an offline one only when none is online", () => {
    expect(firstTarget(sample, "studio").machine).toBe("mini");
    const allOff = { ...sample, machines: sample.machines.map((m) => ({ ...m, status: "offline" as const })) };
    expect(firstTarget(allOff, "lab").machine).toBe("studio");
  });

  test("from a branch, that worktree; else the session last looked at, else the top of the list; an offline device stays", () => {
    expect(startTarget(sample, "mini/harbor/feat/export-csv", "s06")).toEqual({ machine: "mini", repo: "harbor", branch: "feat/export-csv" });
    expect(startTarget(sample, null, "s06")).toEqual({ machine: "mbp", repo: "lantern", branch: "main" });
    const top = buildTree(sample).groups[0]?.branches[0]?.lead?.session;
    if (!top) throw new Error("no session at the top of the sample's list");
    expect(startTarget(sample, null, null)).toEqual({ machine: top.machine, repo: top.repo, branch: top.branch });
    const miniOff = { ...sample, machines: sample.machines.map((m) => (m.id === "mini" ? { ...m, status: "offline" as const } : m)) };
    expect(startTarget(miniOff, null, "s01").machine).toBe("mini");
    const none = { ...sample, sessions: [] };
    expect(startTarget(none, null, null)).toEqual(firstTarget(none, null));
  });

  test("the first installed agent, in the order Claude Code, Codex, agy", () => {
    expect(firstAgent(["agy", "codex"])).toBe("codex");
    expect(firstAgent(["agy", "claude"])).toBe("claude");
  });
});

describe("how the page writes it", () => {
  test("the main checkout and a plain directory write no branch; a worktree its folder's name", () => {
    expect(isMain(sample, { machine: "mini", repo: "harbor", branch: "main" })).toBe(true);
    expect(isMain(sample, { machine: "mbp", repo: "notes", branch: "" })).toBe(true);
    expect(isMain(sample, { machine: "mini", repo: "harbor", branch: "chore/deps" })).toBe(false);
    expect(placeOf(sample, { machine: "mini", repo: "harbor", branch: "main" })).toEqual({ name: "harbor", path: "~/code/harbor" });
    expect(placeOf(sample, { machine: "mini", repo: "harbor", branch: "fix/retry-backoff" })).toEqual({ name: "fix-retry-backoff", path: "~/code/harbor.worktrees/fix-retry-backoff" });
    expect(placeOf(sample, { machine: "mbp", repo: "notes", branch: "" })).toEqual({ name: "notes", path: "~/notes" });
  });

  test("a new worktree is named by its own name, under the project's worktree directory", () => {
    const target = freshTarget(sample, harbor(), { name: "fix-login", mode: "new", branch: "fix-login", base: "main" });
    expect(placeOf(sample, target)).toEqual({ name: "fix-login", path: "~/.cove/worktrees/harbor/fix-login" });
    expect(isMain(sample, target)).toBe(false);
  });
});

describe("the new-worktree form", () => {
  test("the backend checks a name with the same pattern", () => {
    expect(WORKTREE_NAME_RE.source).toBe(OPS_NAME_RE.source);
  });

  test("it opens on a new branch named like the worktree, based on the target's branch in this project", () => {
    const here = freshFor(sample, harbor(), { machine: "mini", repo: "harbor", branch: "feat/export-csv" }, 0);
    expect(here.fresh).toEqual({ name: nameAt(0), mode: "new", branch: nameAt(0), base: "feat/export-csv" });
    expect(here.next).toBe(1);
    const elsewhere = freshFor(sample, harbor(), { machine: "mbp", repo: "lantern", branch: "main" }, 0);
    expect(elsewhere.fresh.base).toBe("main");
    expect(nameAt(0)).toMatch(WORKTREE_NAME_RE);
  });

  test("“Another” skips a name the project has", () => {
    const taken = { ...sample, worktrees: [...sample.worktrees, { machine: "mini", repo: "harbor", branch: "x", path: `~/.cove/worktrees/harbor/${nameAt(3)}` }] };
    expect(freshName(taken, harbor(), 3)).toEqual({ name: nameAt(4), next: 5 });
  });

  test("the App's names come from elsewhere (the hub's words), skipped the same way", () => {
    const words = ["amber-otter", "chore-deps", "calm-wren"];
    const names = (n: number) => words[n % words.length] ?? "";
    const opened = freshFor(sample, harbor(), { machine: "mini", repo: "harbor", branch: "main" }, 0, names);
    expect(opened).toEqual({ fresh: { name: "amber-otter", mode: "new", branch: "amber-otter", base: "main" }, next: 1 });
    expect(freshName(sample, harbor(), opened.next, names)).toEqual({ name: "calm-wren", next: 3 });
  });

  test("a bad or taken name, a branch that exists, a branch checked out elsewhere are each caught", () => {
    const p = harbor();
    expect(formCheck(sample, p, { name: "fix-login", mode: "new", branch: "fix-login", base: "main" })).toEqual({ name: null, branch: null });
    expect(formCheck(sample, p, { name: "Fix Login", mode: "new", branch: "fix-login", base: "main" }).name).toBe("invalid");
    expect(formCheck(sample, p, { name: "chore-deps", mode: "new", branch: "x", base: "main" }).name).toBe("taken");
    expect(formCheck(sample, p, { name: "a", mode: "new", branch: "release/2.4", base: "main" }).branch).toBe("exists");
    expect(formCheck(sample, p, { name: "a", mode: "new", branch: "bad..name", base: "main" }).branch).toBe("invalid");
    expect(formCheck(sample, p, { name: "a", mode: "checkout", branch: "chore/deps", base: "" }).branch).toBe("checked_out");
    expect(formCheck(sample, p, { name: "a", mode: "checkout", branch: "origin/feat/webhooks", base: "" }).branch).toBeNull();
  });

  test("checking out a remote branch lands on the local one of the same name, made with the session", () => {
    const target = freshTarget(sample, harbor(), { name: "webhooks", mode: "checkout", branch: "origin/feat/webhooks", base: "" });
    expect(target.branch).toBe("feat/webhooks");
    const made = withWorktree(sample, target);
    expect(made.worktrees.at(-1)).toEqual({ machine: "mini", repo: "harbor", branch: "feat/webhooks", path: "~/.cove/worktrees/harbor/webhooks" });
    const p = projectOf(made, { machine: "mini", repo: "harbor", branch: "main" });
    expect(p?.git?.branches).toContain("feat/webhooks");
    expect(p?.git?.remote).toEqual(["origin/release/2.3"]);
    expect(withWorktree(sample, { machine: "mini", repo: "harbor", branch: "main" })).toBe(sample);
  });
  test("checking out a local branch with a / in its name keeps the whole name", () => {
    const target = freshTarget(sample, harbor(), { name: "x", mode: "checkout", branch: "release/2.4", base: "" });
    expect(target.branch).toBe("release/2.4");
    expect(withWorktree(sample, target).worktrees.at(-1)?.branch).toBe("release/2.4");
  });
});

describe("importing a project", () => {
  test("one level of folders: git ones marked, imported ones marked, home has no parent", () => {
    const home = foldersAt(sample, "mbp", "~");
    expect(home.parent).toBeNull();
    expect(home.folders.find((f) => f.name === "notes")?.imported).toBe(true);
    const code = foldersAt(sample, "mbp", "~/code");
    expect(code.parent).toBe("~");
    expect(code.folders.map((f) => [f.name, f.git, f.imported])).toEqual([
      ["atlas", true, false],
      ["harbor", true, true],
      ["kvm", true, false],
      ["lantern", true, true],
      ["sketches", false, false],
    ]);
  });

  test("an imported repository comes last, at its main checkout, with a worktree directory under the root", () => {
    const { snap, target } = importProject(sample, "mbp", "~/code/atlas", true);
    expect(projectsOn(snap, "mbp").at(-1)?.name).toBe("atlas");
    expect(target).toEqual({ machine: "mbp", repo: "atlas", branch: "main", project: encodeURIComponent("~/code/atlas") });
    expect(projectOf(snap, target)?.git?.worktrees_dir).toBe("~/.cove/worktrees/atlas");
    const plain = importProject(sample, "mbp", "~/code/sketches", false);
    expect(plain.target).toEqual({ machine: "mbp", repo: "sketches", branch: "", project: encodeURIComponent("~/code/sketches") });
  });

  test("a second clone on main keeps its own sessions, targets and checkouts", () => {
    const { snap, target } = importProject(sample, "mini", "~/forks/harbor", true);
    const next = createSession(snap, { id: "clone", ...target, agent: "claude", title: "x" });
    const groups = buildTree(next).groups.filter((g) => g.machine.id === "mini" && g.repo === "harbor");
    expect(groups).toHaveLength(2);
    expect(groups.find((g) => g.project === target.project)?.branches.map((b) => b.sessions.map((s) => s.session.id))).toEqual([["clone"]]);
    expect(checkoutsOf(next, harbor())).toHaveLength(4);
    expect(placeOf(next, target).path).toBe("~/forks/harbor");
    const original = { machine: "mini", repo: "harbor", branch: "main" };
    expect(placeOf(next, original).path).toBe("~/code/harbor");
    expect(searchTargets(next, original, "main").map((r) => r.checked)).toEqual([true, false]);
    expect(searchTargets(next, target, "main").map((r) => r.checked)).toEqual([false, true]);
  });

  test("a plain directory's sessions sit right under the project, with no branch row", () => {
    const snap = createSession(sample, { id: "n1", machine: "mbp", repo: "notes", branch: "", agent: "claude", title: "x" });
    const rows = navRows(navigation(snap, emptyLayout()), { expanded: {}, archiveOpen: false, searching: false });
    const at = rows.findIndex((r) => r.kind === "group" && r.group.key === "mbp/notes");
    expect(rows[at + 1]?.kind).toBe("session");
    expect(rows.some((r) => r.kind === "branch" && r.group.key === "mbp/notes")).toBe(false);
  });

  test("Windows devices join worktrees, folders and imported projects with backslashes", () => {
    const winSnap: Snapshot = {
      ...sample,
      machines: [...sample.machines, { id: "win", platform: "windows", domain: "studio", name: "Windows PC" }],
      worktrees: [
        ...sample.worktrees,
        { id: "wt-w1", machine: "win", repo: "harbor", branch: "main", path: "~\\code\\harbor", main: true },
        { id: "wt-w2", machine: "win", repo: "harbor", branch: "fix/retry", path: "~\\.cove\\worktrees\\harbor\\fix-retry" },
      ],
      projects: [
        ...(sample.projects ?? []),
        { machine: "win", name: "harbor", path: "~\\code\\harbor", git: { worktrees_dir: "~\\.cove\\worktrees\\harbor", branches: ["main", "fix/retry"], remote: [] } },
      ],
      folders: [
        ...(sample.folders ?? []),
        { machine: "win", path: "~", folders: [{ name: "code" }] },
        {
          machine: "win",
          path: "~\\code",
          folders: [
            { name: "harbor", git: true },
            { name: "atlas", git: true },
          ],
        },
      ],
    };
    const project = projectOf(winSnap, { machine: "win", repo: "harbor", branch: "main" });
    if (!project) throw new Error("missing win project");
    expect(checkoutsOf(winSnap, project).map((c) => c.name)).toEqual(["harbor", "fix-retry"]);
    const fresh = freshTarget(winSnap, project, { name: "quiet-otter", mode: "new", branch: "quiet-otter", base: "main" });
    expect(placeOf(winSnap, fresh)).toEqual({ name: "quiet-otter", path: "~\\.cove\\worktrees\\harbor\\quiet-otter" });
    expect(withWorktree(winSnap, fresh).worktrees.at(-1)?.path).toBe("~\\.cove\\worktrees\\harbor\\quiet-otter");
    expect(foldersAt(winSnap, "win", "~")).toEqual({ path: "~", parent: null, folders: [{ name: "code", path: "~\\code", git: false, imported: false }] });
    expect(foldersAt(winSnap, "win", "~\\code")).toEqual({
      path: "~\\code",
      parent: "~",
      folders: [
        { name: "harbor", path: "~\\code\\harbor", git: true, imported: true },
        { name: "atlas", path: "~\\code\\atlas", git: true, imported: false },
      ],
    });
    const imported = importProject(winSnap, "win", "~\\code\\atlas", true);
    expect(projectOf(imported.snap, imported.target)?.git?.worktrees_dir).toBe("~\\.cove\\worktrees\\atlas");
  });
});
