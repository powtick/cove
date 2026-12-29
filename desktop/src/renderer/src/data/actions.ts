// What the session screens ask of the hub in the App (api.md §3.1, §3.2): each action goes once, to the
// domain of the session it names. Ids on screen are scoped by hub (view.ts); the hub gets its own.

import { type InputPart, type Interaction, type JsonValue, supports } from "@agent-bridge/protocol";
import { runDetached } from "../../../shared/detached";
import { call } from "./cove";
import { beginInteractionSend, finishInteractionSend } from "./interaction-send";
import { interruptRunning, interruptTurnOf } from "./interrupts";
import { CoveError } from "./link";
import { feeds, live } from "./live";
import { useOpsState } from "./ops-state";
import { onceOutOfQueue } from "./pending-inputs";
import {
  cancelPendingInput,
  closeSession,
  confirmFork,
  confirmRewind,
  type ForkPreview,
  getRequestStatus,
  type InteractionReply,
  previewFork,
  previewRewind,
  type RewindPreview,
  renameSession,
  respondInteraction,
  resumeInputQueue,
  sendPendingInputNow,
  setSessionConfig,
  steerPrompt,
  unknownRequestId,
} from "./session-actions";
import { unscoped } from "./view";

export interface WriteFailure {
  readonly hubId: string;
  readonly op: string;
  readonly error: unknown;
  readonly requestId?: string;
  readonly onDone?: (result: JsonValue | undefined) => void;
}

function errorReason(error: unknown): string {
  if (error instanceof CoveError) return error.name;
  return error instanceof Error ? error.message : String(error);
}

/** Records either a `result_unknown` reconciliation item (never auto-replayed) or an inline error. */
export function recordWriteFailure(key: string, failure: WriteFailure): void {
  const ops = useOpsState.getState();
  const reqId = unknownRequestId(failure.error, failure.requestId);
  if (reqId) {
    ops.recordUnknown(key, { requestId: reqId, hubId: failure.hubId, op: failure.op, ...(failure.onDone ? { onDone: failure.onDone } : {}) });
    return;
  }
  ops.setError(key, errorReason(failure.error));
}

/** Tells the hub this client has seen `key` up to `at` (the hub only ever moves it on). */
export function markSeenOnHub(key: string, at: string): void {
  const k = unscoped(key);
  const link = k ? live?.link(k.hub) : undefined;
  if (!k || !link?.ready) return;
  runDetached(
    "session.mark_seen",
    call(link, "session/mark_seen", { session: k.id, seen_at: at }).catch(() => undefined),
  );
}

/** Sends steering input into a running turn on the hub. */
export async function steerOnHub(sessionKey: string, parts: readonly InputPart[]): Promise<boolean> {
  if (!live) return false;
  const parsed = unscoped(sessionKey);
  if (!parsed) return false;
  useOpsState.getState().clearError(sessionKey);
  try {
    await steerPrompt(live, sessionKey, parts);
    return true;
  } catch (error) {
    recordWriteFailure(sessionKey, { hubId: parsed.hub, op: "session/steer", error });
    return false;
  }
}

/**
 * The agent can take a message out of its queue just as it is clicked. It stands in the conversation then, which says
 * all there is to say: that error goes as soon as the message has left the queue.
 */
function queueEditFailed(sessionKey: string, inputId: string, failure: WriteFailure): void {
  recordWriteFailure(sessionKey, failure);
  const store = feeds?.of(sessionKey)?.store;
  if (!store || errorReason(failure.error) !== "input_not_editable") return;
  onceOutOfQueue(store, inputId, () => {
    const ops = useOpsState.getState();
    if (ops.errors[sessionKey] === "input_not_editable") ops.clearError(sessionKey);
  });
}

/** Withdraws a queued or unknown pending input on the hub. */
export async function cancelInputOnHub(sessionKey: string, inputId: string, all = false) {
  if (!live) return false;
  const parsed = unscoped(sessionKey);
  if (!parsed) return false;
  useOpsState.getState().clearError(sessionKey);
  try {
    return (await cancelPendingInput(live, sessionKey, inputId, all)) ?? [];
  } catch (error) {
    queueEditFailed(sessionKey, inputId, { hubId: parsed.hub, op: "input/cancel", error });
    return false;
  }
}

/** Resumes an explicitly paused queue on the current session. */
export async function resumeInputQueueOnHub(sessionKey: string): Promise<void> {
  const parsed = unscoped(sessionKey);
  if (!live || !parsed) return;
  useOpsState.getState().clearError(sessionKey);
  try {
    await resumeInputQueue(live, sessionKey);
  } catch (error) {
    recordWriteFailure(sessionKey, { hubId: parsed.hub, op: "input/resume", error });
  }
}

