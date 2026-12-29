/**
 * One session's timeline as the bridge keeps it in memory: the session
 * object, where the event stream stands (`{epoch, seq}`), and small indexes
 * of turns, items, interactions and pending inputs. Item contents are not
 * kept: they are in the store's projection, which snapshots and history
 * pages are read from.
 *
 * Every change goes through {@link Timeline.append}, which numbers the
 * event, sets the sort keys and versions the bridge owns (`pos`, `rev`),
 * bounds long texts, and says which projection rows to write.
 */
import {
  type Attachment,
  applySessionPatch,
  type Bounded,
  type Event,
  type EventEnvelope,
  type Interaction,
  type Item,
  inputFinal,
  interactionOpen,
  type KnownEvent,
  knownEvent,
  knownItemBody,
  type PendingInput,
  type Session,
  type Turn,
  utf8Decode,
  utf8Encode,
} from "@agent-bridge/protocol";

/** How much of a turn's first prompt the bridge keeps in memory (characters). */
const PROMPT_KEPT = 500;
/** How much of the latest user or agent text a session summary shows (characters). */
const PREVIEW_KEPT = 280;
/** Maximum Unicode code points from the first nonblank line of the user's message. */
const TITLE_KEPT = 80;
const TITLE_LINE = new RegExp(`^[^\\r\\n]{1,${TITLE_KEPT}}`, "u");

/** The automatic title for a first message, before any delivery formatting. */
export function automaticTitle(text: string): string {
  return TITLE_LINE.exec(text.trimStart())?.[0].trimEnd() ?? "";
}

/** What the bridge remembers of an item. */
export interface ItemMeta {
  readonly pos: number;
  readonly rev: number;
  readonly turn: string;
  readonly type: string;
  readonly final: boolean;
}

/** The index entry of an item. */
export function itemMeta(item: Item): ItemMeta {
  return { pos: item.pos, rev: item.rev, turn: item.turn, type: item.body.type, final: item.final };
}

/** A projection row to write. */
export type ProjectionWrite = { readonly kind: "turn"; readonly turn: Turn } | { readonly kind: "item"; readonly item: Item } | { readonly kind: "interaction"; readonly interaction: Interaction };

/** Keeps the start and the end of a text longer than `max` bytes, half each. */
export function boundText(text: string, max: number): Bounded {
  const bytes = utf8Encode(text);
  if (bytes.length <= max) return { text, bytes: bytes.length };
  const half = Math.floor(max / 2);
  // Decoding drops partial characters at the cut points.
  const head = utf8Decode(bytes.subarray(0, half)).replace(/�$/, "");
  const tail = utf8Decode(bytes.subarray(bytes.length - half)).replace(/^�/, "");
  return { text: `${head}\n…\n${tail}`, bytes: bytes.length, truncated: "bridge" };
}

function boundOne(value: Bounded | undefined, max: number): Bounded | undefined {
  if (!value || value.truncated !== undefined) return value;
  if (value.text.length * 3 <= max && utf8Encode(value.text).length <= max) return value;
  const bounded = boundText(value.text, max);
  return bounded.truncated ? { ...bounded, bytes: Math.max(bounded.bytes, value.bytes) } : value;
}

/** Bounds the long texts of an item (tool output and content blocks). */
export function boundItem(item: Item, max: number): Item {
  const body = item.body as Record<string, unknown>;
  if (body.type !== "tool_call") return item;
  const out: Record<string, unknown> = { ...body };
  if (body.output) out.output = boundOne(body.output as Bounded, max);
  if (Array.isArray(body.content)) {
    out.content = (body.content as Record<string, unknown>[]).map((block) => {
      const b: Record<string, unknown> = { ...block };
      for (const key of ["text", "patch", "old_text", "new_text", "output"]) {
        const v = b[key];
        if (v && typeof v === "object" && "text" in (v as object)) b[key] = boundOne(v as Bounded, max);
      }
      return b;
    });
  }
  return { ...item, body: out as Item["body"] };
}

/** A recorded message that delivered a submitted input keeps its portable upload references. */
function withSubmittedAttachments(item: Item, inputs: ReadonlyMap<string, PendingInput>): Item {
  if (item.body.type !== "user_message") return item;
  const body = knownItemBody(item.body);
  if (body?.type !== "user_message" || body.input_id === undefined) return item;
  const input = inputs.get(body.input_id);
  if (!input || (!input.native && input.state !== "sending" && input.state !== "unknown" && input.state !== "delivered") || (input.item !== undefined && input.item !== item.id)) return item;
  const attachments = input.parts.flatMap((part) => {
    if (part.type !== "image" && part.type !== "attachment") return [];
    const attachment: Attachment = { kind: part.type === "image" ? "image" : "file", ref: part.ref };
    if (part.name !== undefined) attachment.name = part.name;
    if (part.mime !== undefined) attachment.mime = part.mime;
    return [attachment];
  });
  return attachments.length > 0 ? { ...item, body: { ...item.body, ...body, attachments } } : item;
}

