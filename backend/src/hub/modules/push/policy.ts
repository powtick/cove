import { PUSH_ESCALATE_MS } from "../../../shared/constants.js";
import type { PushKind } from "../../../shared/schemas/push.js";
import { type Notice, occurrenceReceipt, type Target } from "../../db/repos/notification-model.js";
import type { NoticeDelivery, Recipient, SessionInfo } from "../../db/repos/notifications.js";
import type { Presence } from "../../presence.js";

export function newestNotices(notices: Notice[], retired: Set<string>): Notice[] {
  const latest = new Map<string, Notice>();
  for (const notice of notices) {
    if (retired.has(notice.key) || retired.has(occurrenceReceipt(notice.id))) continue;
    if (notice.revision >= (latest.get(notice.key)?.revision ?? 0)) latest.set(notice.key, notice);
  }
  return [...latest.values()].sort((a, b) => a.key.localeCompare(b.key));
}

/** Where a first reminder goes: to the client the person is at, else to all that want this kind. One that can't be
 * reached, such as a phone that does not allow notifications, is passed over. */
function receivers(presence: Presence, kind: PushKind, targets: readonly Target[], now: number): { clients: Target[]; desktop?: string } {
  const eligible = targets.filter((t) => t.prefs[kind]);
  const recent = presence.latest(now - PUSH_ESCALATE_MS, new Set(targets.map((t) => t.id)));
  if (recent === undefined) return { clients: eligible };
  const chosen = eligible.find((t) => t.id === recent);
  if (!chosen) return { clients: [] };
  return { clients: [chosen], ...(chosen.platform === "desktop" && { desktop: chosen.id }) };
}

export function address(t: Target): Recipient {
  return { client: t.id, mobile: t.platform === "ios", sound: t.prefs.sound, previous: null, attempted: null };
}

interface RoutingContext {
  targets: Target[];
  info: SessionInfo;
  presence: Presence;
  now: number;
}

export function planDelivery(n: Notice, old: Notice | undefined, was: Recipient[], { targets, info, presence, now }: RoutingContext): NoticeDelivery | undefined {
  if (old?.closed || (old && n.revision < old.revision)) return undefined;
  if (
    old?.id === n.id &&
    !n.closed &&
    (old.revision === n.revision ||
      (old.preview === n.preview &&
        JSON.stringify(old.event) === JSON.stringify(n.event) &&
        old.interaction_kind === n.interaction_kind &&
        JSON.stringify(old.background) === JSON.stringify(n.background)))
  )
    return undefined;
  if (old && n.closed && n.occurrence !== old.occurrence && n.revision <= old.revision) return undefined;
  if (n.closed || (info.seenAt && Date.parse(info.seenAt) >= Date.parse(n.event_at)) || presence.viewing(n.session)) {
    return { notice: { ...(old ?? n), closed: true }, clients: was };
  }
  if (old) {
    return { notice: n, superseded: old.id !== n.id ? old.id : undefined, clients: was.map((r) => ({ ...r, previous: r.mobile ? (r.attempted ?? r.previous) : old.id })) };
  }
  const routing = receivers(presence, n.kind, targets, now);
  return { notice: { ...n, closed: routing.clients.length === 0 }, clients: routing.clients.map(address), desktop: routing.desktop };
}
