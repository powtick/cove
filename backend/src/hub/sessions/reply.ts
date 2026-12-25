// The agent's answer as one line, for a notification or a scheduled task's run, and which event brings it. Pure.
import { type EventEnvelope, knownEvent } from "@agent-bridge/protocol";

import { NOTIFY_PREVIEW_MAX_CHARS } from "../../shared/constants.js";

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
