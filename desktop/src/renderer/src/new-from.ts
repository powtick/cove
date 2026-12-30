import { type Agent, branchKey, checkoutsOf, deviceTarget, groupKey, mainTarget, projectOf, projectsOn, type Snapshot, startTarget, type Target } from "./shared";
import type { NewFrom } from "./state";

const sessionOf = (snap: Snapshot, id: string) => snap.sessions.find((s) => s.id === id) ?? snap.archived.find((s) => s.id === id);

/**
 * Where a new session from a place starts (components §11 “Defaults”), in the samples and on a hub alike (a hub's snapshot
 * lists its projects too): a branch row's worktree; a project row's main checkout on that row's device; a session's
 * place, with its agent (“New Session Here”), the project's main checkout when that worktree is gone; with no place, the session last looked at (`last`), else the top of the list,
 * else the first online device's first project. A device out of reach stays the one. A project row's project not listed
 * yet (a hub's projects still arriving) is still that row's: its main checkout is known once the project is.
 */
export function startFrom(snap: Snapshot, from: NewFrom | null, last: string | null): { target: Target; agent?: Agent } {
  if (from?.kind === "session") {
    const s = sessionOf(snap, from.id);
    if (s?.home_topic) return { target: deviceTarget(snap, s.machine), agent: s.agent };
    if (s) {
      const target = { machine: s.machine, repo: s.repo, branch: s.branch, ...(s.project !== undefined ? { project: s.project } : {}) };
      const project = projectOf(snap, target);
      return { target: project && !placed(snap, target) ? mainTarget(snap, project) : target, agent: s.agent };
    }
  }
  const agent = from && from.kind !== "session" && from.agent ? { agent: from.agent } : {};
  if (from?.kind === "project") {
    const target = { machine: from.machine, repo: from.repo, branch: "", ...(from.project ? { project: from.project } : {}) };
    const project = projectOf(snap, target);
    return { target: project ? mainTarget(snap, project) : target, ...agent };
  }
  return { target: startTarget(snap, from?.kind === "branch" ? from.key : null, last), ...agent };
}

/**
 * Whether a target is somewhere the snapshot has: its device, and its project and checkout (a new worktree: its git
 * project); nowhere ("") only on a device with no projects.
 */
export function placed(snap: Snapshot, target: Target): boolean {
  if (!snap.machines.some((m) => m.id === target.machine)) return false;
  if (target.repo === "") return projectsOn(snap, target.machine).length === 0;
  const project = projectOf(snap, target);
  if (!project) return false;
  if (target.fresh) return project.git !== undefined;
  return project.git ? checkoutsOf(snap, project).some((c) => c.branch === target.branch) : target.branch === "";
}

/**
 * Whether where the page starts can stay as it is: it is somewhere the snapshot has, and the session or branch it was
 * taken from is there too. Until then a hub's data is still arriving (its devices, projects and sessions come one after
 * another) and the start is taken again.
 */
export function settled(snap: Snapshot, from: NewFrom | null, last: string | null, target: Target): boolean {
  const session = from?.kind === "session" ? from.id : from ? null : last;
  if (session !== null && !sessionOf(snap, session)) return false;
  if (from?.kind === "branch" && !snap.worktrees.some((w) => branchKey(w) === from.key)) return false;
  return placed(snap, target);
}

/** The domain a new session from a place starts in (the window then works in it); null from “New Session” with no repository picked. */
export function domainFrom(snap: Snapshot, from: NewFrom | null): string | null {
  if (!from) return null;
  const { target } = startFrom(snap, from, null);
  return snap.machines.find((m) => m.id === target.machine)?.domain ?? null;
}

/** “New Session” while the session list is about one repository (`groupKey`) starts there; null with none picked. */
export function fromRepo(snap: Snapshot, key: string | null): NewFrom | null {
  if (key === null) return null;
  const project = snap.projects?.find((p) => groupKey(p) === key);
  return project ? { kind: "project", machine: project.machine, repo: project.name, project: project.id } : null;
}

/** The session last looked at, from the store's cursor (`s:<id>`). */
export const lastLooked = (cursor: string | null): string | null => (cursor?.startsWith("s:") ? cursor.slice(2) : null);

/** The branch a new session from a place starts at (`branchKey(place)`), as the action log records it. */
export function entryBranch(snap: Snapshot, from: NewFrom | null): string | null {
  if (!from) return null;
  const { target } = startFrom(snap, from, null);
  return target.machine ? branchKey(target) : null;
}

type Nodes = Readonly<Record<string, unknown>>;
type NodeAgents = { agents: readonly { agent: string; installed?: boolean }[] };

/**
 * The agents a device has installed, as its node reports them (the settings' `machines`: a hub lists every agent it
 * found, `installed` false for the rest; so does the sample where the device module offers an install, build-01's
 * Antigravity); null when nothing is known of the device.
 */
export function installedOn(machines: Nodes, machine: string): readonly Agent[] | null {
  const node = machines[machine] as NodeAgents | undefined;
  return node ? node.agents.filter((a) => a.installed !== false).map((a) => a.agent as Agent) : null;
}
