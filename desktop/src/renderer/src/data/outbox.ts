// Session-local optimistic messages and their ordered delivery to the domain. Nothing is persisted across a restart.
import { type InputPart, type InputReceipt, knownItemBody } from "@agent-bridge/protocol";
import type { ServiceSwitchReceipt } from "@cove/backend/ops";
import { create } from "zustand";
import { runDetached } from "../../../shared/detached";
import type { Transcript, Turn } from "../conversation";
import { type Picked, putBack, restoreDraft } from "../detail/drafts";
import type { UploadableAttachment } from "./attachments-ops";
import type { SessionFeeds } from "./feeds";
import type { HubDataRuntime } from "./hub";
import { type RetryClock, sendInput, uncertainDelivery } from "./input-retry";
import { CoveError } from "./link";
import { isConfirmedLocalSendFailure } from "./local-send-notice";
import type { ModelChange } from "./model-menu";
import { useOpsState } from "./ops-state";
import { resumeInputQueue, runSlashCommand, sendPrompt } from "./session-actions";
import { switchStamp } from "./switches";
import type { SessionCaps } from "./timeline";
import { scoped, unscoped } from "./view";

interface Switching extends ModelChange {
  /** Keep the draft before automatic image-to-file conversion for a refused switch. */
  readonly text: string;
  readonly files: readonly Picked[];
}

interface SwitchError {
  model: string;
  input: string;
  reason: string;
}

export interface Outgoing {
  readonly switching?: Switching;
  /** Also the `input_id` it goes with. */
  readonly id: string;
  /** As written: an agent command (`/compact`) goes as one. */
  readonly text: string;
  readonly files: readonly Picked[];
  readonly command?: { readonly name: string; readonly args?: string };
  readonly whenBusy: "queue" | "reject";
  /** How the agent takes images (an image part or a file). */
  readonly caps?: SessionCaps;
  readonly at: string;
  readonly accepted?: boolean;
  readonly deliveredAt?: string;
  /** A definite refusal. Keep its bubble outside the delivery queue. */
  readonly final?: boolean;
  readonly inFlight?: boolean;
  readonly queued?: boolean;
  /** The message blocking this queue was discarded. Only an explicit send can release its successor. */
  readonly paused?: boolean;
  readonly parts?: readonly InputPart[];
  readonly item?: string;
  /** Why it did not get through (an error name); absent while it waits. */
  readonly unsent?: string;
}

export interface OutboxNoticeSink {
  failed(key: string, outgoing: Outgoing): void;
  cleared(key: string, inputId: string): void;
  clearDomain(hubId: string): void;
}

export interface OutboxDeps {
  readonly now: () => number;
  readonly runtime: HubDataRuntime;
  readonly upload: (hubId: string, files: readonly UploadableAttachment[], caps: SessionCaps | undefined) => Promise<InputPart[]>;
  readonly retryClock?: RetryClock;
  readonly onNotice?: OutboxNoticeSink;
}

let activeNoticeSink: OutboxNoticeSink | null = null;

/** Registers the runtime's local send-failure notification sink for actions that don't take `OutboxDeps`. */
export function setOutboxNoticeSink(sink: OutboxNoticeSink | null): void {
  activeNoticeSink = sink;
}

function noticeSink(deps?: OutboxDeps): OutboxNoticeSink | null {
  return deps?.onNotice ?? activeNoticeSink;
}

interface InputAction {
  readonly first?: boolean;
  readonly rev?: number;
  readonly dismissed?: boolean;
  readonly retrying?: boolean;
  readonly error?: string;
}

export type InputActions = Readonly<Record<string, InputAction>>;

const useOutbox = create<{
  switched: Readonly<Record<string, readonly ServiceSwitchReceipt[]>>;
  refused: Readonly<Record<string, SwitchError>>;
  bySession: Readonly<Record<string, readonly Outgoing[]>>;
  actions: Readonly<Record<string, InputActions>>;
}>()(() => ({ bySession: {}, actions: {}, switched: {}, refused: {} }));