/** The timeline of one session. */
export class Timeline {
  epoch: number;
  seq: number;
  session: Session;
  readonly turns = new Map<string, Turn>();
  readonly items = new Map<string, ItemMeta>();
  readonly interactions = new Map<string, Interaction>();
  readonly inputs = new Map<string, PendingInput>();
  /** Recent envelopes of this epoch, for replays. */
  recent: EventEnvelope[] = [];
  /** The parsed event of each recent envelope this version knows. */
  readonly #known = new WeakMap<EventEnvelope, KnownEvent>();
  /** Latest user and agent text of the last turn, for list previews. */
  preview: { prompt?: string; reply?: string } = {};
  /** First user line waiting for a numbered title update, including when replaying an untitled history. */
  pendingTitle: Pick<Session, "title" | "title_source"> | undefined;
  /** The text of the first user message of each turn (bounded), for rewinds: an agent's rewind picker shows it. */
  readonly prompts = new Map<string, string>();
  #occurrences = 0;

  constructor(
    session: Session,
    epoch: number,
    seq: number,
    readonly options: { readonly maxItemText: number; readonly replayMax: number; readonly inputRetention: number },
  ) {
    this.session = session;
    this.epoch = epoch;
    this.seq = seq;
  }

  /** The cursor of the latest event. */
  get cursor(): { epoch: number; seq: number } {
    return { epoch: this.epoch, seq: this.seq };
  }

  /** A fresh occurrence token for an interaction. */
  nextOccurrence(interaction: string): string {
    return `${interaction}#${++this.#occurrences}`;
  }

  /** The running turn, if any. */
  runningTurn(): Turn | undefined {
    const id = this.session.state.turn;
    return id === undefined ? undefined : this.turns.get(id);
  }

  /** Turns in order. */
  orderedTurns(): Turn[] {
    return [...this.turns.values()].sort((a, b) => a.pos - b.pos);
  }

  /** The turn with the highest `pos`, if any. */
  latestTurn(): Turn | undefined {
    let latest: Turn | undefined;
    for (const turn of this.turns.values()) if (!latest || turn.pos > latest.pos) latest = turn;
    return latest;
  }

  /** Interactions still waiting for an answer. */
  openInteractions(): Interaction[] {
    return [...this.interactions.values()].filter((i) => interactionOpen(i.state));
  }

  /** Pending inputs that are not over, in creation order. */
  openInputs(): PendingInput[] {
    return [...this.inputs.values()].filter((i) => !inputFinal(i.state, i.retryable));
  }

  /**
   * Numbers an event and updates the indexes. Items get `pos` (the event's
   * seq when added, kept when updated) and `rev` (one more than the known
   * one); turns get `pos`; long texts are bounded. Returns the envelope and
   * the projection rows to write, or `undefined` when the event changes
   * nothing (an update that is not newer, a patch that changes nothing).
   * `known` is the event as one this version knows (`knownEvent`): the
   * caller parses it once, where it enters the bridge; `undefined` keeps it
   * verbatim. The returned `known` is the numbered event the same way.
   */
  append(event: Event, known: KnownEvent | undefined): { envelope: EventEnvelope; known: KnownEvent | undefined; writes: ProjectionWrite[] } | undefined {
    const e = known;
    const seq = this.seq + 1;
    let out: Event = event;
    const writes: ProjectionWrite[] = [];
    if (e) {
      switch (e.type) {
        case "session_updated": {
          if (Object.keys(e.patch).length === 0) return undefined;
          this.session = applySessionPatch(this.session, e.patch);
          break;
        }
        case "turn_started":
        case "turn_updated": {
          const known = this.turns.get(e.turn.id);
          const turn: Turn = { ...e.turn, ...(known?.interrupt && { interrupt: known.interrupt }), pos: known?.pos ?? seq };
          this.turns.set(turn.id, turn);
          out = known ? { type: "turn_updated", turn } : { type: "turn_started", turn };
          writes.push({ kind: "turn", turn });
          break;
        }
        case "item_added":
        case "item_updated": {
          const known = this.items.get(e.item.id);
          const item = boundItem({ ...withSubmittedAttachments(e.item, this.inputs), pos: known?.pos ?? seq, rev: (known?.rev ?? 0) + 1 }, this.options.maxItemText);
          this.items.set(item.id, itemMeta(item));
          out = known ? { type: "item_updated", item } : { type: "item_added", item };
          writes.push({ kind: "item", item });
          this.#note(item);
          break;
        }
        case "interaction_opened":
        case "interaction_updated": {
          const known = this.interactions.get(e.interaction.id);
          const interaction: Interaction = { ...e.interaction, rev: (known?.rev ?? 0) + 1 };
          this.interactions.set(interaction.id, interaction);
          out = known ? { type: "interaction_updated", interaction } : { type: "interaction_opened", interaction };
          writes.push({ kind: "interaction", interaction });
          break;
        }
        case "input_updated": {
          const known = this.inputs.get(e.input.id);
          const input: PendingInput = { ...e.input, rev: (known?.rev ?? 0) + 1 };
          this.inputs.delete(input.id);
          this.inputs.set(input.id, input);
          this.#trimInputs();
          out = { type: "input_updated", input };
          break;
        }
        case "filtered":
          return undefined;
      }
    }
    this.seq = seq;
    const envelope: EventEnvelope = { session: this.session.id, epoch: this.epoch, seq, event: out };
    const parsed = e ? (out as KnownEvent) : undefined;
    this.#remember(envelope, parsed);
    return { envelope, known: parsed, writes };
  }

