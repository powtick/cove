import { create } from "zustand";
import type { UpdateFailure, UpdateState } from "../../../shared/bridge";

export { updatePercent } from "../../../shared/bridge";

const INITIAL: UpdateState = { kind: "none", required: false };

/** Window-wide client update state pushed by the main process (or the browser preview updater). */
export const useAppUpdateStore = create<{ state: UpdateState }>(() => ({ state: INITIAL }));

export function useAppUpdate(): UpdateState {
  return useAppUpdateStore((s) => s.state);
}

/** Whether an update action can be offered right now (this build can update and has an active state). */
export function hasAppUpdate(state: UpdateState): boolean {
  return state.kind !== "none";
}

/** The Settings entry (rail avatar) lights amber only when a domain requires an update and this build can apply it. */
export function needsUpdateEntryDot(state: UpdateState): boolean {
  return state.required && hasAppUpdate(state);
}

/** String key for the one plain failure reason shown below the version. */
export function updateFailureKey(reason: UpdateFailure): string {
  switch (reason) {
    case "move_to_applications":
      return "settings.update.moveToApplications";
    case "download":
      return "settings.update.failedDownload";
    case "integrity":
      return "settings.update.failedIntegrity";
    case "prepare":
      return "settings.update.failedPrepare";
    case "install":
      return "settings.update.failedInstall";
  }
}