export function useInputSwitches(key: string) {
  return useOutbox((s) => s.switched[key]);
}

export function recordSwitchRefusal(key: string, failure: SwitchError) {
  useOutbox.setState((s) => ({ refused: { ...s.refused, [key]: failure } }));
}

export function useSwitchError(key: string) {
  return useOutbox((s) => s.refused[key]);
}

// A receipt or snapshot can retire the first prompt before the sessions topic clears pending_switch.
// A later choice of the same model has its own snapshot. Do not keep old snapshots alive.
const consumed = new WeakSet<ModelChange["pending"]>();

function noteSwitch(o: Outgoing) {
  if (o.switching) consumed.add(o.switching.pending);
}

export function useInputActions(key: string): InputActions | undefined {
  return useOutbox((s) => s.actions[key]);
}

function setAction(key: string, id: string, action: InputAction) {
  useOutbox.setState((s) => ({ actions: { ...s.actions, [key]: { ...s.actions[key], [id]: action } } }));
}

/** Local removal only. A late user_message still belongs to the shared history. */
export function dismissInput(key: string, id: string, rev: number): void {
  setAction(key, id, { rev, dismissed: true });
}

/** Only the bridge can distinguish a safe retry from an uncertain write. Never replay an accepted prompt. */
export async function retryInput(runtime: HubDataRuntime, feeds: Pick<SessionFeeds, "refresh"> | null, key: string, id: string, rev: number): Promise<void> {
  const target = unscoped(key);
  if (!target) return;
  const current = useOutbox.getState().actions[key]?.[id];
  if (current?.rev === rev && (current.retrying || current.dismissed)) return;
  const action = { rev, retrying: true };
  setAction(key, id, action);
  try {
    await resumeInputQueue(runtime, key, { input_id: id, expected_rev: rev });
    // The input or queue update, not the RPC reply, resolves the pending state.
  } catch (error) {
    if (useOutbox.getState().actions[key]?.[id] !== action) return;
    const code = error instanceof CoveError ? error.name : "internal";
    setAction(key, id, { rev, error: code });
    if (code === "stale_request") feeds?.refresh(target.hub, target.id);
  }
}

const NONE: readonly Outgoing[] = [];

/** What waits or did not get through for the session, oldest first. */
export function useOutgoing(key: string): readonly Outgoing[] {
  return useOutbox((s) => s.bySession[key] ?? NONE);
}

export function outgoingOf(key: string): readonly Outgoing[] {
  return useOutbox.getState().bySession[key] ?? NONE;
}

function update(key: string, change: (list: readonly Outgoing[]) => readonly Outgoing[]): void {
  useOutbox.setState((s) => {
    const { [key]: list = NONE, ...rest } = s.bySession;
    const next = change(list);
    return { bySession: next.length === 0 ? rest : { ...rest, [key]: next } };
  });
}

const put = (key: string, o: Outgoing) => update(key, (list) => (list.some((x) => x.id === o.id) ? list.map((x) => (x.id === o.id ? o : x)) : [...list, o]));

/** Gone from here: delivered, or deleted (Deleted). */
export function dropOutgoing(key: string, id: string): void {
  noticeSink()?.cleared(key, id);
  update(key, (list) => {
    const removed = list.find((x) => x.id === id);
    const rest = list.filter((x) => x.id !== id);
    if ((removed?.unsent && pendingDelivery(removed)) || removed?.paused) {
      const index = rest.findIndex(pendingDelivery);
      const first = rest[index];
      if (first) rest[index] = { ...first, paused: true };
    }
    return rest;
  });
}

function snapshotOf(deps: OutboxDeps, key: string) {
  const target = unscoped(key);
  return target && deps.runtime.link(target.hub)?.engine?.session(target.id);
}

