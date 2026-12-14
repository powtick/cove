/**
 * What every stateful terminal decoder keeps and does the same way, to be
 * held by a decoder (composition): the output of the current call, the
 * events a rewind holds back for the next call, the items and interactions
 * already emitted (so an unchanged one is not sent again), and the
 * session's activity. The agent-specific rules stay in the decoder.
 */
import {
  type Actor,
  type BackgroundTask,
  EPOCH,
  type Event,
  type Ext,
  type Interaction,
  type Item,
  type ItemBody,
  interactionOpen,
  isJsonObject,
  jsonEqual,
  type RawRecord,
  type Resolution,
  type SessionState,
  type ToolStatus,
} from "@agent-bridge/protocol";

import { BackgroundWork } from "./background.js";
import { type DecodeOutput, OutputCollector, recordObject, sourceOf } from "./decoder.js";

/** The session state a decoder reports: the bridge owns `presence`, `since` and `fresh`. */
export type ActivityState = Omit<SessionState, "presence" | "since" | "fresh">;

/** One piece of background work, by its id in the decoder's own table. */
export type { BackgroundTask };

/** A dialog read from the screen: the interaction it shows, and the option last selected on it. */
export interface ScreenDialogRef {
  readonly interaction: string;
  selected?: string | undefined;
}

/**
 * What a record of a client's answer did ({@link DecoderCore.clientAnswer}):
 * `answered` settled the interaction as the client did (`changed` when that
 * changed it); `failed` let what the agent or the terminal said meanwhile
 * through, and `gone` are the screen dialogs that showed it and left the
 * screen while the answer was typed, for the decoder to settle.
 */
export type ClientAnswer =
  | { readonly action: "answered"; readonly interaction: Interaction; readonly resolution: Resolution; readonly changed: boolean }
  | { readonly action: "failed"; readonly interaction: string; readonly gone: readonly ScreenDialogRef[] };

export class DecoderCore {
  /** The output of the current call (`begin` starts a new one). */
  out = new OutputCollector();
  /** Items emitted so far, by id. */
  readonly items = new Map<string, Item>();
  readonly #interactions = new Map<string, Interaction>();
  /** The open ones (a view of the map, in the order they opened), so a record does not scan every interaction ever seen. */
  readonly #open = new Map<string, Interaction>();
  #activity: ActivityState = { activity: "unknown" };
  #state: ActivityState = { activity: "unknown" };
  /** Events held back until the rewind before them took effect. */
  #deferred: Event[] = [];
  /** Where in this call's output the events of the new epoch start (after a rewind). */
  #deferFrom: number | undefined;

  constructor(
    readonly name: string,
    readonly version: string,
    readonly work = new BackgroundWork(),
  ) {}

