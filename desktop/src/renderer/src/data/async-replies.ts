// Non-blocking async message replies & async question state (Codex `delivery: "async"`).
// Replies travel as ordinary `session/prompt` (or `session/steer` when supported mid-turn) tagged with
// `ext._cove_async.reply_to` so every client deduplicates receipts across reopen and devices without blocking.

import { type Ext, type InputReceipt, InputReceiptSchema, isJsonObject, knownItemBody, type PendingInput, type SessionSnapshot } from "@agent-bridge/protocol";
import { create } from "zustand";
import type { AsyncQuestionItem, AsyncReplyState } from "../conversation";
import { type RetryClock, sendInput, uncertainDelivery } from "./input-retry";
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

/** Only open or confirmed terminal-failed async messages may be answered or retried from the card/footer. */
export function asyncAllowsReply(state: AsyncReplyState | undefined): boolean {
  return state === undefined || state === "failed";
}

/** Deterministic ABP input ID for an async reply attempt (`async-reply:<id>`, then `async-retry:<n>:<id>`). */
export function asyncInputId(itemId: string, attempt = 0): string {
  return attempt === 0 ? `async-reply:${itemId}` : `async-retry:${attempt}:${itemId}`;
}

/** Parses the canonical attempt index of an async reply input ID, or `undefined` if it does not match `itemId`. */
export function parseAsyncAttempt(inputId: string, itemId: string): number | undefined {
  if (inputId === asyncInputId(itemId, 0)) return 0;
  const prefix = "async-retry:";
  const suffix = `:${itemId}`;
  if (!inputId.startsWith(prefix) || !inputId.endsWith(suffix)) return undefined;
  const raw = inputId.slice(prefix.length, inputId.length - suffix.length);
  if (!/^[1-9]\d*$/.test(raw)) return undefined;
  const attempt = Number(raw);
  if (!Number.isSafeInteger(attempt) || asyncInputId(itemId, attempt) !== inputId) return undefined;
  return attempt;
}

function pendingInputReplyState(input: PendingInput): AsyncReplyState {
  if (input.state === "delivered") return "answered";
  if (input.state === "queued") return "queued";
  if (input.state === "sending") return "sending";
  if (input.state === "failed") return input.retryable === true ? "retryInQueue" : "failed";
  if (input.state === "cancelled") return "failed";
  return "unconfirmed";
}

