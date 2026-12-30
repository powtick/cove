// @ts-check
/**
 * Where a new session goes (components §11 “New session”): the projects imported on a device, a project's checkouts and
 * branches, the target the new-session page starts from and how it is written, the new-worktree form and importing a
 * project. The desktop renderer reads these samples. The App uses the hub's workspace list (`CoveWorkspace`),
 * `repo/branches` and `fs/browse`. Pure: a new worktree's name comes from a counter the caller keeps, nothing reads
 * the clock.
 */

import { attentionOf, branchKey, buildTree, connectionOf } from "./attention.js";
import { displayNameFor, isWindowsPlatform, joinPathFor, parentPathFor, sameNameFor, samePathFor } from "./path-forms.js";

/** @typedef {import("./attention.js").Snapshot} Snapshot */
/** @typedef {import("./attention.js").Agent} Agent */

/**
 * A project imported on a device: a git repository (`git` set) or a plain directory. A device lists its projects in its
 * own order (import order until moved). `worktrees_dir`: where its new worktrees
 * go (`<the device's worktree root>/<its directory>`); `branches`: its local branches; `remote`: remote ones as
 * `<remote>/<branch>`, those with a local branch of the same name left out. `id`: a hub's project id, the project's
 * identity on its device (two may share a name); only unique sample names can serve as their own id.
 * @typedef {{ machine: string, name: string, path: string, id?: string, git?: { worktrees_dir: string, branches: string[], remote: string[] } }} Project
 */

/**
 * A worktree the session makes as it starts (made with the session; nothing is left when starting fails). `new`: a new
 * branch `branch` from `base`; `checkout`: the existing `branch`, a remote one getting a local branch of the same name.
 * @typedef {{ name: string, mode: "new" | "checkout", branch: string, base: string }} Fresh
 */

/**
 * Where a new session goes: a project's checkout, by its branch ("" in a plain directory); with `fresh`, the worktree
 * it makes, `branch` being the local branch that worktree will have. `repo` "": nowhere yet (no projects on the device).
 * `repo` is the project's name as shown; `project` its id where it has one, which is what names it.
 * @typedef {{ machine: string, repo: string, branch: string, project?: string, fresh?: Fresh }} Target
 */

/** @typedef {{ name: string, branch: string, path: string, main: boolean, running: boolean }} Checkout */
/** @typedef {{ name: string, remote: boolean, in: string | null }} Branch */
/** @typedef {{ name: string, path: string, git: boolean, imported: boolean }} Folder */

/** The order a device's first installed agent is taken in (the Agent column of the defaults table in components §11). */
export const AGENT_ORDER = /** @type {const} */ (["claude", "codex", "agy"]);

/** What a worktree's name must match; the same as the backend's `WORKTREE_NAME_RE` (desktop/test/targets.test.ts). */
export const WORKTREE_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

/** A device's worktree root when it has not set one: an imported repository's worktrees go under it. */
const WORKTREE_ROOT = "~/.cove/worktrees";

/** Where a browse starts on a device: its home. */
export const HOME = "~";

const WORDS_A = ["quiet", "amber", "brave", "misty", "swift", "calm", "lucky", "gentle"];
const WORDS_B = ["otter", "heron", "fox", "pine", "wren", "lynx", "maple", "comet"];

/** @param {Snapshot} snap @param {string} machine */
const platformOf = (snap, machine) => snap.machines.find((m) => m.id === machine)?.platform;

/** The local branch a remote one checks out as: `origin/feat/x` → `feat/x`. @param {string} branch */
const localBranch = (branch) => branch.slice(branch.indexOf("/") + 1);

/**
 * @param {Snapshot} snap
 * @param {string} machine
 * @returns {Project[]}
 */
export function projectsOn(snap, machine) {
  return (snap.projects ?? []).filter((p) => p.machine === machine);
}

/**
 * Whether a place (a target, a checkout, a session) is in a project: by the project's id where it has one, else by name.
 * @param {Project} project
 * @param {{ machine: string, repo: string, project?: string }} place
 */