// Both a snapshot and an RPC reply can arrive first. Keep the same bubble until the snapshot takes over.
function reconcile(deps: OutboxDeps, key: string): void {
  const list = outgoingOf(key);
  const actions = useOutbox.getState().actions[key];
  if (!list.length && !actions) return;
  const snapshot = snapshotOf(deps, key);
  if (!snapshot) return;
  const known = new Set(snapshot.inputs.map((p) => p.id));
  if (actions && Object.keys(actions).some((id) => !known.has(id))) {
    const remaining = Object.entries(actions).filter(([id]) => known.has(id));
    useOutbox.setState((s) => {
      const { [key]: _old, ...rest } = s.actions;
      return { actions: remaining.length ? { ...rest, [key]: Object.fromEntries(remaining) } : rest };
    });
  }
  if (!list.length) return;
  for (const item of snapshot.items) {
    const body = knownItemBody(item.body);
    if (body?.type === "user_message" && body.input_id) known.add(body.input_id);
  }
  const keep = list.filter((o) => !(known.has(o.id) || (o.item && snapshot.items.some((i) => i.id === o.item))));
  if (keep.length !== list.length) {
    const keptIds = new Set(keep.map((o) => o.id));
    // A notification can confirm delivery before the prompt reply.
    for (const o of list) {
      if (!keptIds.has(o.id)) noticeSink(deps)?.cleared(key, o.id);
      if (o.switching && !o.accepted && !keptIds.has(o.id)) noteSwitch(o);
    }
    update(key, () => keep);
  }
}

function pendingDelivery(o: Outgoing) {
  return !o.accepted && !o.final;
}

function head(key: string) {
  return outgoingOf(key).find(pendingDelivery);
}

const active = new Set<string>();

function acknowledged(o: Outgoing, receipt: InputReceipt, now: () => number): Outgoing {
  if (receipt.state === "failed" || receipt.state === "unknown") {
    return { ...o, accepted: true, unsent: receipt.state === "unknown" ? "delivery_unknown" : "send_failed" };
  }
  const delivered = receipt.state === "delivered" && !o.command;
  return { ...o, accepted: true, ...(delivered && { deliveredAt: new Date(now()).toISOString() }), queued: receipt.state === "queued", ...(receipt.item ? { item: receipt.item } : {}) };
}

/** The first prompt is part of session/create. Keep it visible while the new session subscription opens. */
export function rememberFirst(key: string, o: Outgoing, receipt: InputReceipt | undefined, now: () => number): void {
  if (receipt?.state === "cancelled") return;
  if (receipt?.state === "queued") setAction(key, o.id, { first: true });
  const sent = receipt ? acknowledged(o, receipt, now) : { ...o, unsent: "delivery_unknown" };
  put(key, { ...sent, queued: false });
}

async function deliver(deps: OutboxDeps, key: string, hub: string, message: Outgoing) {
  let o = message;
  if (o.queued) put(key, { ...o, inFlight: true });
  try {
    if (!o.command && !o.parts) {
      const files = await deps.upload(hub, o.files, o.caps);
      if (head(key)?.id !== o.id) return;
      // A replay must carry exactly the same refs, even after an ambiguous timeout.
      o = { ...o, parts: [...(o.text ? [{ type: "text" as const, text: o.text }] : []), ...files] };
    }
    const receipt = o.command
      ? await runSlashCommand(deps.runtime, key, o.command.name, o.command.args, { inputId: o.id })
      : await sendInput(
          () => sendPrompt(deps.runtime, key, o.parts ?? [], { whenBusy: o.whenBusy, inputId: o.id }),
          () => head(key)?.id === o.id,
          deps.retryClock,
        );
    const record = switchStamp(receipt.ext, o.id);
    if (record && deps.runtime.link(hub)) useOutbox.setState((s) => ({ switched: { ...s.switched, [key]: [...(s.switched[key] ?? []).filter((old) => old.id !== record.id), record] } }));
    if (head(key)?.id !== o.id) return;
    if (receipt.state === "cancelled") dropOutgoing(key, o.id);
    else {
      if (receipt.state === "delivered" || receipt.state === "queued") noteSwitch(o);
      noticeSink(deps)?.cleared(key, o.id);
      put(key, acknowledged(o, receipt, deps.now));
    }
    reconcile(deps, key);
  } catch (error) {
    if (head(key)?.id !== o.id) return;
    return deliveryFailed(deps, key, o, error);
  }
}

