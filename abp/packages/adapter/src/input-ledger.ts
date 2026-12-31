import { type Ext, isJsonObject, type RawRecord } from "@agent-bridge/protocol";

import { type DecodeOutput, recordObject } from "./decoder.js";

/** What the bridge writes into an `input` raw record for each input step. */
export interface InputRecordData {
  /** The client's input id (inputs), or the interaction (answers). */
  readonly input_id?: string;
  readonly interaction?: string;
  /** Input kind (`prompt`, `steer`, `respond`, …), also the record label. */
  readonly kind: string;
  /**
   * The text typed, normalized by the bridge (text parts joined). On an
   * `answered` record: text the answer sent as a message of its own (its
   * strategy ended with {@link sentAsMessage}).
   */
  readonly text?: string;
  /** The product's explicit delivery timeout on the first text step, for deterministic replay. */
  readonly delivery_timeout_ms?: number;
  /** Only a verified submit that timed out and released its followers automatically. */
  readonly auto_released?: true;
  /**
   * What was done in this step. Two records mark the end of a client's
   * request: `answered` (an interaction, with its `resolution`) and `done`
   * (a rewind the bridge carried out, with the turn it went back to in
   * `to`), so a decoder whose agent records a rewind only with the next
   * message can report it at once. A `delivery` record carries no `text`
   * and sets `action` to `native`, `steering`, `unknown` or `cancelled`.
   */
  readonly action?: string;
  /** A steering record inferred only from a missing row. A later native record can correct it. */
  readonly inferred?: boolean;
  /** For a finished rewind (`action: "done"`): the first turn it removed. */
  readonly to?: string;
  /** For a finished fork inside the agent's UI (`kind: "fork"`, `action: "done"`): the original session's native id. */
  readonly from?: string;
  /** The `ext` of the client call. */
  readonly ext?: Ext;
}

/** An input the decoder matched. */
export interface MatchedInput {
  readonly input_id: string;
  readonly terminal?: boolean;
  readonly ext?: Ext;
}

/** Who entered a user message, when a client did: the input it delivered, or the interaction whose answer sent it. */
export interface ClientMessage {
  readonly input?: MatchedInput;
  readonly answer?: string;
}

/** Initial age limit for writes without acceptance or a delivery record. */
const MATCH_WINDOW_MS = 60_000;

/** The bridge's taken wait and the ledger's late match both cover a long tool call. */
export const TAKEN_TIMEOUT_MS = 10 * 60_000;

interface Candidate {
  readonly message: ClientMessage;
  /** Actions type adapter-specific keys and have no text to compare. */
  readonly text: string | undefined;
  readonly original: string | undefined;
  readonly lateWindowMs: number;
  expiresAt: number;
  state: "written" | "taken" | "unknown" | "released" | "native" | "steering";
}

/** Match recorded user messages to writes, including steers that overtake queued prompts. */
export class InputLedger {
  readonly #pending: Candidate[] = [];
  readonly #answers = new Map<string, Ext>();
  readonly #unmatched: string[] = [];

  constructor(
    private readonly normalize: (text: string) => string = (t) => t.replace(/\s+/g, " ").trim(),
    /** An agent may add framing that the client itself could also type literally. */
    private readonly normalizeRecorded = normalize,
  ) {}