export function inProject(project, place) {
  return place.machine === project.machine && (project.id !== undefined ? place.project === project.id : place.project === undefined && place.repo === project.name);
}

/**
 * The exact id takes precedence, including the sample projects identified by name.
 * A place with no id can name a hub project only when the name is unambiguous.
 * @param {Snapshot} snap
 * @param {Target} target
 */
export function projectOf(snap, target) {
  const exact = snap.projects?.find((p) => inProject(p, target));
  if (exact || target.project !== undefined) return exact ?? null;
  const named = projectsOn(snap, target.machine).filter((p) => p.name === target.repo);
  return named.length === 1 ? (named[0] ?? null) : null;
}

/**
 * A project's checkout as a target, by its branch ("" for a plain directory).
 * @param {Project} project
 * @param {string} branch
 * @returns {Target}
 */
export function checkoutTarget(project, branch) {
  return { machine: project.machine, repo: project.name, branch, ...(project.id !== undefined ? { project: project.id } : {}) };
}

/**
 * Where a checkout or a session is, as a target.
 * @param {{ machine: string, repo: string, branch: string, project?: string }} at
 * @returns {Target}
 */
const targetAt = (at) => ({ machine: at.machine, repo: at.repo, branch: at.branch, ...(at.project !== undefined ? { project: at.project } : {}) });

/**
 * A git project's checkouts: the main one, then its worktrees as the device lists them. `name`: the project's for the
 * main one, the directory's for the others; `running`: a session in it is working.
 * @param {Snapshot} snap
 * @param {Project} project
 * @returns {Checkout[]}
 */
export function checkoutsOf(snap, project) {
  if (!project.git) return [];
  const own = snap.worktrees.filter((w) => inProject(project, w));
  /** @param {string} branch */
  const running = (branch) => snap.sessions.some((s) => inProject(project, s) && s.branch === branch && attentionOf(s) === "working");
  const platform = platformOf(snap, project.machine);
  const list = own.map((w) => ({ name: w.main ? project.name : displayNameFor(platform, w.path), branch: w.branch, path: w.path, main: !!w.main, running: running(w.branch) }));
  return [...list.filter((c) => c.main), ...list.filter((c) => !c.main)];
}

/**
 * A git project's branches for the new-worktree form: local ones, then remote ones. `in`: the checkout it is checked
 * out in, by name (the main checkout counts as the project).
 * @param {Snapshot} snap
 * @param {Project} project
 * @returns {Branch[]}
 */
export function branchesOf(snap, project) {
  if (!project.git) return [];
  const outs = checkoutsOf(snap, project);
  const local = project.git.branches.map((name) => ({ name, remote: false, in: outs.find((c) => c.branch === name)?.name ?? null }));
  return [...local, ...project.git.remote.map((name) => ({ name, remote: true, in: null }))];
}

/**
 * A project's main checkout as a target; a plain directory has no branch.
 * @param {Snapshot} snap
 * @param {Project} project
 * @returns {Target}
 */
export function mainTarget(snap, project) {
  const main = checkoutsOf(snap, project).find((c) => c.main);
  return checkoutTarget(project, main?.branch ?? "");
}

/**
 * Where a device starts (decision 19): its first project's main checkout; nowhere when it has no projects.
 * @param {Snapshot} snap
 * @param {string} machine
 * @returns {Target}
 */
export function deviceTarget(snap, machine) {
  const first = projectsOn(snap, machine)[0];
  return first ? mainTarget(snap, first) : { machine, repo: "", branch: "" };
}

/**
 * The agent a device starts with (decision 19): its first installed one in `AGENT_ORDER`.
 * @param {readonly string[]} installed
 * @returns {Agent}
 */
export function firstAgent(installed) {
  return AGENT_ORDER.find((a) => installed.includes(a)) ?? "claude";
}