function deliveryFailed(deps: OutboxDeps, key: string, o: Outgoing, error: unknown) {
  const name = error instanceof CoveError ? error.name : "internal";
  if (error instanceof CoveError && name === "conflict" && error.data.reason === "topic_moving") {
    const { text, files } = o.switching ?? o;
    restoreDraft(key, text, [...files]);
    dropOutgoing(key, o.id);
    useOpsState.getState().setError(key, "send_failed");
    return name;
  }
  if (name === "service_switch_failed") {
    // The hub explicitly refused the switch before sending the message. Do not retry it as a queued prompt.
    const { text, files } = o.switching ?? o;
    noteSwitch(o);
    const reason = error instanceof CoveError && typeof error.data.reason === "string" ? error.data.reason : name;
    putBack(key, text, [...files]);
    recordSwitchRefusal(key, { input: o.id, model: o.switching?.model ?? "", reason });
    dropOutgoing(key, o.id);
    return name;
  }
  // A lost reply is not a rejection. Keep its id and let only the user decide to retry.
  if (error instanceof CoveError && !error.retryable && !uncertainDelivery.has(name) && name !== "not_connected") {
    const failed: Outgoing = { ...o, final: true, unsent: name };
    put(key, failed);
    if (isConfirmedLocalSendFailure(failed)) noticeSink(deps)?.failed(key, failed);
    return;
  }
  const next: Outgoing = name === "not_connected" ? o : { ...o, unsent: name };
  put(key, next);
  if (isConfirmedLocalSendFailure(next)) noticeSink(deps)?.failed(key, next);
  return name;
}

/** One request at a time per session. A retryable failure or an uncertain outcome stops this queue, including across reconnects. */
async function drain(deps: OutboxDeps, key: string): Promise<void> {
  const hub = unscoped(key)?.hub;
  if (!hub || active.has(key)) return;
  active.add(key);
  try {
    while (deps.runtime.link(hub)?.ready) {
      const o = head(key);
      // After acceptance the shared queue enforces ordering, even if an old unknown input remains.
      if (!o || o.paused || o.unsent) return;
      if (await deliver(deps, key, hub, o)) break;
    }
  } finally {
    active.delete(key);
  }
}

export async function submitOutgoing(deps: OutboxDeps, key: string, o: Outgoing): Promise<void> {
  useOpsState.getState().clearError(key);
  const list = outgoingOf(key);
  if (list.some((x) => x.id === o.id)) return;
  const pending = o.switching?.pending;
  if (pending && (consumed.has(pending) || list.some((x) => !x.final && x.switching?.pending === pending))) {
    const { switching: _change, ...prompt } = o;
    o = prompt;
  }
  if (useOutbox.getState().refused[key])
    useOutbox.setState((s) => {
      const { [key]: _old, ...refused } = s.refused;
      return { refused };
    });
  put(key, head(key) ? { ...o, queued: true } : o);
  await drain(deps, key);
}

export async function resendOutgoing(deps: OutboxDeps, key: string, id: string): Promise<void> {
  const was = head(key);
  if (!(was?.unsent || was?.paused) || was.id !== id) return;
  noticeSink(deps)?.cleared(key, id);
  const { unsent: _unsent, paused: _paused, ...o } = was;
  put(key, { ...o, queued: false });
  await drain(deps, key);
}

async function flushOutgoing(deps: OutboxDeps, hubId: string): Promise<void> {
  for (const key of Object.keys(useOutbox.getState().bySession)) {
    if (unscoped(key)?.hub === hubId) await drain(deps, key);
  }
}

