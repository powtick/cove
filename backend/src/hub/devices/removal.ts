// What closing a removed node's sessions writes into the hosted store (docs/architecture/sessions.md “Close, archive and resume”): the node can no longer ship anything, so the hub settles what it left open the way the bridge does when an
// agent exits. The session's current epoch is read back as the aggregator reads it; then, as its next events, each
// unanswered interaction is cancelled (a fallback, nobody answered), each input being typed becomes `unknown`, and
// the session exits (its turn and run cleared, a queue left behind paused). The summary is archived; a session that
// had exited already keeps its state. A session already closed gives nothing, so running this again writes nothing.
import { type StoreWrite, Timeline } from "@agent-bridge/bridge";
import type { EventEnvelope, Interaction, PendingInput, Session, SessionPatch, SessionState, SessionSummary } from "@agent-bridge/protocol";

/** A removed node's session as the hosted store lists it. */
export interface StoredSession {
  readonly id: string;
  /** Its current epoch (0 when none began). */
  readonly epoch: number;
  readonly summary: SessionSummary | undefined;
}

/** One session's closing: its writes in order, then its summary. */
export interface Closing {
  readonly session: string;
  readonly writes: readonly StoreWrite[];
  readonly summary: SessionSummary | undefined;
}

/** What the bridge says of inputs an exit cut off. */
const EXITED = { name: "agent_unreachable", message: "the agent exited" } as const;

/** The closing of a session from its current epoch's events, oldest first; `at` stamps it. Nothing when it is closed. */
export function closeRemoved(stored: StoredSession, events: readonly EventEnvelope[], at: string): Closing | undefined {
  // Events belong to an epoch: without one there is nothing to settle them in.
  const writes = stored.epoch === 0 ? [] : settle(stored, events, at);
  const summary = stored.summary === undefined || isClosed(stored.summary) ? undefined : closedSummary(stored.summary, at);
  return writes.length > 0 || summary !== undefined ? { session: stored.id, writes, summary } : undefined;
}

function settle(stored: StoredSession, events: readonly EventEnvelope[], at: string): StoreWrite[] {
  const timeline = new Timeline(baseSession(stored), stored.epoch, 0, { maxItemText: Number.MAX_SAFE_INTEGER, replayMax: 0, inputRetention: Number.MAX_SAFE_INTEGER });
  for (const envelope of events) timeline.replay(envelope);
  const writes: StoreWrite[] = [];
  const append = (event: EventEnvelope["event"]) => {
    timeline.seq += 1;
    writes.push({ type: "store_event", session: stored.id, envelope: { session: stored.id, epoch: stored.epoch, seq: timeline.seq, event } });
  };
  for (const open of timeline.openInteractions()) {
    const interaction: Interaction = {
      ...open,
      rev: open.rev + 1,
      state: "cancelled",
      answerable: [],
      resolution: { outcome: "cancelled", cancel_reason: "host_removed", by: { route: "agent" }, default: true, at },
    };
    append({ type: "interaction_updated", interaction });
    writes.push({ type: "store_interaction", session: stored.id, epoch: stored.epoch, interaction });
  }
  const inputs = timeline.openInputs();
  let position = inputs.filter((input) => input.state === "queued").length;
  for (const pending of inputs) {
    if (pending.native) {
      const { native: _native, ...rest } = pending;
      append({ type: "input_updated", input: { ...rest, position: pending.position ?? ++position, state: "queued", updated_at: at } });
    }
  }
  for (const sending of inputs.filter((input) => input.state === "sending" && !input.native)) {
    const { position: _position, ...rest } = sending;
    const input: PendingInput = { ...rest, state: "unknown", error: EXITED, updated_at: at };
    append({ type: "input_updated", input });
  }
  const patch = exitPatch(timeline.session, timeline.openInputs(), at);
  if (patch !== undefined) append({ type: "session_updated", patch });
  return writes;
}

/** What the session changes into when its agent is gone: nothing when it had exited already. */
function exitPatch(session: Session, inputs: readonly PendingInput[], at: string): SessionPatch | undefined {
  if (session.state.presence === "exited") return undefined;
  return {
    state: exitedState(session.state, at),
    ...(session.run === undefined ? {} : { run: null }),
    ...(session.native !== undefined && session.source === "terminal" && session.resumable !== true ? { resumable: true } : {}),
    ...(inputs.some((input) => input.state === "queued") && session.queue_paused?.reason !== "exited" ? { queue_paused: { reason: "exited" } } : {}),
    updated_at: at,
  };
}

/** The state of an agent that exited: idle since now (or since it went idle), no turn, nothing waited on. */
function exitedState(state: SessionState, at: string): SessionState {
  const { turn: _turn, waiting_on: _waiting, startup_blocked: _blocked, ...rest } = state;
  return { ...rest, presence: "exited", activity: "idle", since: state.activity === "idle" ? state.since : at, fresh: state.fresh ?? true };
}

/** What the epoch's first event is read onto (it sets the session whole), as the aggregator does. */
function baseSession(stored: StoredSession): Session {
  const summary = stored.summary;
  const at = summary?.created_at ?? new Date(0).toISOString();
  return {
    id: stored.id,
    agent: summary?.agent ?? { id: "unknown", name: "unknown", support: "untested" },
    source: summary?.source ?? "terminal",
    state: summary?.state ?? { presence: "unknown", activity: "unknown", since: at, fresh: false },
    capabilities: {},
    created_at: at,
    updated_at: summary?.updated_at ?? at,
    last_activity_at: summary?.last_activity_at ?? at,
  };
}

function isClosed(summary: SessionSummary): boolean {
  return summary.state.presence === "exited" && summary.archived_at !== undefined;
}

/** The summary of a session that exited and is archived: nothing runs, nothing waits; an exit it had keeps its state. */
function closedSummary(summary: SessionSummary, at: string): SessionSummary {
  return {
    ...summary,
    archived_at: summary.archived_at ?? at,
    pending_interactions: 0,
    ...(summary.state.presence === "exited" ? {} : { state: exitedState(summary.state, at) }),
  };
}