/** Authoritative reply states from snapshot items (highest priority) and active pending inputs. */
export function asyncReplyStatesOf(snapshot: SessionSnapshot): Map<string, AsyncReplyState> {
  const states = new Map<string, AsyncReplyState>();
  for (const item of snapshot.items) {
    if (item.hidden || knownItemBody(item.body)?.type !== "user_message") continue;
    const target = asyncReplyTarget(item.ext);
    if (target) states.set(target, "answered");
  }
  for (const input of snapshot.inputs) {
    const target = asyncReplyTarget(input.ext);
    if (!target || states.get(target) === "answered") continue;
    states.set(target, pendingInputReplyState(input));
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

function answerTextOf(question: AsyncQuestionItem, draft: AsyncAnswerDraft | undefined): string {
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

interface AsyncStoreData {
  readonly replyTarget: Readonly<Record<string, { itemId: string; text: string } | undefined>>;
  readonly replyDrafts: Readonly<Record<string, string>>;
  readonly questionDrafts: Readonly<Record<string, AsyncQuestionDraft>>;
  readonly dismissed: Readonly<Record<string, true>>;
  readonly submitting: Readonly<Record<string, true>>;
  readonly errors: Readonly<Record<string, string>>;
  readonly syncedReceipts: Readonly<Record<string, AsyncReplyState>>;
  readonly localReceipts: Readonly<Record<string, AsyncReplyState>>;
  readonly attempts: Readonly<Record<string, number>>;
}

interface AsyncStoreState extends AsyncStoreData {
  openReply(sessionId: string, itemId: string, text: string): void;
  closeReply(sessionId: string): void;
  setReplyDraft(sessionId: string, itemId: string, text: string): void;
  updateQuestion(sessionId: string, itemId: string, count: number, change: (draft: AsyncQuestionDraft) => AsyncQuestionDraft): void;
  dismissQuestion(sessionId: string, itemId: string): void;
  reopenQuestion(sessionId: string, itemId: string): void;
  nextInputId(sessionId: string, itemId: string): string;
  canAnswer(sessionId: string, itemId: string): boolean;
  beginSubmit(sessionId: string, itemId: string): boolean;
  receiveReceipt(sessionId: string, itemId: string, receipt: InputReceipt): boolean;
  closeInput(sessionId: string, inputId: string, itemId: string, cancelled: boolean): void;
  reconcileSnapshot(sessionId: string, snapshot: SessionSnapshot): void;
  failSubmit(sessionId: string, itemId: string, inputId: string, error: string): void;
  clearDomain(hubId: string): void;
  resetForTests(): void;
}

const INITIAL_DATA: AsyncStoreData = {
  replyTarget: {},
  replyDrafts: {},
  questionDrafts: {},
  dismissed: {},
  submitting: {},
  errors: {},
  syncedReceipts: {},
  localReceipts: {},
  attempts: {},
};

function defaultDraft(count: number): AsyncQuestionDraft {
  return { index: 0, folded: false, answers: Array.from({ length: count }, () => EMPTY_ANSWER) };
}

function dropKey<T>(record: Readonly<Record<string, T>>, key: string): Readonly<Record<string, T>> {
  if (!(key in record)) return record;
  const { [key]: _removed, ...rest } = record;
  return rest;
}

function dropPrefix<T>(record: Readonly<Record<string, T>>, prefix: string): Readonly<Record<string, T>> {
  const entries = Object.entries(record);
  if (!entries.some(([k]) => k.startsWith(prefix))) return record;
  return Object.fromEntries(entries.filter(([k]) => !k.startsWith(prefix)));
}

function recordsEqual<T>(a: Readonly<Record<string, T>>, b: Readonly<Record<string, T>>): boolean {
  const aKeys = Object.keys(a);
  if (aKeys.length !== Object.keys(b).length) return false;
  return aKeys.every((k) => Object.hasOwn(b, k) && a[k] === b[k]);
}

function clearDelivered(s: AsyncStoreData, sessionId: string, itemId: string): Partial<AsyncStoreData> {
  const k = asyncKey(sessionId, itemId);
  return {
    replyDrafts: dropKey(s.replyDrafts, k),
    questionDrafts: dropKey(s.questionDrafts, k),
    errors: dropKey(s.errors, k),
    dismissed: dropKey(s.dismissed, k),
    replyTarget: s.replyTarget[sessionId]?.itemId === itemId ? dropKey(s.replyTarget, sessionId) : s.replyTarget,
  };
}

function terminalAttemptsOf(sessionId: string, snapshot: SessionSnapshot, states: ReadonlyMap<string, AsyncReplyState>): Map<string, number> {
  const next = new Map<string, number>();
  for (const input of snapshot.inputs) {
    const target = asyncReplyTarget(input.ext);
    if (!target || states.get(target) === "answered") continue;
    const terminal = (input.state === "failed" && input.retryable !== true) || input.state === "cancelled";
    if (!terminal) continue;
    const attempt = parseAsyncAttempt(input.id, target);
    if (attempt === undefined) continue;
    const k = asyncKey(sessionId, target);
    next.set(k, Math.max(next.get(k) ?? 0, attempt + 1));
  }
  return next;
}

function applyClosedInput(s: AsyncStoreData, sessionId: string, inputId: string, itemId: string, cancelled: boolean): Partial<AsyncStoreData> | null {
  const k = asyncKey(sessionId, itemId);
  if (s.syncedReceipts[k] === "answered" || s.localReceipts[k] === "answered") return null;
  const attempt = parseAsyncAttempt(inputId, itemId);
  if (attempt === undefined || attempt < (s.attempts[k] ?? 0)) return null;
  return {
    attempts: { ...s.attempts, [k]: attempt + 1 },
    syncedReceipts: dropKey(s.syncedReceipts, k),
    localReceipts: cancelled ? dropKey(s.localReceipts, k) : { ...s.localReceipts, [k]: "failed" },
    errors: cancelled ? dropKey(s.errors, k) : { ...s.errors, [k]: "failed" },
  };
}

function reconcileState(s: AsyncStoreData, sessionId: string, snapshot: SessionSnapshot): AsyncStoreData | Partial<AsyncStoreData> {
  const states = asyncReplyStatesOf(snapshot);
  const syncedReceipts: Record<string, AsyncReplyState> = { ...dropPrefix(s.syncedReceipts, `${sessionId}/`) };
  let localReceipts = s.localReceipts;
  let replyDrafts = s.replyDrafts;
  let questionDrafts = s.questionDrafts;
  let errors = s.errors;
  let dismissed = s.dismissed;
  let replyTarget = s.replyTarget;
  let attempts = s.attempts;

  for (const [itemId, state] of states) {
    const k = asyncKey(sessionId, itemId);
    syncedReceipts[k] = state;
    localReceipts = dropKey(localReceipts, k);
    if (!asyncAllowsReply(state) && replyTarget[sessionId]?.itemId === itemId) replyTarget = dropKey(replyTarget, sessionId);
    if (state === "answered") {
      replyDrafts = dropKey(replyDrafts, k);
      questionDrafts = dropKey(questionDrafts, k);
      errors = dropKey(errors, k);
      dismissed = dropKey(dismissed, k);
    } else if (state !== "failed") {
      errors = dropKey(errors, k);
    }
  }

  for (const [k, nextAttempt] of terminalAttemptsOf(sessionId, snapshot, states)) {
    if (nextAttempt > (attempts[k] ?? 0)) attempts = { ...attempts, [k]: nextAttempt };
  }

  const unchanged =
    recordsEqual(s.syncedReceipts, syncedReceipts) &&
    localReceipts === s.localReceipts &&
    replyDrafts === s.replyDrafts &&
    questionDrafts === s.questionDrafts &&
    errors === s.errors &&
    dismissed === s.dismissed &&
    replyTarget === s.replyTarget &&
    attempts === s.attempts;
  if (unchanged) return s;
  return { syncedReceipts, localReceipts, replyDrafts, questionDrafts, errors, dismissed, replyTarget, attempts };
}

function applyReceipt(s: AsyncStoreData, sessionId: string, itemId: string, receipt: InputReceipt): { patch: Partial<AsyncStoreData>; ok: boolean } {
  const k = asyncKey(sessionId, itemId);
  const submitting = dropKey(s.submitting, k);
  if (receipt.input_id !== asyncInputId(itemId, s.attempts[k] ?? 0)) return { patch: { submitting }, ok: false };
  const synced = s.syncedReceipts[k];
  if (synced !== undefined && !asyncAllowsReply(synced)) {
    return { patch: { submitting }, ok: synced === "answered" || synced === "queued" || synced === "sending" };
  }
  if (receipt.state === "failed" || receipt.state === "cancelled") {
    return { patch: { submitting, ...(applyClosedInput(s, sessionId, receipt.input_id, itemId, receipt.state === "cancelled") ?? {}) }, ok: false };
  }
  if (receipt.state === "delivered") {
    return { patch: { submitting, ...clearDelivered(s, sessionId, itemId), localReceipts: { ...s.localReceipts, [k]: "answered" } }, ok: true };
  }
  const replyTarget = s.replyTarget[sessionId]?.itemId === itemId ? dropKey(s.replyTarget, sessionId) : s.replyTarget;
  if (receipt.state === "queued" || receipt.state === "sending") {
    const next: AsyncReplyState = receipt.state === "queued" ? "queued" : "sending";
    return { patch: { submitting, errors: dropKey(s.errors, k), replyTarget, localReceipts: { ...s.localReceipts, [k]: next } }, ok: true };
  }
  // `unknown` or unrecognized receipt state: preserve draft & selections, never treat as success.
  return { patch: { submitting, errors: dropKey(s.errors, k), replyTarget, localReceipts: { ...s.localReceipts, [k]: "unconfirmed" } }, ok: false };
}

function applyFailSubmit(s: AsyncStoreData, sessionId: string, itemId: string, inputId: string, error: string): Partial<AsyncStoreData> {
  const k = asyncKey(sessionId, itemId);
  const submitting = dropKey(s.submitting, k);
  if (inputId !== asyncInputId(itemId, s.attempts[k] ?? 0) || !asyncAllowsReply(s.syncedReceipts[k] ?? s.localReceipts[k])) return { submitting };
  return { submitting, errors: { ...s.errors, [k]: error } };
}

function clearDomainData(s: AsyncStoreData, hubId: string): Partial<AsyncStoreData> {
  const prefix = `${hubId}/`;
  return {
    replyTarget: dropPrefix(s.replyTarget, prefix),
    replyDrafts: dropPrefix(s.replyDrafts, prefix),
    questionDrafts: dropPrefix(s.questionDrafts, prefix),
    dismissed: dropPrefix(s.dismissed, prefix),
    submitting: dropPrefix(s.submitting, prefix),
    errors: dropPrefix(s.errors, prefix),
    syncedReceipts: dropPrefix(s.syncedReceipts, prefix),
    localReceipts: dropPrefix(s.localReceipts, prefix),
    attempts: dropPrefix(s.attempts, prefix),
  };
}

export const useAsyncState = create<AsyncStoreState>()((set, get) => ({
  ...INITIAL_DATA,
  openReply: (sessionId, itemId, text) => set((s) => ({ replyTarget: { ...s.replyTarget, [sessionId]: { itemId, text } }, errors: dropKey(s.errors, asyncKey(sessionId, itemId)) })),
  closeReply: (sessionId) => set((s) => ({ replyTarget: dropKey(s.replyTarget, sessionId) })),
  setReplyDraft: (sessionId, itemId, text) => {
    const k = asyncKey(sessionId, itemId);
    set((s) => ({ replyDrafts: { ...s.replyDrafts, [k]: text }, errors: dropKey(s.errors, k) }));
  },
  updateQuestion: (sessionId, itemId, count, change) => {
    const k = asyncKey(sessionId, itemId);
    set((s) => {
      const current = s.questionDrafts[k] ?? defaultDraft(count);
      const padded = current.answers.length === count ? current : { ...current, answers: Array.from({ length: count }, (_, i) => current.answers[i] ?? EMPTY_ANSWER) };
      return { questionDrafts: { ...s.questionDrafts, [k]: change(padded) }, errors: dropKey(s.errors, k) };
    });
  },
  dismissQuestion: (sessionId, itemId) => {
    const k = asyncKey(sessionId, itemId);
    set((s) => ({ dismissed: { ...s.dismissed, [k]: true }, errors: dropKey(s.errors, k) }));
  },
  reopenQuestion: (sessionId, itemId) => {
    const k = asyncKey(sessionId, itemId);
    set((s) => {
      const current = s.questionDrafts[k];
      return { dismissed: dropKey(s.dismissed, k), ...(current ? { questionDrafts: { ...s.questionDrafts, [k]: { ...current, folded: false } } } : {}) };
    });
  },
  nextInputId: (sessionId, itemId) => asyncInputId(itemId, get().attempts[asyncKey(sessionId, itemId)] ?? 0),
  canAnswer: (sessionId, itemId) => {
    const s = get();
    const k = asyncKey(sessionId, itemId);
    return asyncAllowsReply(s.syncedReceipts[k] ?? s.localReceipts[k]);
  },
  beginSubmit: (sessionId, itemId) => {
    const k = asyncKey(sessionId, itemId);
    const s = get();
    if (s.submitting[k] || !s.canAnswer(sessionId, itemId)) return false;
    set((cur) => ({ submitting: { ...cur.submitting, [k]: true }, errors: dropKey(cur.errors, k) }));
    return true;
  },
  receiveReceipt: (sessionId, itemId, receipt) => {
    let ok = false;
    set((cur) => {
      const res = applyReceipt(cur, sessionId, itemId, receipt);
      ok = res.ok;
      return res.patch;
    });
    return ok;
  },
  closeInput: (sessionId, inputId, itemId, cancelled) => set((s) => applyClosedInput(s, sessionId, inputId, itemId, cancelled) ?? s),
  reconcileSnapshot: (sessionId, snapshot) => set((s) => reconcileState(s, sessionId, snapshot)),
  failSubmit: (sessionId, itemId, inputId, error) => set((s) => applyFailSubmit(s, sessionId, itemId, inputId, error)),
  clearDomain: (hubId) => set((s) => clearDomainData(s, hubId)),
  resetForTests: () => set(INITIAL_DATA),
}));

/** Reconciles a session snapshot's authoritative async reply states into `useAsyncState`. */
export function reconcileAsyncSnapshot(sessionId: string, snapshot: SessionSnapshot): void {
  useAsyncState.getState().reconcileSnapshot(sessionId, snapshot);
}

/** Handles ABP `ClientOutput` `input_closed` (terminal non-retryable failed/cancelled input leaving `snapshot.inputs`). */
export function handleClosedAsyncInput(sessionId: string, input: PendingInput): void {
  const itemId = asyncReplyTarget(input.ext);
  if (!itemId) return;
  if (input.state !== "failed" && input.state !== "cancelled") return;
  if (input.state === "failed" && input.retryable === true) return;
  useAsyncState.getState().closeInput(sessionId, input.id, itemId, input.state === "cancelled");
}

const STEER_FALLBACK_ERRORS = new Set(["not_working", "capability_missing", "method_not_found"]);

export function isAsyncDeliveryUncertain(err: unknown): boolean {
  return err instanceof CoveError && (uncertainDelivery.has(err.name) || err.name === "idempotency_mismatch");
}

/** Validates `CoveError.data.current` on `idempotency_mismatch`, accepting only a receipt matching `inputId` and `itemId`. */
export function existingAsyncReceipt(err: unknown, inputId: string, itemId: string): InputReceipt | undefined {
  if (!(err instanceof CoveError) || err.name !== "idempotency_mismatch") return undefined;
  const parsed = InputReceiptSchema.safeParse(err.data.current);
  if (!parsed.success) return undefined;
  if (parsed.data.input_id !== inputId || asyncReplyTarget(parsed.data.ext) !== itemId) return undefined;
  return parsed.data;
}

export type AsyncDispatch = (args: { inputId: string; parts: readonly [{ type: "text"; text: string }]; ext: Ext; steer: boolean; whenBusy: "queue" | "reject" }) => Promise<InputReceipt>;

export interface SendAsyncReplyArgs {
  readonly sessionId: string;
  readonly itemId: string;
  readonly text: string;
  readonly canSteer: boolean;
  readonly canQueue: boolean;
  readonly working: boolean;
  readonly retryClock?: RetryClock;
  readonly send: AsyncDispatch;
}

async function dispatchWithFallback(dispatch: (steer: boolean) => Promise<InputReceipt>, wantSteer: boolean): Promise<InputReceipt> {
  if (!wantSteer) return dispatch(false);
  try {
    return await dispatch(true);
  } catch (err) {
    const name = err instanceof CoveError ? err.name : "";
    if (!STEER_FALLBACK_ERRORS.has(name)) throw err;
    return dispatch(false);
  }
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
  // The same question may be answered concurrently on two devices. Only confirmed terminal failed/cancelled advances the attempt id.
  const inputId = store.nextInputId(args.sessionId, args.itemId);
  const ext = asyncReplyExt(args.itemId);
  const whenBusy = args.canQueue ? "queue" : "reject";

  try {
    let useSteer = args.working && args.canSteer;
    const dispatch = (steer: boolean) => {
      useSteer = steer;
      return args.send({ inputId, parts, ext, steer, whenBusy });
    };
    const receipt = await sendInput(
      () => dispatchWithFallback(dispatch, useSteer),
      () => {
        const current = useAsyncState.getState();
        return !!current.submitting[asyncKey(args.sessionId, args.itemId)] && current.canAnswer(args.sessionId, args.itemId) && current.nextInputId(args.sessionId, args.itemId) === inputId;
      },
      args.retryClock,
    );
    return useAsyncState.getState().receiveReceipt(args.sessionId, args.itemId, receipt);
  } catch (err) {
    if (!useAsyncState.getState().submitting[asyncKey(args.sessionId, args.itemId)]) return false;
    const existing = existingAsyncReceipt(err, inputId, args.itemId);
    if (existing) return useAsyncState.getState().receiveReceipt(args.sessionId, args.itemId, existing);
    const reason = isAsyncDeliveryUncertain(err) ? "unconfirmed" : errorCodeOf(err);
    useAsyncState.getState().failSubmit(args.sessionId, args.itemId, inputId, reason);
    return false;
  }
}
