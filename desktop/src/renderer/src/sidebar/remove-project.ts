import { runDetached } from "../../../shared/detached";
import { CoveError } from "../data/link";
import { removeProject } from "../data/lists-ops";
import { live } from "../data/live";
import { unregister } from "../sample-projects";
import { connectionOf, groupRowKey, type Project, type Snapshot, type Translate } from "../shared";
import type { RemovalFailure } from "../state";
import { useStore } from "../store";
import { useConfirm } from "../ui/Confirm";

function blocked(snap: Snapshot, project: Project): RemovalFailure | null {
  if (connectionOf(snap, project.machine) !== "online") return { code: "host_unreachable" };
  const key = groupRowKey(project);
  const sessions = snap.sessions.filter((s) => groupRowKey(s) === key).length;
  return sessions ? { code: "repo_has_sessions", sessions } : null;
}

export function canRemoveProject(snap: Snapshot, key: string) {
  const project = snap.projects?.find((p) => groupRowKey(p) === key);
  return !!project && !blocked(snap, project);
}

function update(key: string, result?: RemovalFailure | "pending") {
  useStore.setState((s) => {
    const removals = { ...s.removals };
    if (result && s.snap.projects?.some((p) => groupRowKey(p) === key)) removals[key] = result;
    else delete removals[key];
    return { removals };
  });
}

export function dismissRemovalError(key: string) {
  update(key);
}

async function unregisterProject(key: string) {
  const { snap, log, removals } = useStore.getState();
  const project = snap.projects?.find((p) => groupRowKey(p) === key);
  if (!project || removals[key] === "pending") return;
  // While the confirmation was open another client could have started a session or the device gone offline.
  const problem = blocked(snap, project);
  if (problem) return update(key, problem);
  if (!live) {
    update(key);
    useStore.setState({
      snap: unregister(snap, project),
      log: [...log, { action: "remove_project", machine: project.machine, workspace: project.id ?? project.name }],
    });
    return;
  }
  if (!project.id) return;
  update(key, "pending");
  try {
    // Keep the action disabled until worktrees removes the row, even when the reply arrives first.
    await removeProject(live, project.machine, project.id);
  } catch (error) {
    const code = error instanceof CoveError ? error.name : "unknown";
    const sessions = error instanceof CoveError && error.data.sessions;
    update(key, typeof sessions === "number" ? { code, sessions } : { code });
  }
}

export function askRemoveProject(t: Translate, key: string) {
  const project = useStore.getState().snap.projects?.find((p) => groupRowKey(p) === key);
  if (!project) return;
  useConfirm.getState().open({
    title: t("menu.removeProjectAsk", { name: project.name }),
    body: t("menu.removeProjectBody"),
    action: t("menu.removeProjectConfirm"),
    run: () => {
      runDetached("repo.remove", unregisterProject(key));
    },
  });
}