export function expireOutgoing(hubId: string, sink?: OutboxNoticeSink): void {
  for (const key of Object.keys(useOutbox.getState().bySession)) {
    const first = head(key);
    if (unscoped(key)?.hub === hubId && first && !first.paused && !first.unsent && !active.has(key)) {
      const failed: Outgoing = { ...first, unsent: "delivery_timeout" };
      put(key, failed);
      if (isConfirmedLocalSendFailure(failed)) (sink ?? activeNoticeSink)?.failed(key, failed);
    }
  }
}

/** The domain is gone (left or unpaired): nothing of it is kept here, nor sent should it come back. */
export function clearDomainOutgoing(hubId: string): void {
  noticeSink()?.clearDomain(hubId);
  useOutbox.setState((s) => ({
    refused: Object.fromEntries(Object.entries(s.refused).filter(([key]) => unscoped(key)?.hub !== hubId)),
    switched: Object.fromEntries(Object.entries(s.switched).filter(([key]) => unscoped(key)?.hub !== hubId)),
    bySession: Object.fromEntries(Object.entries(s.bySession).filter(([key]) => unscoped(key)?.hub !== hubId)),
    actions: Object.fromEntries(Object.entries(s.actions).filter(([key]) => unscoped(key)?.hub !== hubId)),
  }));
}

/** The domains something waits for. */
export function waitingHubs(): string[] {
  const hubs = Object.entries(useOutbox.getState().bySession).flatMap(([key]) => (head(key) && !head(key)?.paused && !head(key)?.unsent ? [unscoped(key)?.hub ?? ""] : []));
  return [...new Set(hubs)].filter((h) => h !== "");
}

/** Calls `listener` whenever what is held here changes. */
export function subscribeOutgoing(listener: () => void): () => void {
  return useOutbox.subscribe(listener);
}

/** Sends what waits for a domain each time its link is ready again. */
export function watchOutgoing(deps: OutboxDeps): () => void {
  const ready = (hubId: string) => deps.runtime.store.getState().domains[hubId]?.ready === true;
  const unwatch = deps.runtime.onEngine((hubId, output) => {
    if (output.type !== "session_changed") return;
    const key = scoped(hubId, output.session);
    const previous = head(key);
    reconcile(deps, key);
    // A late confirmation can unblock later drafts even when no local request is outstanding.
    if (previous?.unsent && head(key)?.id !== previous.id) runDetached("outbox.confirmed", drain(deps, key));
  });
  const unsubscribe = deps.runtime.store.subscribe((s, prev) => {
    for (const hubId of Object.keys(s.domains)) {
      if (ready(hubId) && prev.domains[hubId]?.ready !== true && waitingHubs().includes(hubId)) runDetached("outbox.flush", flushOutgoing(deps, hubId));
    }
  });
  return () => {
    unwatch();
    unsubscribe();
  };
}

export function outgoingTurn(o: Outgoing): Turn {
  const attachments = o.files.map(({ name, size, image, asFile, url, mime, ref, hubId }) => ({
    name,
    size,
    ...(image && !asFile ? { image } : {}),
    ...(url ? { url } : {}),
    ...(mime ? { mime } : {}),
    ...(ref && hubId ? { ref, hubId } : {}),
  }));
  return {
    key: `input:${o.id}`,
    from: { kind: "you", device: "", at: o.at },
    text: o.text,
    ...(attachments.length > 0 ? { attachments } : {}),
    ...(o.unsent === undefined ? { sending: true } : { unsent: { code: o.unsent, id: o.id, ...(o.accepted || o.final ? { canRetry: false } : {}) } }),
  };
}

/** A delivered receipt can arrive before the user_message or even the first snapshot. */
export function outgoingTranscript(list: readonly Outgoing[]): Transcript {
  const visible = list.filter((o) => !o.queued || o.unsent);
  const since = visible.findLast((o) => o.deliveredAt)?.deliveredAt;
  return { turns: visible.map(outgoingTurn), ...(since && { working: { kind: "think", since } }) };
}