/** Delivers a queued input immediately (`input/send_now`). */
export async function sendInputNowOnHub(sessionKey: string, inputId: string): Promise<boolean> {
  if (!live) return false;
  const parsed = unscoped(sessionKey);
  if (!parsed) return false;
  useOpsState.getState().clearError(sessionKey);
  try {
    await sendPendingInputNow(live, sessionKey, inputId);
    return true;
  } catch (error) {
    queueEditFailed(sessionKey, inputId, { hubId: parsed.hub, op: "input/send_now", error });
    return false;
  }
}

/** A session on screen as its feed has it; undefined for any other. */
function onScreen(sessionKey: string) {
  const s = feeds?.of(sessionKey)?.store.getState();
  return s?.phase === "live" ? s.snapshot?.session : undefined;
}

/** Whether a session on screen has a turn to interrupt and an agent that can be (the stop button shows, so ⌘. works). */
export function canInterruptOnHub(sessionKey: string): boolean {
  const session = onScreen(sessionKey);
  return session !== undefined && interruptTurnOf(session) !== undefined && supports(session.capabilities, "session.interrupt", 1);
}

/** Interrupts the running turn on the hub, once and by name (data/interrupts.ts). */
export async function interruptOnHub(sessionKey: string): Promise<boolean> {
  if (!live) return false;
  const parsed = unscoped(sessionKey);
  if (!parsed) return false;
  useOpsState.getState().clearError(sessionKey);
  try {
    return await interruptRunning(live, sessionKey, onScreen(sessionKey));
  } catch (error) {
    recordWriteFailure(sessionKey, { hubId: parsed.hub, op: "session/interrupt", error });
    return false;
  }
}

/** Changes a session config option (`session/set_config`). */
export async function setConfigOnHub(sessionKey: string, id: string, value: string): Promise<boolean> {
  if (!live) return false;
  const parsed = unscoped(sessionKey);
  if (!parsed) return false;
  useOpsState.getState().clearError(sessionKey);
  try {
    await setSessionConfig(live, sessionKey, id, value);
    return true;
  } catch (error) {
    // A setting refused for a running turn waits for its end; said so, not as a message that could not go.
    if (error instanceof CoveError && error.name === "not_idle") useOpsState.getState().setError(sessionKey, "config_busy");
    else recordWriteFailure(sessionKey, { hubId: parsed.hub, op: "session/set_config", error });
    return false;
  }
}

/** Answers an open interaction card (`interaction/respond`). */
export async function respondInteractionOnHub(sessionKey: string, interaction: Interaction, reply: InteractionReply, refused?: (name: string) => void): Promise<boolean> {
  if (!live) return false;
  const parsed = unscoped(sessionKey);
  if (!parsed) return false;
  const answer = beginInteractionSend(sessionKey, interaction, reply, () => crypto.randomUUID());
  if (!answer) return false;
  useOpsState.getState().clearError(sessionKey);
  const key = answer.request;
  let failure: { code: string; reply: InteractionReply } | undefined;
  try {
    await respondInteraction(live, sessionKey, interaction, reply, { idempotencyKey: key });
    return true;
  } catch (error) {
    // Answered first elsewhere: its receipt says what and where (flows §“Actions and protocol”), nothing failed here.
    if (error instanceof CoveError && error.name === "already_resolved") return false;
    if (interaction.subagent) {
      failure = { code: errorReason(error), reply };
      if (!unknownRequestId(error, key)) return false;
    } else if (reply.kind === "dialog" && refused) {
      refused(errorReason(error));
      return false;
    }
    recordWriteFailure(sessionKey, { hubId: parsed.hub, op: "interaction/respond", error, requestId: key });
    return false;
  } finally {
    finishInteractionSend(sessionKey, answer, !!interaction.subagent, failure);
  }
}

/** Step 1 of rewind: asks the hub for the preview token, affected turns, file modes, and returned text. */
export async function previewRewindOnHub(sessionKey: string, toTurnId: string): Promise<RewindPreview | null> {
  if (!live) return null;
  const parsed = unscoped(sessionKey);
  if (!parsed) return null;
  useOpsState.getState().clearError(sessionKey);
  try {
    return await previewRewind(live, sessionKey, toTurnId);
  } catch (error) {
    recordWriteFailure(sessionKey, { hubId: parsed.hub, op: "session/rewind", error });
    return null;
  }
}

/** Step 2 of rewind: confirms the preview token and refreshes the feed. */
export async function confirmRewindOnHub(sessionKey: string, preview: RewindPreview, files: "restore" | "keep"): Promise<boolean> {
  if (!live) return false;
  const parsed = unscoped(sessionKey);
  if (!parsed) return false;
  useOpsState.getState().clearError(sessionKey);
  const key = crypto.randomUUID();
  try {
    await confirmRewind(live, sessionKey, preview, files, { idempotencyKey: key, feeds });
    return true;
  } catch (error) {
    recordWriteFailure(sessionKey, { hubId: parsed.hub, op: "session/rewind", error, requestId: key });
    return false;
  }
}

