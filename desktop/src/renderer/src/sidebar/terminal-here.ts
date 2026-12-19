import { agentIdOf } from "../../../shared/agents";
import { runDetached } from "../../../shared/detached";
import { placeFor } from "../data/create-ops";
import { createSessionOnHub } from "../data/create-web";
import { live } from "../data/live";
import { unscoped } from "../data/view";
import { startFrom } from "../new-from";
import type { NewFrom } from "../state";
import { useStore } from "../store";

type PlaceFrom = Extract<NewFrom, { kind: "branch" | "project" }>;

/**
 * “Open Terminal Here” on a repository or worktree (components §1): a terminal session in that checkout, opened on its
 * terminal face, as the new-session page makes one with Terminal chosen. When it cannot be made, that page opens there
 * with Terminal chosen and says why.
 */
export function openTerminalAt(from: PlaceFrom): void {
  const s = useStore.getState();
  const { target } = startFrom(s.snap, from, null);
  if (!live) {
    s.create({ ...target, agent: "shell" }, "");
    return;
  }
  const fallback = () => useStore.getState().newSession({ ...from, agent: "shell" });
  const key = unscoped(target.machine);
  const domain = key ? live.store.getState().domains[key.hub] : undefined;
  const workspaces = Object.values(domain?.data.workspaces ?? {});
  const platform = key ? domain?.data.devices[key.id]?.platform : undefined;
  const place = key ? placeFor(workspaces, key.id, target, platform) : null;
  if (!key || !place) return fallback();
  runDetached(
    "terminal.here",
    createSessionOnHub({ hubId: key.hub, device: key.id, agent: agentIdOf("shell"), form: "terminal", place }).then((outcome) => {
      if (!outcome.ok) fallback();
    }),
  );
}
