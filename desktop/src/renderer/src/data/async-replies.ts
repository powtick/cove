// Non-blocking async message replies & async question state (Codex `delivery: "async"`).
// Replies travel as ordinary `session/prompt` (or `session/steer` when supported mid-turn) tagged with
// `ext._cove_async.reply_to` so every client deduplicates receipts across reopen and devices without blocking.

import { type Ext, isJsonObject, knownItemBody, type SessionSnapshot } from "@agent-bridge/protocol";
import { create } from "zustand";
import type { AsyncQuestionItem, AsyncReplyState } from "../conversation";
import { CoveError } from "./link";

/** Non-`_cove` extension namespace carried verbatim by hub & bridge onto PendingInput and delivered user_message items. */
export const ASYNC_EXT_KEY = "_cove_async";

export function asyncReplyExt(itemId: string): Ext {
  return { [ASYNC_EXT_KEY]: { reply_to: itemId } };
}

export function asyncReplyTarget(ext: Ext | undefined): string | undefined {
  const ns = ext?.[ASYNC_EXT_KEY];
  if (!isJsonObject(ns)) return undefined;
  return typeof ns.reply_to === "string" && ns.reply_to.length > 0 ? ns.reply_to : undefined;
}

/** Authoritative reply states from snapshot items (answered) and active pending inputs (queued/sending). */
export function asyncReplyStatesOf(snapshot: SessionSnapshot): Map<string, AsyncReplyState> {
  const states = new Map<string, AsyncReplyState>();
  for (const item of snapshot.items) {
    if (item.hidden) continue;
    const body = knownItemBody(item.body);
    if (body?.type !== "user_message") continue;
    const target = asyncReplyTarget(item.ext);
    if (target) states.set(target, "answered");
  }
  for (const input of snapshot.inputs) {
    const target = asyncReplyTarget(input.ext);
    if (!target || states.get(target) === "answered") continue;
    if (input.state === "delivered") states.set(target, "answered");
    else if (input.state === "queued") states.set(target, "queued");
    else if (input.state === "sending") states.set(target, "sending");
  }
  return states;
}

export interface AsyncAnswerDraft {
  readonly selected: number | null;
  readonly text: string;
}

export interface AsyncQuestionDraft {
  readonly index: number;
  readonly folded: boolean;
  readonly answers: readonly AsyncAnswerDraft[];
}

export const EMPTY_ANSWER: AsyncAnswerDraft = { selected: null, text: "" };

export function answerTextOf(question: AsyncQuestionItem, draft: AsyncAnswerDraft | undefined): string {
  if (!draft) return "";
  const custom = draft.text.trim();
  const picked = draft.selected !== null ? (question.options?.[draft.selected] ?? "").trim() : "";
  if (picked && custom) return `${picked} — ${custom}`;
  return custom || picked;
}

export function formatAsyncAnswer(questions: readonly AsyncQuestionItem[], answers: readonly AsyncAnswerDraft[]): string {
  const filled = questions.map((q, i) => ({ title: q.title, value: answerTextOf(q, answers[i]) })).filter((entry) => entry.value !== "");
  if (filled.length === 0) return "";
  if (questions.length === 1) return filled[0]?.value ?? "";
  return filled.map((entry) => `${entry.title}\n${entry.value}`).join("\n\n");
}

export const asyncKey = (sessionId: string, itemId: string) => `${sessionId}/${itemId}`;

