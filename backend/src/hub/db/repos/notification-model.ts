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
  background?: PushBody["background"];
}

export interface Target {
  id: string;
  platform: "ios" | "desktop";
  prefs: NotifyPrefs;
}

export const occurrenceReceipt = (id: string) => "occ/" + id;