  /** A new call (`decode` or `tick`): a fresh output, the events held back by a rewind first. */
  begin(): void {
    this.out = new OutputCollector();
    if (this.#deferred.length === 0) return;
    this.out.events.push(...this.#deferred);
    this.#deferred = [];
  }

  emit(event: Event): void {
    this.out.events.push(event);
  }

  /** What is emitted from now on in this call belongs to the new epoch (after a rewind): it goes out with the next call. */
  deferRest(): void {
    this.#deferFrom = this.out.events.length;
  }

  /** Ends a call. `timers` are the decoder's pending deadlines; events held back ask for a call at `now_ms`. */
  finish(now_ms: number, timers: readonly (number | undefined)[] = []): DecodeOutput {
    if (this.work.dirty) this.setState(this.#activity);
    if (this.#deferFrom !== undefined) {
      this.#deferred.push(...this.out.events.splice(this.#deferFrom));
      this.#deferFrom = undefined;
    }
    const times = timers.filter((t) => t !== undefined);
    if (this.#deferred.length > 0) times.push(now_ms);
    const out = this.out.result();
    return times.length === 0 ? out : { ...out, wake_at: Math.min(...times) };
  }

  // ------------------------------------------------------------------ items

  /** Where an item comes from: this decoder, the record's channel, and the records it was decoded from. */
  source(record: RawRecord, records: number[] = [record.seq]): Item["source"] {
    return { ...sourceOf({ name: this.name }, this.version, record), records };
  }

  newItem(id: string, turn: string, actor: Actor, body: ItemBody, fallback: string, record: RawRecord, at: string, extra: Partial<Item> = {}): Item {
    return { id, turn, pos: 0, rev: 1, actor, created_at: at, final: true, fallback, body, source: this.source(record), ...extra };
  }

  /** Emits an item that is new or changed (`item_added` or `item_updated`); an unchanged one is not sent again. */
  put(item: Item): void {
    const known = this.items.get(item.id);
    if (known && jsonEqual(known, item)) return;
    this.work.observe(item);
    this.items.set(item.id, item);
    this.emit(known ? { type: "item_updated", item } : { type: "item_added", item });
  }

  // ------------------------------------------------------------------ interactions

  interaction(id: string): Interaction | undefined {
    return this.#interactions.get(id);
  }

  hasInteraction(id: string): boolean {
    return this.#interactions.has(id);
  }

  /** The interactions still waiting, in the order they opened. */
  openInteractions(): Interaction[] {
    return [...this.#open.values()];
  }

  /** A confirmed stop belongs to one child, across turns. Independent background calls keep their own lifetimes. */
  cancelChild<T extends { actor: Actor; status: ToolStatus; background?: string | boolean | undefined; ended_at?: string | undefined }>(
    id: string,
    at: string,
    calls: Iterable<T>,
    publish: (call: T) => void,
    resolve: (card: Interaction, resolution: Resolution) => void,
  ): void {
    for (const call of calls) {
      if (call.actor.id !== id || call.background || (call.status !== "running" && call.status !== "pending")) continue;
      call.status = "cancelled";
      call.ended_at ??= at;
      publish(call);
    }
    for (const card of this.openInteractions()) {
      if (card.subagent?.id !== id) continue;
      this.forgetScreenDialogs(card.id);
      resolve(card, { outcome: "cancelled", cancel_reason: "interrupted", by: { route: "agent" }, default: true, at });
    }
  }

  /** Opens an interaction, with the timeline item that shows it. Returns false when it was opened before. */
  openInteraction(interaction: Interaction, seq: number): boolean {
    if (this.#interactions.has(interaction.id)) return false;
    this.#keep(interaction);
    this.emit({ type: "interaction_opened", interaction });
    const record: RawRecord = { seq, channel: interaction.source.channel, data: { text: "" } };
    this.put(
      this.newItem(`i-${interaction.id}`, interaction.turn, { kind: "system" }, { type: "interaction", interaction: interaction.id } as ItemBody, interaction.prompt, record, interaction.created_at),
    );
    return true;
  }

  /** Emits an interaction that changed. Returns false when nothing changed. */
  updateInteraction(next: Interaction): boolean {
    const known = this.#interactions.get(next.id);
    if (known && jsonEqual(known, next)) return false;
    this.#keep(next);
    this.emit({ type: "interaction_updated", interaction: next });
    return true;
  }

  #keep(interaction: Interaction): void {
    this.#interactions.set(interaction.id, interaction);
    if (interactionOpen(interaction.state)) this.#open.set(interaction.id, interaction);
    else this.#open.delete(interaction.id);
  }

  // ------------------------------------------------------------------ a client's answer in flight

  /**
   * Interactions a client's answer is being typed for, with what the agent or
   * the terminal said about each meanwhile (held until the answer's record).
   */
  readonly #answering = new Map<string, (() => void) | undefined>();
  /** Dialogs read from the screen, by the rule that found them. */
  readonly screenDialogs = new Map<string, ScreenDialogRef>();
  /** Whether the last screen showed a dialog (the decoder sets it). */
  dialogShown = false;

  /** Whether a client's answer to the interaction is being typed. */
  answering(id: string): boolean {
    return this.#answering.has(id);
  }

  /**
   * While a client's answer to `id` is being typed, holds `later` (what the
   * agent or the terminal said about the interaction) and returns true: the
   * answer's `answered` record drops it, `failed` runs it. Otherwise returns
   * false, and the caller settles the interaction now.
   */
  holdWhileAnswering(id: string, later: () => void): boolean {
    if (!this.#answering.has(id)) return false;
    this.#answering.set(id, later);
    return true;
  }

  /**
   * Settles an interaction as the agent or the terminal did it, with `ext`
   * (the client answer's, when a client answered), unless a client's answer
   * is being typed ({@link holdWhileAnswering}). `settled` runs once it took
   * effect, told whether the interaction changed.
   */
  resolve(interaction: Interaction, resolution: Resolution, ext: Ext | undefined, settled?: (changed: boolean) => void): void {
    if (this.holdWhileAnswering(interaction.id, () => this.resolve(interaction, resolution, ext, settled))) return;
    const changed = this.updateInteraction({ ...interaction, state: resolution.outcome === "cancelled" ? "cancelled" : "resolved", resolution: ext ? { ...resolution, ext } : resolution });
    settled?.(changed);
  }

  /**
   * An `input` record of a client's answer (it names an interaction, no
   * input): a step of it holds what the agent or the terminal says about the
   * interaction; `failed` (the answer did not reach the agent) lets that
   * through, and the screen dialogs that showed it are gone unless a dialog
   * is on screen; `answered` drops it and settles the interaction as the
   * client did, so decoding again gives the same resolution.
   */
  clientAnswer(record: RawRecord): ClientAnswer | undefined {
    const data = recordObject(record);
    const id = typeof data.interaction === "string" ? data.interaction : undefined;
    if (id === undefined || typeof data.input_id === "string") return undefined;
    if (data.action === "failed") {
      const held = this.#answering.get(id);
      this.#answering.delete(id);
      held?.();
      return { action: "failed", interaction: id, gone: this.dialogShown ? [] : this.forgetScreenDialogs(id) };
    }
    if (data.action !== "answered") {
      if (!this.#answering.has(id)) this.#answering.set(id, undefined);
      return undefined;
    }
    this.#answering.delete(id);
    const resolution = isJsonObject(data.resolution) ? (data.resolution as unknown as Resolution) : undefined;
    const interaction = this.interaction(id);
    if (!resolution || !interaction || !interactionOpen(interaction.state)) return undefined;
    this.forgetScreenDialogs(id);
    const changed = this.updateInteraction({ ...interaction, state: resolution.outcome === "cancelled" ? "cancelled" : "resolved", resolution });
    return { action: "answered", interaction, resolution, changed };
  }

  /** Forgets the screen dialogs that showed `id` (it settled another way); returns them. */
  forgetScreenDialogs(id: string): ScreenDialogRef[] {
    const gone: ScreenDialogRef[] = [];
    for (const [rule, known] of [...this.screenDialogs]) {
      if (known.interaction !== id) continue;
      this.screenDialogs.delete(rule);
      gone.push(known);
    }
    return gone;
  }

  /** The screen shows no dialog: the screen dialogs that left it, forgotten here, except those a client's answer is typed for. */
  screenDialogsGone(): ScreenDialogRef[] {
    const gone: ScreenDialogRef[] = [];
    for (const [rule, known] of [...this.screenDialogs]) {
      if (this.#answering.has(known.interaction)) continue;
      this.screenDialogs.delete(rule);
      gone.push(known);
    }
    return gone;
  }

  /** Forgets the items and interactions of turns a rewind removed. */
  dropTurns(gone: ReadonlySet<string>): void {
    for (const [id, item] of this.items) if (gone.has(item.turn)) this.items.delete(id);
    this.work.drop(this.items);
    for (const [id, interaction] of this.#interactions) {
      if (!gone.has(interaction.turn)) continue;
      this.#interactions.delete(id);
      this.#open.delete(id);
    }
  }

  // ------------------------------------------------------------------ the session's activity

  get state(): ActivityState {
    return this.#state;
  }

  /** Reports a state that changed (`session_updated`); the same state again sends nothing. */
  setState(next: ActivityState): void {
    this.#activity = next;
    next = { ...next, ...this.work.snapshot() };
    if (jsonEqual(next, this.#state)) return;
    this.#state = next;
    this.emit({ type: "session_updated", patch: { state: { ...next, presence: "live", since: EPOCH, fresh: true } as SessionState } });
  }

  working(evidence: string, turn: string | undefined): void {
    this.setState({ activity: "working", ...(turn ? { turn } : {}), evidence });
  }

  /** Waiting on the person for an interaction of `kind`. */
  waiting(kind: Interaction["kind"], evidence: string, turn: string | undefined): void {
    this.setState({ activity: "waiting", waiting_on: kind, ...(turn ? { turn } : {}), evidence });
  }

  idle(evidence: string): void {
    this.setState({ activity: "idle", evidence });
  }
}