interface AsyncStoreState {
  /** Currently open reply composer for a plain async message, per session. */
  replyTarget: Readonly<Record<string, { itemId: string; text: string } | undefined>>;
  /** Draft text for plain async message replies, keyed by `sessionId/itemId`. */
  replyDrafts: Readonly<Record<string, string>>;
  /** Draft selections, custom text, current question index & fold state, keyed by `sessionId/itemId`. */
  questionDrafts: Readonly<Record<string, AsyncQuestionDraft>>;
  /** Locally skipped/dismissed async questions, keyed by `sessionId/itemId`. */
  dismissed: Readonly<Record<string, true>>;
  /** In-flight submission guard preventing duplicate sends, keyed by `sessionId/itemId`. */
  submitting: Readonly<Record<string, true>>;
  /** Last send error code/reason, keyed by `sessionId/itemId`. */
  errors: Readonly<Record<string, string>>;
  /** Local receipt state from `InputReceipt.state` before the snapshot catches up. */
  localReceipts: Readonly<Record<string, AsyncReplyState>>;

  openReply(sessionId: string, itemId: string, text: string): void;
  closeReply(sessionId: string): void;
  setReplyDraft(sessionId: string, itemId: string, text: string): void;
  updateQuestion(sessionId: string, itemId: string, count: number, change: (draft: AsyncQuestionDraft) => AsyncQuestionDraft): void;
  dismissQuestion(sessionId: string, itemId: string): void;
  reopenQuestion(sessionId: string, itemId: string): void;
  beginSubmit(sessionId: string, itemId: string): boolean;
  finishSubmit(sessionId: string, itemId: string, state: AsyncReplyState): void;
  failSubmit(sessionId: string, itemId: string, error: string): void;
  resetForTests(): void;
}

function defaultDraft(count: number): AsyncQuestionDraft {
  return { index: 0, folded: false, answers: Array.from({ length: count }, () => EMPTY_ANSWER) };
}

function dropKey<T>(record: Readonly<Record<string, T>>, key: string): Record<string, T> {
  const { [key]: _removed, ...rest } = record;
  return rest;
}

export const useAsyncState = create<AsyncStoreState>()((set, get) => ({
  replyTarget: {},
  replyDrafts: {},
  questionDrafts: {},
  dismissed: {},
  submitting: {},
  errors: {},
  localReceipts: {},

  openReply: (sessionId, itemId, text) =>
    set((s) => ({
      replyTarget: { ...s.replyTarget, [sessionId]: { itemId, text } },
      errors: dropKey(s.errors, asyncKey(sessionId, itemId)),
    })),

  closeReply: (sessionId) =>
    set((s) => ({
      replyTarget: dropKey(s.replyTarget, sessionId),
    })),

  setReplyDraft: (sessionId, itemId, text) => {
    const k = asyncKey(sessionId, itemId);
    set((s) => ({
      replyDrafts: { ...s.replyDrafts, [k]: text },
      errors: dropKey(s.errors, k),
    }));
  },

  updateQuestion: (sessionId, itemId, count, change) => {
    const k = asyncKey(sessionId, itemId);
    set((s) => {
      const current = s.questionDrafts[k] ?? defaultDraft(count);
      const padded = current.answers.length === count ? current : { ...current, answers: Array.from({ length: count }, (_, i) => current.answers[i] ?? EMPTY_ANSWER) };
      return {
        questionDrafts: { ...s.questionDrafts, [k]: change(padded) },
        errors: dropKey(s.errors, k),
      };
    });
  },

  dismissQuestion: (sessionId, itemId) => {
    const k = asyncKey(sessionId, itemId);
    set((s) => ({
      dismissed: { ...s.dismissed, [k]: true },
      errors: dropKey(s.errors, k),
    }));
  },

  reopenQuestion: (sessionId, itemId) => {
    const k = asyncKey(sessionId, itemId);
    set((s) => {
      const current = s.questionDrafts[k];
      return {
        dismissed: dropKey(s.dismissed, k),
        ...(current ? { questionDrafts: { ...s.questionDrafts, [k]: { ...current, folded: false } } } : {}),
      };
    });
  },

  beginSubmit: (sessionId, itemId) => {
    const k = asyncKey(sessionId, itemId);
    if (get().submitting[k] || get().localReceipts[k]) return false;
    set((s) => ({
      submitting: { ...s.submitting, [k]: true },
      errors: dropKey(s.errors, k),
    }));
    return true;
  },

  finishSubmit: (sessionId, itemId, state) => {
    const k = asyncKey(sessionId, itemId);
    set((s) => ({
      submitting: dropKey(s.submitting, k),
      errors: dropKey(s.errors, k),
      replyDrafts: dropKey(s.replyDrafts, k),
      questionDrafts: dropKey(s.questionDrafts, k),
      replyTarget: s.replyTarget[sessionId]?.itemId === itemId ? dropKey(s.replyTarget, sessionId) : s.replyTarget,
      localReceipts: { ...s.localReceipts, [k]: state },
    }));
  },

  failSubmit: (sessionId, itemId, error) => {
    const k = asyncKey(sessionId, itemId);
    set((s) => ({
      submitting: dropKey(s.submitting, k),
      errors: { ...s.errors, [k]: error },
    }));
  },

  resetForTests: () =>
    set({
      replyTarget: {},
      replyDrafts: {},
      questionDrafts: {},
      dismissed: {},
      submitting: {},
      errors: {},
      localReceipts: {},
    }),
}));

