// A new worktree the way a node makes one (api.md §3.3): named, or two words picked by the request id; on a new
// branch named after it or another, or on an existing branch nobody has checked out.
import { isJsonObject } from "@agent-bridge/protocol";
import { type CoveWorkspace, checkoutOf, compareWorkspaceOrder, moveWorkspace, type NewWorktree, type Worktree, worktreeNameFor } from "@cove/backend/ops";

import { MockError, toJson } from "./protocol.js";
import { broadcastTopic, type HubListeners, type MockSessionRecord, type MockState, type MockWorkspace, nextId, nowIso, requireOnlineNode } from "./state.js";

function projectsOf(state: MockState, device: string) {
  return [...state.workspaces.values()].filter((ws) => ws.device === device).sort(compareWorkspaceOrder);
}

export function registerProject(state: MockState, listeners: HubListeners, device: string, path: string): MockWorkspace {
  const projects = projectsOf(state, device);
  const known = projects.find((ws) => ws.path === path);
  if (known) return known;
  const entry = state.fs.get(path);
  if (entry?.kind !== "dir") throw new MockError("not_found", "directory not found");
  const name = path.split("/").filter(Boolean).at(-1) ?? "workspace";
  const saved = entry.projects?.get(device);
  const trees = saved?.worktrees ?? (entry.branches ? [{ name, path, branch: entry.branches[0]?.name ?? "main", main: true }] : []);
  const ws: MockWorkspace = {
    kind: entry.branches ? "git" : "dir",
    name,
    path,
    ...(entry.branches && { repo: { name }, worktrees_dir: `/home/dev/.cove/worktrees/${name}` }),
    ...saved,
    id: nextId(state, "0190a8f7"),
    device,
    position: projects.length,
    worktrees: trees.map((tree) => ({ ...tree, id: nextId(state, "0190a8f5"), live_sessions: 0 })),
  };
  entry.projects?.delete(device);
  state.workspaces.set(ws.id, ws);
  listeners.onTopicChange("worktrees", undefined, state.topicLog.append({ upserts: [ws] }, "worktrees"));
  return ws;
}

export function changeProjects(state: MockState, listeners: HubListeners, op: "repo/remove" | "repo/move", id: string, before?: string): void {
  const ws = state.workspaces.get(id);
  if (!ws) throw new MockError("not_found", "workspace not found");
  requireOnlineNode(state, ws.device);
  const projects = projectsOf(state, ws.device);
  const removing = op === "repo/remove";
  const next = removing ? projects.filter((item) => item.id !== id) : moveWorkspace(projects, id, before);
  if (!next) throw new MockError("not_found", "anchor is not registered on this device");
  if (removing) {
    const sessions = [...state.sessions.values()].filter((s) => s.device === ws.device && (s.session.workspace?.id === id || ws.worktrees.some((tree) => tree.id === s.worktree?.id)));
    const open = sessions.filter((s) => !s.archived_at && !s.purpose).length;
    if (open) throw new MockError("repo_has_sessions", "project still has open sessions", { sessions: open });
    for (const session of sessions) session.project_path = ws.path;
    const entry = state.fs.get(ws.path) ?? { path: ws.path, kind: "dir", mtime: nowIso(state) };
    entry.projects ??= new Map();
    entry.projects.set(ws.device, ws);
    state.fs.set(ws.path, entry);
    state.workspaces.delete(id);
    for (const topic of state.topics.values()) {
      const repo = topic.repos?.find((r) => r.workspace === id && r.device === ws.device);
      if (!repo) continue;
      repo.removed = true;
      topic.version++;
      topic.updated_at = nowIso(state);
      broadcastTopic(state, listeners, topic);
    }
  }
  const upserts = next.flatMap((item, position) => (item.position === position ? [] : [{ ...item, position }]));
  if (!removing && upserts.length === 0) return;
  for (const item of upserts) state.workspaces.set(item.id, item);
  const change = state.topicLog.append({ ...(upserts.length && { upserts }), ...(removing && { removes: [id] }) }, "worktrees");
  listeners.onTopicChange("worktrees", undefined, change);
}

/** Keep local refs after their worktrees are removed. Remote refs with a local namesake stay hidden. */
export function branchesOf(state: MockState, ws: CoveWorkspace) {
  const refs = state.fs.get(ws.path)?.branches ?? [];
  const locals = new Map<string, { name: string; worktree?: string }>();
  for (const ref of refs) if (!ref.remote) locals.set(ref.name, { name: ref.name });
  for (const wt of ws.worktrees) if (wt.branch) locals.set(wt.branch, { name: wt.branch, worktree: wt.id });
  const remotes = refs.filter((r) => r.remote && !locals.has(r.name.slice(r.remote.length + 1)));
  const byName = (a: { name: string }, b: { name: string }) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  return [...[...locals.values()].sort(byName), ...remotes.sort(byName)];
}

export function rememberBranch(state: MockState, ws: CoveWorkspace, name: string): void {
  const entry = state.fs.get(ws.path) ?? { path: ws.path, kind: "dir" as const, mtime: new Date(state.now()).toISOString() };
  entry.branches ??= [];
  if (!entry.branches.some((ref) => ref.name === name)) entry.branches.push({ name });
  state.fs.set(ws.path, entry);
}

