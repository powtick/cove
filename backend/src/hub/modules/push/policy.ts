import { type EventEnvelope, type Interaction, isJsonObject, knownEvent, type PendingInput, type Turn } from "@agent-bridge/protocol";
import { COVE_EXT } from "../../../ops/types/session.js";
import { NOTIFY_PREVIEW_MAX_CHARS, PUSH_ESCALATE_MS } from "../../../shared/constants.js";
import type { PushKind, PushLocation } from "../../../shared/schemas/push.js";
import { type Notice, occurrenceReceipt, type Target } from "../../db/repos/notification-model.js";
import type { NoticeDelivery, Recipient, SessionInfo } from "../../db/repos/notifications.js";

export function newestNotices(notices: Notice[], retired: Set<string>): Notice[] {
  const latest = new Map<string, Notice>();
  for (const notice of notices) {
    if (retired.has(notice.key) || retired.has(occurrenceReceipt(notice.id))) continue;
    if (notice.revision >= (latest.get(notice.key)?.revision ?? 0)) latest.set(notice.key, notice);
  }
  return [...latest.values()].sort((a, b) => a.key.localeCompare(b.key));
}

export function preview(text: string | undefined): string | undefined {
  // The wire schema bounds UTF-16 units. Do not split a surrogate pair at the boundary.
  return (
    text
      ?.slice(0, NOTIFY_PREVIEW_MAX_CHARS)
      .replace(/[\uD800-\uDBFF]$/u, "")
      .replaceAll("\0", "�")
      .replace(/[\uD800-\uDFFF]/gu, "�") || undefined
  );
}

// Pin the locale so the same reply has the same preview on hubs with different system languages.
const sentences = new Intl.Segmenter("en", { granularity: "sentence" });

export function firstSentence(text: string | undefined): string | undefined {
  if (!text) return undefined;
  return preview(sentences.segment(text.trim()).containing(0)?.segment.trim());
}

export function replyTurn(env: EventEnvelope): string | undefined {
  const type = env.event.type;
  if (type !== "item_added" && type !== "item_updated") return undefined;
  const event = knownEvent(env.event);
  if (event?.type !== type) return undefined;
  const { item } = event;
  if (!item.final || item.hidden || item.parent || item.actor.kind === "subagent") return undefined;
  const { body } = item;
  return body.type === "agent_message" && body.delivery !== "async" && body.phase !== "commentary" ? item.turn : undefined;
}

function isNoticeEvent(type: string): boolean {
  return type === "input_updated" || type === "interaction_opened" || type === "interaction_updated" || type === "turn_updated";
}

export function relevant(env: EventEnvelope): boolean {
  return isNoticeEvent(env.event.type) || replyTurn(env) !== undefined;
}

function userInput(input: PendingInput): boolean {
  const stamp = input.ext?.[COVE_EXT];
  return isJsonObject(stamp) && isJsonObject(stamp.from) && stamp.from.kind === "device";
}

const pendingKinds = new Set(["permission", "question", "form", "dialog", "plan_approval"]);

function cardPreview(card: Interaction): string | undefined {
  if (card.kind === "dialog" || card.kind === "form") return preview(card.title.trim() || card.prompt.trim());
  return preview(card.kind === "plan_approval" ? card.title || card.prompt : card.prompt || card.title);
}

function turnKind(turn: Turn): PushKind | undefined {
  if (turn.wake || turn.initiator.kind === "subagent") return undefined;
  if (turn.status === "completed") return "done";
  if (turn.stop_reason === "cancelled") return undefined;
  if (turn.status === "failed" || (turn.status === "interrupted" && (turn.error || turn.stop_reason === "error"))) return "error";
  return undefined;
}