/**
 * Where a new session starts with no session to start from (the “No sessions” row of the defaults table in
 * components §11): the first device of the domain that is online (else its first device), at its first project's
 * main checkout.
 * @param {Snapshot} snap
 * @param {string | null} domain  null = every domain
 * @returns {Target}
 */
export function firstTarget(snap, domain) {
  const machines = snap.machines.filter((m) => domain === null || m.domain === domain);
  const m = machines.find((x) => connectionOf(snap, x.id) === "online") ?? machines[0];
  return m ? deviceTarget(snap, m.id) : { machine: "", repo: "", branch: "" };
}

/**
 * Where the new-session page starts (the defaults table in components §11): the branch it was started from; else the
 * session last looked at, or the one at the top of the list; else the first device's first project. A device out of
 * reach stays: nothing switches by itself.
 * @param {Snapshot} snap  the domain on screen
 * @param {string | null} branch  the result of `branchKey(place)`
 * @param {string | null} last  the id of the session last looked at
 * @returns {Target}
 */
export function startTarget(snap, branch, last) {
  const wt = branch ? snap.worktrees.find((w) => branchKey(w) === branch) : undefined;
  if (wt) return targetAt(wt);
  const top = buildTree(snap).groups.find((g) => g.branches.length)?.branches[0]?.lead?.session.id;
  const s = snap.sessions.find((x) => x.id === last) ?? snap.sessions.find((x) => x.id === top);
  if (s) return s.home_topic ? deviceTarget(snap, s.machine) : targetAt(s);
  return firstTarget(snap, null);
}

/**
 * Whether a target is a project's main checkout (or a plain directory): the target row writes no branch for it.
 * @param {Snapshot} snap
 * @param {Target} target
 */
export function isMain(snap, target) {
  if (target.fresh) return false;
  if (target.branch === "") return true;
  const project = projectOf(snap, target);
  return !!project && checkoutsOf(snap, project).some((c) => c.main && c.branch === target.branch);
}

/**
 * What the middle sentence names and the path its bubble shows (§11): a main checkout or a plain directory by the
 * project's name, another worktree by its directory's name, a new worktree by its name and where it will be made.
 * @param {Snapshot} snap
 * @param {Target} target
 * @returns {{ name: string, path: string }}
 */
export function placeOf(snap, target) {
  const project = projectOf(snap, target);
  const platform = platformOf(snap, target.machine);
  if (target.fresh) return { name: target.fresh.name, path: joinPathFor(platform, project?.git?.worktrees_dir ?? "", target.fresh.name) };
  if (target.branch === "") return { name: target.repo, path: project?.path ?? "" };
  const w = project && snap.worktrees.find((x) => inProject(project, x) && x.branch === target.branch);
  return { name: !w || w.main ? target.repo : displayNameFor(platform, w.path), path: w?.path ?? "" };
}

/**
 * A readable two-word name (decision 6): the n-th from a fixed list, so a walkthrough repeats.
 * @param {number} n
 */
export function nameAt(n) {
  return `${WORDS_A[n % WORDS_A.length]}-${WORDS_B[(n * 3 + Math.floor(n / WORDS_A.length)) % WORDS_B.length]}`;
}

/**
 * Whether a name is already a worktree of the project or a branch of it.
 * @param {Snapshot} snap
 * @param {Project} project
 * @param {string} name
 */
function nameTaken(snap, project, name) {
  const platform = platformOf(snap, project.machine);
  return checkoutsOf(snap, project).some((c) => !c.main && sameNameFor(platform, c.name, name)) || (project.git?.branches.includes(name) ?? false);
}

/**
 * What the new-worktree form opens with (decision 6, 13): a new branch, named like the worktree (a fresh two-word name
 * from the n-th on that the project does not have yet), based on the target's branch when the target is in this
 * project, else on its main checkout's. `next`: the counter after the name taken. `names`: where the n-th name comes
 * from (the sample's list; the App's from the hub's words).
 * @param {Snapshot} snap
 * @param {Project} project
 * @param {Target} target
 * @param {number} n
 * @param {(n: number) => string} [names]
 * @returns {{ fresh: Fresh, next: number }}
 */
