// Pending inputs and optimistic local messages, reconciled with the actual turns in the subscription.
import { inputFinal, inputText, knownItemBody, type PendingInput, type SessionSnapshot, type SessionStatus } from "@agent-bridge/protocol";
import { letterText } from "@cove/backend/ops";
import type { StoreApi } from "zustand";
import type { Turn } from "../conversation";
import { deliveryPreview, eventDelivery } from "../data/event-delivery";
import type { FeedState } from "./feed";
import { awaitingPrompt } from "./launch";
import { outgoingTranscript } from "./outbox";
import type { QueuedItem, TimelineContext } from "./timeline";

function queuedItemOf(p: PendingInput): QueuedItem {
  return {
    id: p.id,
    text: deliveryPreview(p.ext) ?? letterText(inputText(p.parts), p.ext),
    fileCount: p.parts.filter((part) => part.type === "image" || part.type === "attachment").length,
    raw: p,
  };
}

/**
 * Written to the terminal under a turn that was already running: the agent puts it in its own queue, so it has its
 * row there from the start. One the agent has taken out of that queue (`native`) is on its way into the turn.
 */
function entersQueue(input: PendingInput, snapshot: SessionSnapshot): boolean {
  if (input.state !== "sending" || input.kind !== "prompt" || input.native) return false;
  const sent = Date.parse(input.created_at);
  return snapshot.turns.some((turn) => turn.status === "running" && Date.parse(turn.started_at) < sent);
}

/** Runs `then` once, as soon as the input stands in the queue no longer. */
export function onceOutOfQueue(store: StoreApi<FeedState>, inputId: string, then: () => void): void {
  const queued = () => store.getState().snapshot?.inputs.some((input) => input.id === inputId && input.state === "queued");
  if (!queued()) {
    then();
    return;
  }
  const stop = store.subscribe(() => {
    if (queued()) return;
    stop();
    then();
  });
}

function isInConversationSending(input: PendingInput, snapshot: SessionSnapshot, turnsEmpty: boolean, ctx: TimelineContext, status?: SessionStatus): boolean {
  if (input.state === "unknown" || input.state === "failed") return true;
  if (input.state === "sending") return !entersQueue(input, snapshot);
  if (input.state !== "queued") return false;
  // A live terminal can still be waiting for its first prompt or an answer to a startup card.
  const action = ctx.inputActions?.[input.id];
  if (action?.first || action?.retrying) return true;
  return (awaitingPrompt(snapshot.session, status) || snapshot.session.state.startup_blocked === true) && (input.position ?? 1) === 1 && turnsEmpty && !snapshot.session.queue_paused;
}

function inputFailure(input: PendingInput, ctx: TimelineContext, pause: SessionSnapshot["session"]["queue_paused"]) {
  const seen = ctx.inputActions?.[input.id];
  const action = seen?.rev === input.rev ? seen : undefined;
  const unknown = input.state === "unknown";
  const code = unknown ? "delivery_unknown" : (action?.error ?? input.error?.name ?? "send_failed");
  const detail = [input.error?.name, input.error?.message, action?.error].filter(Boolean).join("\n");
  return {
    id: input.id,
    revision: input.rev,
    code,
    detail: detail || code,
    canRetry: action?.error !== "input_not_editable" && pause?.input_id === input.id && (unknown ? pause.reason === "delivery_unknown" : pause.reason === "send_failed" && input.retryable === true),
    retrying: action?.retrying === true,
  };
}

function sendingTurnOf(input: PendingInput, ctx: TimelineContext, pause: SessionSnapshot["session"]["queue_paused"]): Turn {
  const attachments = input.parts.flatMap((part) => {
    if (part.type === "image") {
      return [{ name: part.name ?? "image", size: 0, image: true, ref: part.ref, ...(part.mime ? { mime: part.mime } : {}), hubId: ctx.hubId }];
    }
    if (part.type === "attachment") {
      return [{ name: part.name ?? "attachment", size: 0, ref: part.ref, ...(part.mime ? { mime: part.mime } : {}), hubId: ctx.hubId }];
    }
    return [];
  });
  return {
    key: `input:${input.id}`,
    from: { kind: "you", device: "", at: input.created_at },
    ...(eventDelivery(input.ext, ctx.hubId) ?? { text: letterText(inputText(input.parts), input.ext) }),
    ...(attachments.length > 0 ? { attachments } : {}),
    ...(input.state === "unknown" || input.state === "failed" ? { unsent: inputFailure(input, ctx, pause) } : { sending: true }),
  };
}

// A missing acknowledgement can remain in the snapshot after newer turns have arrived.
// Keep it with the original messages without shifting the ids used by rewind and fork.
export function withPending(snapshot: SessionSnapshot, ctx: TimelineContext, baseTurns: Turn[], turnIds: string[], status?: SessionStatus) {
  const confirmedItemIds = new Set(snapshot.items.map((i) => i.id));
  const confirmedInputIds = new Set(
    snapshot.items.flatMap((i) => {
      const body = knownItemBody(i.body);
      return body?.type === "user_message" && body.input_id ? [body.input_id] : [];
    }),
  );
  const baseEmpty = !baseTurns.some((t) => !t.auto);
  const pending = snapshot.inputs.filter((input) => !inputFinal(input.state, input.retryable));
  const sendingTurns = pending
    .filter((i) => isInConversationSending(i, snapshot, baseEmpty, ctx, status) && !(i.item !== undefined && confirmedItemIds.has(i.item)) && !confirmedInputIds.has(i.id))
    .filter((i) => {
      const action = ctx.inputActions?.[i.id];
      return !action?.dismissed || action.rev !== i.rev;
    })
    .map((i) => sendingTurnOf(i, ctx, snapshot.session.queue_paused));
  const known = new Set([...confirmedInputIds, ...snapshot.inputs.map((i) => i.id)]);
  const local = (ctx.outgoing ?? []).filter((o) => (!o.switching || o.accepted || o.unsent) && !known.has(o.id) && !(o.item && confirmedItemIds.has(o.item)));
  const outgoing = outgoingTranscript(local);
  const turns = baseTurns;
  for (const turn of [...sendingTurns, ...outgoing.turns]) {
    const next = turn.unsent ? turns.findIndex((t) => t.from.at > turn.from.at) : -1;
    if (next < 0) turns.push(turn);
    else {
      turns.splice(next, 0, turn);
      turnIds.splice(next, 0, "");
    }
  }
  const pendingInputs = pending
    .filter((i) => (i.state === "queued" || i.state === "sending") && !confirmedInputIds.has(i.id) && !isInConversationSending(i, snapshot, baseEmpty, ctx, status))
    .sort((a, b) => (a.position ?? Infinity) - (b.position ?? Infinity))
    .map(queuedItemOf);
  for (const o of local) if (o.queued && !o.unsent) pendingInputs.push({ id: o.id, text: o.text, fileCount: o.files.length, local: o });
  return { turns, pendingInputs, deliveredWork: outgoing.working };
}
