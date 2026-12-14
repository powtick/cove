// Local writes belong to one domain, session and timeline generation. An RPC result is not a task state.
import { knownItemBody } from "@agent-bridge/protocol";
import { createStore } from "zustand/vanilla";
import { ownerOf } from "../background/projection";
import type { Work } from "../background/state";
import type { HubDataRuntime } from "./hub";
import { CoveError } from "./link";
import { isRetryableReason } from "./messages";
import { sendAgentMessage, stopBackground } from "./session-actions";
import { unscoped } from "./view";

type Pending = Pick<Work, "stops" | "batch" | "messages" | "errors"> & {
  epoch: number;
  // Stop requests can outlive the target. A later run with the same id must not inherit the error.
  requests: Map<string | undefined, string>;
  through: number;
};

function pendingOf(work: Work, epoch: number): Pending {
  const { stops, batch, messages, errors } = work;
  return { stops, batch, messages, errors, epoch, through: work.items.at(-1)?.pos ?? 0, requests: new Map() };
}

const reason = (error: unknown) => (error instanceof CoveError ? error.name : "internal");

export function attachPending(work: Work | undefined, pending: Pending | undefined) {
  if (!work || !pending || work.epoch !== pending.epoch) return;
  const { stops, batch, messages, errors } = pending;
  Object.assign(work, { stops, batch, messages, errors });
}

/** Position is monotone within an epoch. Backfill and unrelated conversations cannot acknowledge a send. */
function deliveries(work: Work, pending: Pending) {
  if (!pending.messages.size) return;
  for (const item of work.items) {
    if (item.pos <= pending.through) continue;
    const body = knownItemBody(item.body);
    if (body?.type !== "user_message") continue;
    const owner = ownerOf(item, work);
    if (!owner) continue;
    for (const [key, message] of pending.messages) {
      if (message.agent !== owner || message.text !== body.text || (message.error && !message.retryable)) continue;
      pending.messages.delete(key);
      break;
    }
  }
  pending.through = Math.max(pending.through, work.items.at(-1)?.pos ?? 0);
}

export class BackgroundActions {
  readonly store = createStore<ReadonlyMap<string, Pending>>()(() => new Map());
  readonly #runtime: HubDataRuntime;

  constructor(runtime: HubDataRuntime) {
    this.#runtime = runtime;
    runtime.onDropped((hub) => this.clearDomain(hub));
  }

  #publish(session: string, p: Pending) {
    const next = new Map(this.store.getState());
    if (!p.stops.size && !p.batch.size && !p.messages.size && !p.errors.size) next.delete(session);
    else next.set(session, { ...p });
    this.store.setState(next, true);
  }

  clearDomain(hub: string) {
    this.store.setState(new Map([...this.store.getState()].filter(([key]) => unscoped(key)?.hub !== hub)), true);
  }

  observe(session: string, epoch: number, work: Work | undefined) {
    const p = this.store.getState().get(session);
    if (!p) return;
    if (p.epoch !== epoch || !work) {
      const next = new Map(this.store.getState());
      next.delete(session);
      this.store.setState(next, true);
      return;
    }
    const size = p.stops.size + p.batch.size + p.messages.size + p.errors.size;
    deliveries(work, p);
    for (const id of p.stops) {
      if (work.byId.get(id)?.active) continue;
      p.stops.delete(id);
      p.requests.delete(id);
    }
    for (const id of p.batch) if (!work.byId.get(id)?.active) p.batch.delete(id);
    if (!p.batch.size) p.requests.delete(undefined);
    for (const id of p.errors.keys()) if (!(id ? work.byId.get(id)?.active : work.shells.length)) p.errors.delete(id);
    if (size !== p.stops.size + p.batch.size + p.messages.size + p.errors.size) this.#publish(session, p);
  }

  #pending(work: Work) {
    const previous = this.store.getState().get(work.session);
    if (work.epoch === undefined || (previous && previous.epoch !== work.epoch)) return;
    return previous ?? pendingOf(work, work.epoch);
  }

  async send(work: Work, agent: string, text: string, key: string, at: string) {
    const p = this.#pending(work);
    if (!p) return;
    const prior = p.messages.get(key);
    if (prior && (!prior.retryable || prior.agent !== agent || prior.text !== text)) return;
    if (!p.messages.size) p.through = work.items.at(-1)?.pos ?? p.through;
    if (!work.message(agent, text, key)) return;
    const message = p.messages.get(key);
    if (!message) return;
    message.at = prior?.at ?? at;
    this.#publish(work.session, p);
    try {
      const receipt = await sendAgentMessage(this.#runtime, work.session, agent, text, key);
      message.queued = receipt.state === "queued";
    } catch (error) {
      message.queued = false;
      message.error = reason(error);
      message.retryable = error instanceof CoveError && (error.retryable || isRetryableReason(error.name));
    }
    const current = this.store.getState().get(work.session);
    if (current?.messages.get(key) === message) this.#publish(work.session, current);
  }

  async stop(work: Work, task: string | undefined, key: string) {
    const p = this.#pending(work);
    if (!p || !work.stop(task, key)) return;
    p.requests.set(task, key);
    this.#publish(work.session, p);
    try {
      await stopBackground(this.#runtime, work.session, task, key);
    } catch (error) {
      const current = this.store.getState().get(work.session);
      if (!current || current.requests.get(task) !== key) return;
      current.requests.delete(task);
      current.errors.set(task, reason(error));
      if (task) current.stops.delete(task);
      else current.batch.clear();
      this.#publish(work.session, current);
    }
  }
}