export function freshFor(snap, project, target, n, names = nameAt) {
  const { name, next } = freshName(snap, project, n, names);
  const here = inProject(project, target) && !target.fresh;
  const base = here ? target.branch : mainTarget(snap, project).branch;
  return { fresh: { name, mode: "new", branch: name, base }, next };
}

/**
 * The next name from the n-th on the project does not have yet (「换一个」).
 * @param {Snapshot} snap
 * @param {Project} project
 * @param {number} n
 * @param {(n: number) => string} [names]
 * @returns {{ name: string, next: number }}
 */
export function freshName(snap, project, n, names = nameAt) {
  let i = n;
  while (nameTaken(snap, project, names(i))) i += 1;
  return { name: names(i), next: i + 1 };
}

/**
 * What is wrong with the new-worktree form, per field; null where it is fine. The name must be a worktree name the
 * project does not have; a new branch must be a branch name it does not have; a branch to check out must not be checked
 * out already.
 * @param {Snapshot} snap
 * @param {Project} project
 * @param {Fresh} fresh
 * @returns {{ name: "invalid" | "taken" | null, branch: "invalid" | "exists" | "checked_out" | null }}
 */
export function formCheck(snap, project, fresh) {
  const platform = platformOf(snap, project.machine);
  const name = !WORKTREE_NAME_RE.test(fresh.name) ? "invalid" : checkoutsOf(snap, project).some((c) => !c.main && sameNameFor(platform, c.name, fresh.name)) ? "taken" : null;
  if (fresh.mode === "checkout") {
    const b = branchesOf(snap, project).find((x) => x.name === fresh.branch);
    return { name, branch: !b ? "invalid" : b.in !== null ? "checked_out" : null };
  }
  const valid = /^[\w.-]+(\/[\w.-]+)*$/.test(fresh.branch) && !fresh.branch.includes("..") && !fresh.branch.startsWith("-");
  return { name, branch: !valid ? "invalid" : project.git?.branches.includes(fresh.branch) ? "exists" : null };
}

/**
 * One reason at the first offending field (components §11). Checking out a branch uses a menu with busy entries disabled.
 * @param {import("../strings/format.js").Translate} t
 * @param {ReturnType<typeof formCheck>} bad
 * @param {Fresh} fresh
 * @returns {{ field: "name" | "branch", message: string } | null}
 */
export function formError(t, bad, fresh) {
  if (bad.name === "invalid") return { field: "name", message: t("newSession.invalidName") };
  if (bad.name === "taken") return { field: "name", message: t("newSession.worktreeTaken", { name: fresh.name }) };
  if (fresh.mode === "new" && bad.branch) {
    return { field: "branch", message: bad.branch === "invalid" ? t("newSession.invalidName") : t("newSession.branchTaken", { name: fresh.branch }) };
  }
  return null;
}

/**
 * A new worktree as a target (the form's 「完成」): the branch the worktree will have. A remote branch checks out as
 * its local name; a local one keeps its own, `/` and all (`release/2.4`).
 * @param {Snapshot} snap
 * @param {Project} project
 * @param {Fresh} fresh
 * @returns {Target}
 */
export function freshTarget(snap, project, fresh) {
  const remote = fresh.mode === "checkout" && branchesOf(snap, project).some((b) => b.remote && b.name === fresh.branch);
  return { ...checkoutTarget(project, remote ? localBranch(fresh.branch) : fresh.branch), fresh };
}

/**
 * The snapshot once a target's new worktree exists (made as the session starts): the worktree at
 * `<worktrees_dir>/<name>`, and its branch among the local ones.
 * @param {Snapshot} snap
 * @param {Target} target
 * @returns {Snapshot}
 */
