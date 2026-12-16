// Pure projection and deduplication for session error cards (states.md §1, matching iOS SessionProjector+Error.swift).
// Inline error items render inside their turn in timeline order and stay in history after a retry;
// the tail error card is shown only as a fallback when no loaded, visible main-timeline turn shows the same error.

import { type Turn as AbpTurn, type Item, knownItemBody, type SessionState } from "@agent-bridge/protocol";
import type { CoveSession } from "@cove/backend/ops";
import type { SessionError } from "../conversation";

interface TailErrorInput {
  readonly state: Pick<SessionState, "activity" | "startup_blocked" | "error">;
  readonly archived?: boolean;
  readonly waiting?: boolean;
  readonly turns: readonly Pick<AbpTurn, "id">[];
  readonly items: readonly Item[];
}

/** Build the card error model from an ABP error item or `state.error`. */
export function sessionErrorOf(error: { readonly name: string; readonly message: string }): SessionError {
  return {
    code: error.name,
    detail: error.message ? [error.message] : [],
  };
}

/**
 * Session-level error for the timeline tail (`design/states.md` §1): shown as a fallback only when
 * `state.error` is set and no loaded, visible main-timeline turn already renders the same error.
 */
export function tailError(input: TailErrorInput): SessionError | undefined {
  if (input.archived) return undefined;
  if (input.waiting || input.state.startup_blocked || input.state.activity === "waiting") return undefined;
  const error = input.state.error;
  if (!error || (!error.name && !error.message)) return undefined;

  const loadedTurns = new Set(input.turns.map((t) => t.id));
  if (loadedTurns.size === 0) return sessionErrorOf(error);

  const shown = input.items.some((item) => {
    if (item.hidden || item.parent || item.actor.kind === "subagent" || !loadedTurns.has(item.turn)) return false;
    const body = knownItemBody(item.body);
    if (body?.type !== "error") return false;
    return error.message ? body.message === error.message : body.message === "" && body.name === error.name;
  });
  return shown ? undefined : sessionErrorOf(error);
}

/** Fallback tail error from a session summary before any snapshot turns are loaded. */
export function summaryTailError(session: CoveSession | undefined): SessionError | undefined {
  if (!session) return undefined;
  return tailError({
    state: session.summary.state,
    archived: session.archived_at !== undefined,
    waiting: session.summary.pending_interactions > 0 || session.background?.status === "waiting",
    turns: [],
    items: [],
  });
}
