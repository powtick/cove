import type { NotifyPrefs } from "../../../ops/push.js";
import type { PushBody, PushKind, PushLocation } from "../../../shared/schemas/push.js";

export interface Notice extends PushLocation {
  key: string;
  id: string;
  kind: PushKind;
  revision: number;
  closed: boolean;
  event_at: string;
  interaction_kind?: string | undefined;
  preview?: string | undefined;
  /** What a permission request is for (the command, the file). Notifications never say it; the inbox does. */
  subject?: string | undefined;
  background?: PushBody["background"];
  /** A scheduled task's run tells this itself; `session` is the task when the run has none. */
  event?: PushBody["event"];
  task?: PushBody["task"];
}

export interface Target {
  id: string;
  platform: "ios" | "desktop";
  prefs: NotifyPrefs;
}

export const occurrenceReceipt = (id: string) => "occ/" + id;