export function makeWorktree(state: MockState, ws: CoveWorkspace, wanted: Omit<NewWorktree, "workspace">, requestId: string, liveSessions: number): Worktree {
  if (ws.kind !== "git" || ws.worktrees_dir === undefined) throw new MockError("not_a_repo", "not a git repository");
  const name = wanted.name ?? worktreeNameFor(requestId);
  const path = `${ws.worktrees_dir}/${name}`;
  // In the node's order: the directory, then the branch.
  if (ws.worktrees.some((x) => x.path === path || x.name === name)) throw new MockError("file_exists", `${path} already exists`);
  const picked = wanted.branch ?? {};
  const refs = branchesOf(state, ws);
  let branch = "existing" in picked ? picked.existing : (picked.new ?? name);
  const existing = refs.find((ref) => ref.name === branch);
  if ("existing" in picked) {
    const holder = ws.worktrees.find((tree) => tree.branch === branch);
    if (holder) throw new MockError("branch_checked_out", `branch ${branch} is checked out`, { worktree: toJson(holder) });
    const remote = state.fs.get(ws.path)?.branches?.find((ref) => ref.remote && ref.name === branch);
    if (!existing && !remote) throw new MockError("not_found", `no branch ${branch}`);
    if (remote?.remote) {
      branch = branch.slice(remote.remote.length + 1);
      if (refs.some((ref) => ref.name === branch)) throw new MockError("branch_exists", `branch ${branch} exists`, { branch });
    }
  } else {
    if (existing && !("remote" in existing)) throw new MockError("branch_exists", `branch ${branch} exists`, { branch });
    if (picked.base && !refs.some((ref) => ref.name === picked.base)) throw new MockError("not_found", `no base ${picked.base}`);
  }
  rememberBranch(state, ws, branch);
  const worktree: Worktree = { id: nextId(state, "0190a8f5"), name, path, branch, main: false, live_sessions: liveSessions };
  ws.worktrees.push(worktree);
  return worktree;
}

/** Inspect the same branch and path that were recorded when the session opened. */
export function archivePlace(state: MockState, rec: MockSessionRecord) {
  const original = rec.worktree;
  const path = rec.project_path;
  const ws =
    state.workspaces.get(rec.session.workspace?.id ?? "") ??
    (path === undefined ? undefined : (projectsOf(state, rec.device).find((item) => item.path === path) ?? state.fs.get(path)?.projects?.get(rec.device)));
  const current = ws?.worktrees.find((tree) => tree.id === original?.id || (path !== undefined && tree.path === original?.path));
  const branch = original?.branch;
  const ready = !original || current !== undefined;
  const checkout = !rec.branch_gone && ws && branch && branchesOf(state, ws).some((ref) => ref.name === branch && !("remote" in ref) && !("worktree" in ref));
  return { ws, current, original, needs: ready ? "ready" : checkout ? "checkout" : "location" };
}

export function restoreArchive(state: MockState, listeners: HubListeners, rec: MockSessionRecord, location: unknown): void {
  const { original, current, ws, needs } = archivePlace(state, rec);
  if (!original && !rec.project_path) return;
  if (needs === "location" && location === undefined) throw new MockError("location_required", "choose a checkout", { branch: original?.branch ?? "" });
  if (!ws) throw new MockError("not_resumable", "project is missing");
  let tree = current ?? (original && ws.worktrees.find((tree) => tree.main));
  if (original && !current && location !== "main") {
    if (ws.worktrees.some((tree) => tree.path === original.path)) throw new MockError("file_exists", "original directory is occupied");
    if (!original.branch) throw new MockError("not_resumable", "checkout has no branch");
    if (ws.worktrees.some((tree) => tree.branch === original.branch)) throw new MockError("branch_exists", "branch is in use", { branch: original.branch });
    tree = { ...original, ...(rec.project_path && { id: nextId(state, "0190a8f5") }), name: original.path.split("/").at(-1)!, main: false, live_sessions: 0 };
    ws.worktrees.push(tree);
    rememberBranch(state, ws, original.branch);
  }
  if (original && !tree) throw new MockError("not_resumable", "main checkout missing");
  const project = rec.project_path ? registerProject(state, listeners, rec.device, rec.project_path) : ws;
  if (project !== ws) tree = project.worktrees.find((wt) => wt.path === tree?.path);
  delete rec.project_path;
  if (rec.session.workspace) rec.session.workspace.id = project.id;
  const stamp = rec.session.ext?._cove;
  if (isJsonObject(stamp)) {
    stamp.checkout = toJson(checkoutOf(project.id, project.path, tree));
    if (tree) stamp.worktree = tree.id;
  }
  if (!tree) return;
  rec.worktree = { id: tree.id, path: tree.path, ...(tree.branch ? { branch: tree.branch } : {}) };
  if (rec.session.workspace) rec.session.workspace = { ...rec.session.workspace, branch: tree.branch, worktree: { id: tree.id, name: tree.name, primary: tree.main } };
}