export function noticeOf(
  domain: string,
  env: EventEnvelope,
  identify: (location: PushLocation, kind: PushKind) => Pick<Notice, "key" | "id">,
  inputRequest: (id: string) => string,
): Notice | undefined {
  if (!isNoticeEvent(env.event.type)) return undefined;
  const event = knownEvent(env.event);
  const make = (request: string, occurrence: string, kind: PushKind) => {
    const location = { domain, session: env.session, request, occurrence };
    return { ...location, kind, ...identify(location, kind) };
  };
  if (event?.type === "input_updated") {
    const { input } = event;
    // A retry withdraws an earlier alert. Only a confirmed failure can open one.
    const closed = input.state !== "failed";
    if ((closed && input.rev === 1) || !userInput(input)) return undefined;
    return {
      ...make(inputRequest(input.id), input.created_at, "error"),
      revision: input.rev,
      closed,
      event_at: input.updated_at,
      preview: closed ? undefined : preview(input.error?.message),
    };
  }
  if (event?.type === "turn_updated") {
    const turn = event.turn;
    const kind = turnKind(turn);
    if (!kind) return undefined;
    return { ...make(turn.id, turn.started_at, kind), revision: 1, closed: false, event_at: turn.ended_at ?? turn.started_at, preview: preview(turn.error?.message) };
  }
  if (event?.type !== "interaction_opened" && event?.type !== "interaction_updated") return undefined;
  const card = event.interaction;
  if (!pendingKinds.has(card.kind) || card.state === "resolving") return undefined;
  return {
    ...make(card.id, card.occurrence, "pending"),
    revision: card.rev,
    closed: card.state !== "pending",
    event_at: card.created_at,
    preview: cardPreview(card),
    interaction_kind: card.kind,
    ...(card.subagent && { background: { task: card.subagent.id, kind: "subagent" } }),
  };
}

interface Presence {
  client: string;
  active: boolean;
  session?: string | null | undefined;
  at: number;
}

/** Each socket reports its own foreground session. Losing one socket cannot erase another's report. */
export class PresenceBoard {
  readonly #reports = new Map<string | symbol, Presence>();
  report(connection: string | symbol, client: string, active: boolean, session: string | null | undefined, now: number): void {
    const last = this.#reports.get(connection);
    this.#reports.set(connection, { client, active, session, at: active ? now : (last?.at ?? -Infinity) });
  }
  disconnect(connection: string | symbol): void {
    this.#reports.delete(connection);
  }
  viewing(session: string): boolean {
    return [...this.#reports.values()].some((p) => p.active && p.session === session);
  }
  receivers(kind: PushKind, targets: readonly Target[], now: number): { clients: Target[]; desktop?: string } {
    const eligible = targets.filter((t) => t.prefs[kind]);
    const active = [...this.#reports.values()].filter((p) => p.active && p.at > now - PUSH_ESCALATE_MS).sort((a, b) => b.at - a.at || a.client.localeCompare(b.client));
    const recent = active[0];
    if (!recent) return { clients: eligible };
    const chosen = eligible.find((t) => t.id === recent.client);
    if (!chosen) return { clients: [] };
    return { clients: [chosen], ...(chosen.platform === "desktop" && { desktop: chosen.id }) };
  }
}

export function address(t: Target): Recipient {
  return { client: t.id, mobile: t.platform === "ios", sound: t.prefs.sound, previous: null, attempted: null };
}

interface RoutingContext {
  targets: Target[];
  info: SessionInfo;
  presence: PresenceBoard;
  now: number;
}

export function planDelivery(n: Notice, old: Notice | undefined, was: Recipient[], { targets, info, presence, now }: RoutingContext): NoticeDelivery | undefined {
  if (old?.closed || (old && n.revision < old.revision)) return undefined;
  if (
    old?.id === n.id &&
    !n.closed &&
    (old.revision === n.revision || (old.preview === n.preview && old.interaction_kind === n.interaction_kind && JSON.stringify(old.background) === JSON.stringify(n.background)))
  )
    return undefined;
  if (old && n.closed && n.occurrence !== old.occurrence && n.revision <= old.revision) return undefined;
  if (n.closed || (info.seenAt && Date.parse(info.seenAt) >= Date.parse(n.event_at)) || presence.viewing(n.session)) {
    return { notice: { ...(old ?? n), closed: true }, clients: was };
  }
  if (old) {
    return { notice: n, superseded: old.id !== n.id ? old.id : undefined, clients: was.map((r) => ({ ...r, previous: r.mobile ? (r.attempted ?? r.previous) : old.id })) };
  }
  const routing = presence.receivers(n.kind, targets, now);
  return { notice: { ...n, closed: routing.clients.length === 0 }, clients: routing.clients.map(address), desktop: routing.desktop };
}
