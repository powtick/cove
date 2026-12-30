// The sample has no device to rediscover the checkouts from. Remember them outside the imported list.
import { groupRowKey, type Project, type RemovedProject, type Snapshot, type Topic } from "./shared";

function membership(topics: Topic[], project: Project, removed: boolean) {
  return topics.map((t) => {
    if (!t.repos) return t;
    const item = t.repos.find((r) => r.device === project.machine && r.workspace === (project.id ?? project.name));
    if (!item) return t;
    return { ...t, version: t.version + 1, repos: t.repos.map((r) => (r === item ? { ...r, removed } : r)) };
  });
}

export function unregister(snap: Snapshot, project: Project): Snapshot {
  const key = groupRowKey(project);
  const saved = { project, worktrees: snap.worktrees.filter((w) => groupRowKey(w) === key) };
  return {
    ...snap,
    ...(snap.topics && { topics: membership(snap.topics, project, true) }),
    projects: (snap.projects ?? []).filter((p) => groupRowKey(p) !== key),
    worktrees: snap.worktrees.filter((w) => groupRowKey(w) !== key),
    removedProjects: [...(snap.removedProjects ?? []), saved],
  };
}

function register(snap: Snapshot, saved: RemovedProject): Snapshot {
  return {
    ...snap,
    ...(snap.topics && { topics: membership(snap.topics, saved.project, false) }),
    projects: [...(snap.projects ?? []), saved.project],
    worktrees: [...snap.worktrees, ...saved.worktrees],
    removedProjects: snap.removedProjects?.filter((r) => r !== saved) ?? [],
  };
}

export function reimport(snap: Snapshot, machine: string, path: string) {
  const saved = snap.removedProjects?.find((r) => r.project.machine === machine && r.project.path === path);
  return saved ? { snap: register(snap, saved), project: saved.project } : undefined;
}

export function registerForRestore(snap: Snapshot, id: string) {
  const archived = snap.archived.find((a) => a.id === id);
  const saved = archived && snap.removedProjects?.find((r) => groupRowKey(r.project) === groupRowKey(archived));
  return saved ? register(snap, saved) : snap;
}