/** Step 1 of fork: asks the hub for the preview token. */
export async function previewForkOnHub(sessionKey: string, atTurnId: string): Promise<ForkPreview | null> {
  if (!live) return null;
  const parsed = unscoped(sessionKey);
  if (!parsed) return null;
  useOpsState.getState().clearError(sessionKey);
  try {
    return await previewFork(live, sessionKey, atTurnId);
  } catch (error) {
    recordWriteFailure(sessionKey, { hubId: parsed.hub, op: "session/fork", error });
    return null;
  }
}

/** Step 2 of fork: confirms the fork and opens the newly created session. */
export async function confirmForkOnHub(sessionKey: string, preview: ForkPreview): Promise<string | null> {
  if (!live) return null;
  const parsed = unscoped(sessionKey);
  if (!parsed) return null;
  useOpsState.getState().clearError(sessionKey);
  const key = crypto.randomUUID();
  try {
    const { scopedId } = await confirmFork(live, sessionKey, preview, { idempotencyKey: key, feeds });
    useOpsState.getState().expectOpen(scopedId);
    return scopedId;
  } catch (error) {
    recordWriteFailure(sessionKey, { hubId: parsed.hub, op: "session/fork", error, requestId: key });
    return null;
  }
}

/** Renames a live session on the hub (`session/set_meta`). */
export async function renameSessionOnHub(sessionKey: string, title: string): Promise<boolean> {
  if (!live) return false;
  const parsed = unscoped(sessionKey);
  if (!parsed) return false;
  useOpsState.getState().clearError(sessionKey);
  try {
    await renameSession(live, sessionKey, title);
    return true;
  } catch (error) {
    recordWriteFailure(sessionKey, { hubId: parsed.hub, op: "session/set_meta", error });
    return false;
  }
}

const closing = new Set<string>();

export type CloseOutcome = "accepted" | "unknown" | "failed" | "skipped";

export interface CloseSessionOptions {
  /** Whether the store is still waiting on this close (false once the list already confirmed archiving). */
  readonly isStillClosing?: () => boolean;
  /** Runs synchronously before recording a failure or `result_unknown` so the close state stays aligned. */
  readonly onFailed?: () => void;
  /** Runs when `_cove/request/get` later confirms a `result_unknown` close finished. */
  readonly onReconciledDone?: () => void;
}

/** Closes (archives) a live session on the hub without confirmation (`session/close`). */
export async function closeSessionOnHub(sessionKey: string, options: CloseSessionOptions = {}): Promise<CloseOutcome> {
  if (!live || closing.has(sessionKey)) return "skipped";
  const parsed = unscoped(sessionKey);
  if (!parsed) return "skipped";
  useOpsState.getState().clearError(sessionKey);
  useOpsState.getState().clearUnknown(sessionKey);
  const key = crypto.randomUUID();
  closing.add(sessionKey);
  try {
    await closeSession(live, sessionKey, { idempotencyKey: key });
    return "accepted";
  } catch (error) {
    // If the session list already confirmed archiving before the RPC settled, do not record a stale failure.
    if (options.isStillClosing && !options.isStillClosing()) return "accepted";
    options.onFailed?.();
    const reqId = unknownRequestId(error, key);
    recordWriteFailure(sessionKey, {
      hubId: parsed.hub,
      op: "session/close",
      error,
      requestId: key,
      ...(options.onReconciledDone ? { onDone: () => options.onReconciledDone?.() } : {}),
    });
    return reqId ? "unknown" : "failed";
  } finally {
    closing.delete(sessionKey);
  }
}

/** Reconciles a `result_unknown` entry by querying `_cove/request/get` without replaying. */
export async function checkUnknownOnHub(key: string): Promise<void> {
  if (!live) return;
  const ops = useOpsState.getState();
  const entry = ops.unknowns[key];
  if (!entry || entry.checking) return;
  ops.setChecking(key, true);
  try {
    const res = await getRequestStatus(live, entry.hubId, entry.requestId);
    if (res.state === "done") {
      ops.clearUnknown(key);
      entry.onDone?.(res.result);
      return;
    }
    if (res.state === "failed") {
      ops.clearUnknown(key);
      ops.setError(key, res.error?.name ?? "failed");
      return;
    }
    ops.setChecking(key, false, res.state);
  } catch (error) {
    if (error instanceof CoveError && error.name === "not_found") {
      ops.clearUnknown(key);
      ops.setError(key, error.name);
    } else {
      ops.setChecking(key, false, errorReason(error));
    }
  }
}