const STEER_FALLBACK_ERRORS = new Set(["not_working", "capability_missing", "method_not_found"]);

export type AsyncDispatch = (args: { inputId: string; parts: readonly [{ type: "text"; text: string }]; ext: Ext; steer: boolean; whenBusy: "queue" | "reject" }) => Promise<{ state: string }>;

export interface SendAsyncReplyArgs {
  readonly sessionId: string;
  readonly itemId: string;
  readonly text: string;
  readonly canSteer: boolean;
  readonly canQueue: boolean;
  readonly working: boolean;
  readonly send: AsyncDispatch;
}

async function dispatchWithFallback(dispatch: (steer: boolean) => Promise<{ state: string }>, wantSteer: boolean): Promise<{ state: string }> {
  if (!wantSteer) return dispatch(false);
  try {
    return await dispatch(true);
  } catch (err) {
    const name = err instanceof CoveError ? err.name : "";
    if (!STEER_FALLBACK_ERRORS.has(name)) throw err;
    return dispatch(false);
  }
}

function receiptToReplyState(state: string): AsyncReplyState | null {
  if (state === "failed" || state === "cancelled") return null;
  if (state === "queued") return "queued";
  if (state === "delivered") return "answered";
  return "sending";
}

function errorCodeOf(err: unknown): string {
  if (err instanceof CoveError) return err.name;
  return err instanceof Error ? err.message : "send_failed";
}

/**
 * Sends a non-blocking async reply or question answer without touching the main composer draft.
 * Uses `session/steer` when working + steer-capable (falling back to `session/prompt`), otherwise `session/prompt`.
 */
export async function submitAsyncReply(args: SendAsyncReplyArgs): Promise<boolean> {
  const trimmed = args.text.trim();
  if (!trimmed) return false;
  const store = useAsyncState.getState();
  if (!store.beginSubmit(args.sessionId, args.itemId)) return false;

  const parts = [{ type: "text" as const, text: trimmed }] as const;
  // The same question may be answered concurrently on two devices. ABP replays the first input by id.
  const inputId = `async-reply:${args.itemId}`;
  const ext = asyncReplyExt(args.itemId);
  const whenBusy = args.canQueue ? "queue" : "reject";

  try {
    const receipt = await dispatchWithFallback((steer) => args.send({ inputId, parts, ext, steer, whenBusy }), args.working && args.canSteer);
    const mapped = receiptToReplyState(receipt.state);
    if (!mapped) {
      store.failSubmit(args.sessionId, args.itemId, receipt.state);
      return false;
    }
    store.finishSubmit(args.sessionId, args.itemId, mapped);
    return true;
  } catch (err) {
    store.failSubmit(args.sessionId, args.itemId, errorCodeOf(err));
    return false;
  }
}