export function withWorktree(snap, target) {
  const project = projectOf(snap, target);
  if (!target.fresh || !project?.git) return snap;
  const git = project.git;
  const branches = git.branches.includes(target.branch) ? git.branches : [...git.branches, target.branch];
  const remote = git.remote.filter((r) => localBranch(r) !== target.branch);
  const projects = (snap.projects ?? []).map((p) => (p === project ? { ...p, git: { ...git, branches, remote } } : p));
  const worktree = { ...targetAt(target), path: joinPathFor(platformOf(snap, target.machine), git.worktrees_dir, target.fresh.name) };
  return { ...snap, projects, worktrees: [...snap.worktrees, worktree] };
}

/**
 * One level of a device's folders for 「导入项目…」 (decision 2): the sub-folders of `path`, git repositories marked,
 * the ones already imported marked too. Windows can also list available drives at home.
 * @param {Snapshot} snap
 * @param {string} machine
 * @param {string} path
 * @returns {{ path: string, parent: string | null, folders: Folder[], drives?: { path: string, imported: boolean }[] }}
 */
export function foldersAt(snap, machine, path) {
  const platform = platformOf(snap, machine);
  const windows = isWindowsPlatform(platform);
  /** @param {string} a @param {string} b */
  const equal = (a, b) => (windows ? a.replace(/\//g, "\\").toLowerCase() === b.replace(/\//g, "\\").toLowerCase() : samePathFor(platform, a, b));
  const level = (snap.folders ?? []).find((f) => f.machine === machine && equal(f.path, path));
  const imported = projectsOn(snap, machine).map((p) => p.path);
  const folders = (level?.folders ?? []).map((f) => {
    const at = joinPathFor(platform, path, f.name);
    return { name: f.name, path: at, git: !!f.git, imported: imported.some((p) => equal(p, at)) };
  });
  const drives = level?.drives?.map((root) => ({ path: root, imported: imported.some((p) => equal(p, root)) }));
  return { path, parent: path === HOME ? null : parentPathFor(platform, path), folders, ...(drives ? { drives } : {}) };
}

/**
 * Imports a folder as a project, last in the device's list: a git repository with its main checkout (branch `main`),
 * new worktrees under the device's worktree root; any other folder as a plain directory.
 * @param {Snapshot} snap
 * @param {string} machine
 * @param {string} path
 * @param {boolean} git
 * @returns {{ snap: Snapshot, target: Target }}
 */
export function importProject(snap, machine, path, git) {
  const platform = platformOf(snap, machine);
  const name = displayNameFor(platform, path);
  const identity = { machine, name, path, id: encodeURIComponent(path) };
  /** @type {Project} */
  const project = git ? { ...identity, git: { worktrees_dir: joinPathFor(platform, WORKTREE_ROOT, name), branches: ["main"], remote: [] } } : identity;
  const worktrees = git ? [...snap.worktrees, { ...checkoutTarget(project, "main"), path, main: true }] : snap.worktrees;
  const next = { ...snap, projects: [...(snap.projects ?? []), project], worktrees };
  return { snap: next, target: mainTarget(next, project) };
}

/**
 * A project hit includes all its checkouts. A name or branch hit includes just that checkout.
 * Keep the real target (including project id) separate from the label shared by the two pickers.
 * @param {Snapshot} snap
 * @param {Target} current
 * @param {string} query
 */
export function searchTargets(snap, current, query) {
  const needle = query.toLowerCase();
  /** @param {string} value */
  const hit = (value) => value.toLowerCase().includes(needle);
  const matches = [];
  for (const p of projectsOn(snap, current.machine)) {
    const all = hit(p.name);
    const here = !current.fresh && inProject(p, current);
    if (!p.git && all) matches.push({ target: checkoutTarget(p, ""), label: p.name, detail: "", checked: here, running: false });
    for (const c of checkoutsOf(snap, p)) {
      if (!all && !hit(c.name) && !hit(c.branch)) continue;
      matches.push({
        target: checkoutTarget(p, c.branch),
        label: `${p.name} · ${c.main ? c.branch : c.name}`,
        detail: c.main ? "" : c.branch,
        checked: here && current.branch === c.branch,
        running: c.running,
      });
    }
  }
  return matches;
}
