// What a session's event asks of the person or tells them: a request that waits, a turn that ended, a message that
// never arrived. Notifications and the inbox both read it from here. Pure.
import { type EventEnvelope, type Interaction, isJsonObject, knownEvent, type PendingInput, type Turn } from "@agent-bridge/protocol";

import { COVE_EXT } from "../../ops/types/session.js";
import type { PushKind, PushLocation } from "../../shared/schemas/push.js";
import type { Notice } from "../db/repos/notification-model.js";
import { preview, replyTurn } from "../sessions/reply.js";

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

/** A regular end is only a candidate: who set the turn off decides whether it is told (sessions/starter.ts). */
function turnKind(turn: Turn): PushKind | undefined {
  if (turn.initiator.kind === "subagent") return undefined;
  if (turn.status === "completed") return "done";
  if (turn.wake) return undefined;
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
    ...(card.kind === "permission" && { subject: preview(card.subject?.summary) }),
    interaction_kind: card.kind,
    ...(card.subagent && { background: { task: card.subagent.id, kind: "subagent" } }),
  };
}