  /** Applies a stored event while loading (numbers and versions are already set). */
  replay(envelope: EventEnvelope): void {
    const e = knownEvent(envelope.event);
    this.seq = envelope.seq;
    if (e) {
      switch (e.type) {
        case "session_updated":
          this.session = applySessionPatch(this.session, e.patch);
          break;
        case "turn_started":
        case "turn_updated":
          this.turns.set(e.turn.id, e.turn);
          break;
        case "item_added":
        case "item_updated": {
          const item = e.item;
          this.items.set(item.id, itemMeta(item));
          this.#note(item);
          break;
        }
        case "interaction_opened":
        case "interaction_updated":
          this.interactions.set(e.interaction.id, e.interaction);
          this.#occurrences = Math.max(this.#occurrences, occurrenceNumber(e.interaction.occurrence));
          break;
        case "input_updated":
          this.inputs.delete(e.input.id);
          this.inputs.set(e.input.id, e.input);
          this.#trimInputs();
          break;
        default:
          break;
      }
    }
    this.#remember(envelope, e);
  }

  /** The parsed event of a recent envelope; `undefined` for one this version does not know. */
  known(envelope: EventEnvelope): KnownEvent | undefined {
    return this.#known.get(envelope);
  }

  /** Starts a new epoch: numbering restarts, indexes are rebuilt from what the new epoch's events say. */
  beginEpoch(epoch: number): void {
    this.epoch = epoch;
    this.seq = 0;
    this.turns.clear();
    this.items.clear();
    this.prompts.clear();
    this.pendingTitle = undefined;
    this.interactions.clear();
    this.recent = [];
  }

  /** Keeps the list preview and the first prompt of the item's turn. */
  #note(item: Item): void {
    const body = item.body as { type: string; text?: unknown };
    if (body.type === "user_message" && typeof body.text === "string") {
      if (item.actor.kind === "user" && !item.parent && this.session.title === undefined && !this.pendingTitle) {
        const title = automaticTitle(body.text);
        if (title) this.pendingTitle = { title, title_source: "auto" };
      }
      this.preview = { prompt: body.text.slice(0, PREVIEW_KEPT) };
      if (!this.prompts.has(item.turn)) this.prompts.set(item.turn, body.text.slice(0, PROMPT_KEPT));
    }
    if (body.type === "agent_message" && typeof body.text === "string") this.preview = { ...this.preview, reply: body.text.slice(0, PREVIEW_KEPT) };
  }

  #remember(envelope: EventEnvelope, known: KnownEvent | undefined): void {
    if (known?.type === "session_updated" && known.patch.title !== undefined) this.pendingTitle = undefined;
    if (known) this.#known.set(envelope, known);
    this.recent.push(envelope);
    if (this.recent.length > this.options.replayMax) this.recent.splice(0, this.recent.length - this.options.replayMax);
  }

  #trimInputs(): void {
    if (this.inputs.size <= this.options.inputRetention) return;
    for (const [id, input] of this.inputs) {
      if (this.inputs.size <= this.options.inputRetention) break;
      if (inputFinal(input.state, input.retryable)) this.inputs.delete(id);
    }
  }
}

function occurrenceNumber(occurrence: string): number {
  const n = Number(occurrence.slice(occurrence.lastIndexOf("#") + 1));
  return Number.isSafeInteger(n) ? n : 0;
}