  /** Feed every raw record before decoding it. Only observed times participate in replay. */
  note(record: RawRecord): void {
    if (record.channel !== "input" && this.#pending.length === 0) return;
    if (record.channel === "input" && record.label === "local_input") {
      for (const [i, pending] of [...this.#pending.entries()].reverse()) {
        if (pending.state === "native" || pending.state === "steering") continue;
        this.#recordUnmatched(pending);
        this.#pending.splice(i, 1);
      }
      return;
    }
    const now = record.observed_at === undefined ? undefined : Date.parse(record.observed_at);
    const data = record.channel === "input" ? (recordObject(record) as unknown as InputRecordData) : undefined;
    // A long delivery timeout can put this transition exactly at the initial expiry.
    // Apply it before aging candidates, without reopening a spent match.
    if (data?.kind === "delivery" && typeof data.input_id === "string") {
      const index = this.#pending.findIndex((p) => p.message.input?.input_id === data.input_id);
      const pending = this.#pending[index];
      if (pending && data.action === "cancelled") this.#pending.splice(index, 1);
      else if (pending && (data.action === "native" || data.action === "steering")) {
        pending.state = data.action;
        pending.expiresAt = Infinity;
      } else if (pending && data.action === "unknown" && pending.state !== "unknown" && pending.state !== "released") {
        pending.state = data.auto_released === true && now !== undefined && Number.isFinite(now) ? "released" : "unknown";
        if (now !== undefined) pending.expiresAt = now + pending.lateWindowMs;
      }
    }
    if (now !== undefined) {
      for (let i = this.#pending.length - 1; i >= 0; i--) {
        const pending = this.#pending[i]!;
        if (pending.state !== "taken" && now >= pending.expiresAt) this.#pending.splice(i, 1);
      }
    }
    if (!data || data.kind === "delivery") return;
    const ext = data.ext && isJsonObject(data.ext) ? (data.ext as Ext) : undefined;
    const timeoutMs = typeof data.delivery_timeout_ms === "number" ? data.delivery_timeout_ms : 0;
    if (typeof data.interaction === "string" && data.input_id === undefined) {
      if (ext) this.#answers.set(data.interaction, ext);
      if (data.action === "answered" && typeof data.text === "string") {
        this.#add({ answer: data.interaction }, data.text, now, timeoutMs);
      }
      return;
    }
    // The first non-draft step carries text. Queueing and preparing a draft open nothing.
    if (typeof data.input_id !== "string" || typeof data.text !== "string") return;
    if (this.#pending.some((p) => p.message.input?.input_id === data.input_id)) return;
    const input = { input_id: data.input_id, ...(data.kind === "terminal_queue" && { terminal: true }), ...(ext ? { ext } : {}) };
    this.#add({ input }, data.kind === "action" ? undefined : data.text, now, timeoutMs);
  }

  #add(message: ClientMessage, text: string | undefined, now: number | undefined, timeoutMs: number): void {
    const normalized = text === undefined ? undefined : this.normalize(text);
    // Automatic release keeps distinguishable late messages until their original
    // deadline. A new identical submission owns any text-only confirmation.
    for (let i = this.#pending.length - 1; i >= 0; i--) {
      const old = this.#pending[i]!;
      if (old.state === "unknown" || (old.state === "released" && (normalized === undefined || old.text === normalized))) this.#pending.splice(i, 1);
    }
    const expiresAt = now === undefined ? Infinity : now + Math.max(MATCH_WINDOW_MS, timeoutMs);
    this.#pending.push({ message, original: text, text: normalized, expiresAt, lateWindowMs: Math.max(TAKEN_TIMEOUT_MS, timeoutMs), state: "written" });
  }

  /** Queue evidence can precede earlier user lines. Reserve one input per enqueue without consuming its user message. */
  taken(text: string): MatchedInput | undefined {
    const normalized = this.normalizeRecorded(text);
    const pending = this.#pending.find((p) => p.state === "written" && p.message.input && (p.text === undefined || p.text === normalized));
    if (!pending) return undefined;
    pending.state = "taken";
    return pending.message.input;
  }

  /** A user message the agent recorded, if it confirms an input. */
  userMessage(text: string): MatchedInput | undefined {
    return this.clientMessage(text).input;
  }

  /** A native follow-up may be overtaken by a steer or by terminal input. */
  clientMessage(text: string): ClientMessage {
    const recorded = this.normalizeRecorded(text);
    const matches = (p: Candidate, index: number) => (p.text === undefined ? index === 0 : p.text === recorded);
    let index = this.#pending.findIndex(matches);
    if (index < 0) index = this.#pending.findIndex((p) => p.message.input?.terminal && p.text?.endsWith("…") && recorded.startsWith(p.text.slice(0, -1).trim()));
    if (this.#pending[index]?.state === "native") {
      const steer = this.#pending.findIndex((p, index) => p.state === "steering" && matches(p, index));
      if (steer >= 0) index = steer;
    }
    if (index >= 0) return this.#pending.splice(index, 1)[0]!.message;
    const first = this.#pending[0];
    if (first && first.state !== "native" && first.state !== "steering") this.#recordUnmatched(this.#pending.shift()!);
    return {};
  }

  /** A transcript may contain one joined user step for a batch of queued prompts. */
  batch(text: string): string[] {
    const target = this.normalizeRecorded(text);
    const rows = this.#pending.filter((p) => p.state === "native" || p.state === "steering");
    const parts: string[] = [];
    for (const row of rows) {
      if (row.original === undefined) break;
      parts.push(row.original);
      const joined = this.normalize(parts.join(" "));
      if (joined === target && parts.length > 1) return parts;
      if (!target.startsWith(joined)) break;
    }
    return [text];
  }

  #recordUnmatched(pending: Candidate): void {
    if (pending.state === "taken" && pending.message.input) this.#unmatched.push(pending.message.input.input_id);
  }

  /** Decoders reporting queue acceptance also report when the bridge can no longer wait for that match. */
  withUnmatched(output: DecodeOutput): DecodeOutput {
    return this.#unmatched.length ? { ...output, unmatched: this.#unmatched.splice(0) } : output;
  }

  /** The `ext` of the client answer to an interaction, if a client answered it. */
  answerExt(interaction: string): Ext | undefined {
    return this.#answers.get(interaction);
  }
}
