/**
 * A store kept at an aggregator: the bridge's {@link Store} for a machine
 * that keeps no database of its own. Every write is durable once it is
 * appended to the product's {@link Outbox}; the outbox's records are shipped
 * in order to the aggregator over the store link and trimmed once it
 * acknowledged them. Reads go to the aggregator; while it cannot be reached
 * they fail with {@link StoreUnavailableError}, and the bridge records
 * without decoding until they can be answered again. `head` is answered
 * here, from the outbox's checkpoint and the records after it, so the bridge
 * restarts without the aggregator.
 *
 * It performs no I/O itself: the product implements the outbox and carries
 * the link's bytes (`connected`, `received`, `disconnected`).
 */
import { type EventEnvelope, type Interaction, type Item, type JsonObject, PROTOCOL_VERSION, type RawRecord, type SessionSummary, type Turn, utf8Encode } from "@agent-bridge/protocol";
import type { TermEntry } from "@agent-bridge/raw";
import {
  DEFAULT_MAX_PAYLOAD,
  type ErrorObject,
  encodeFrame,
  encodeRpc,
  FrameDecoder,
  FrameKind,
  failure,
  frameErrorMessage,
  isErrorResponse,
  type Message,
  parsePacket,
  request as rpcRequest,
  success,
} from "@agent-bridge/wire";
import * as z from "zod";

import { type Clock, type SeqRange, type Store, StoreUnavailableError, type StoreWrite } from "./driver.js";
import { type ShippedRecord, ShippedRecordSchema, type StoreRead, type StoreReadResult, StoreReadResultSchema, StoreReadSchema } from "./store-link.js";
import { EMPTY_HEAD, type FileCursor, type SessionHead, SessionHeadSchema, type ShippedWrite, ShippedWriteSchema, type SummaryPage, type SummaryQuery, type TurnPage } from "./types.js";

/** One record of the outbox: its number and its text, as the product keeps it. */
export interface OutboxRecord {
  /** Increasing; never used twice. */
  readonly n: number;
  /** Opaque text (one line of JSON). */
  readonly data: string;
}

/** What an outbox holds when the product starts. */
export interface OutboxContents {
  /** The last checkpoint written, if any. */
  readonly checkpoint?: string;
  /** The records appended and not dropped since, in the order they were appended. */
  readonly records: readonly OutboxRecord[];
}

/**
 * Where a machine keeps what it has not shipped yet: append-only, small and
 * simple (a file, for example). The product implements it. Calls never
 * overlap: each starts after the one before resolved.
 */
export interface Outbox {
  /** What it holds now: called once, before anything else. */
  read(): Promise<OutboxContents>;
  /** Appends records in order; resolves once they would survive a crash. */
  append(records: readonly OutboxRecord[]): Promise<void>;
  /**
   * Replaces the checkpoint, then drops every record with `n` at or below
   * `through` (they were acknowledged); resolves once the checkpoint would
   * survive a crash. Records may be dropped later than that: those at or
   * below the checkpoint's `through` are skipped when read back.
   */
  checkpoint(checkpoint: string, through: number): Promise<void>;
}

/** What went wrong, in a form a product can log without the message's free text. */
export interface ShippedStoreError {
  /**
   * `checkpoint_failed`: the outbox's checkpoint could not be written;
   * `link_silent`, `frame_too_large`, `frame_version`, `link_refused`,
   * `send_failed`: the store link was dropped; `record_refused`: the
   * aggregator refused an outbox record.
   */
  readonly code: "checkpoint_failed" | "link_silent" | "frame_too_large" | "frame_version" | "link_refused" | "send_failed" | "record_refused";
  /** For `frame_too_large`: the payload's size, and the largest accepted. */
  readonly bytes?: number;
  readonly limit?: number;
}

/** Settings of a {@link ShippedStore}. */
export interface ShippedStoreOptions {
  /** Records in flight on the link, not acknowledged yet, at most. Default 64. */
  readonly window?: number;
  /** A batch whose writes take more bytes than this is split into several records (stored together by the aggregator). Default 1 MiB. */
  readonly recordBytes?: number;
  /** Acknowledged records after which the checkpoint is written again and the outbox trimmed. Default 256. */
  readonly checkpointEvery?: number;
  /** Summary queries that name no host ask for this one (the bridge's `host.id`), so a list shows only this machine's sessions. */
  readonly host?: string;
  /** Protocol versions spoken on the link, preferred first. Default: the current one. */
  readonly protocolVersions?: readonly string[];
  /** Largest frame payload sent or accepted. Default 16 MiB. */
  readonly maxFramePayload?: number;
  /** Something went wrong that the bridge does not hear of (a record the aggregator refused, a broken link). */
  readonly onError?: (message: string, error: ShippedStoreError) => void;
  /** The store link finished `store/open` and can now answer reads (call {@link Bridge.storeConnected} from here to wake recording sessions at once). */
  readonly onOpen?: () => void;
  /**
   * The product's clock, for {@link ShippedStore.tick}: a link the aggregator
   * stays silent on is dropped (it pings when it has nothing to say), and a
   * read it does not answer in time fails as unreachable, so the bridge never
   * waits on a link that is gone without saying so.
   */
  readonly clock?: Clock;
  /** Silence on the link after which it is dropped. Default 60 000. */
  readonly silenceMs?: number;
  /** How long a read may stay unanswered. Default 30 000. */
  readonly readTimeoutMs?: number;
}

/** The checkpoint: where every session's streams ended as of the last acknowledged record. */
const CheckpointSchema = z.object({ v: z.literal(1), through: z.int().nonnegative(), heads: z.record(z.string(), SessionHeadSchema) });

/** A record in the outbox, not acknowledged yet. */
interface Tail {
  readonly record: ShippedRecord;
  readonly data: string;
  acked: boolean;
}

/** Writes waiting for the outbox. */
interface Appending {
  readonly records: Tail[];
  readonly resolve: () => void;
  readonly reject: (error: Error) => void;
}

/** A read waiting to be sent or answered. */
interface Reading {
  readonly read: StoreRead;
  /** When it was asked (the clock's time), if there is a clock. */
  readonly atMs: number | undefined;
  /** Sent only once every record up to this one was sent (or acknowledged). */
  readonly after: number;
  readonly resolve: (result: StoreReadResult) => void;
  readonly reject: (error: Error) => void;
}

/** The current store link. */
interface Link {
  readonly send: (bytes: Uint8Array) => Promise<void> | void;
  readonly close: (() => void) | undefined;
  readonly frames: FrameDecoder;
  open: boolean;
  nextId: number;
  /** Requests in flight, by id. */
  readonly pending: Map<number, { kind: "open" } | { kind: "ship"; n: number } | { kind: "read"; reading: Reading }>;
  /** Every record up to this one was sent on this link or acknowledged before. */
  sentThrough: number;
  inflight: number;
  /** The last record sent has `more`: the rest of its batch follows whatever the window (the aggregator answers a batch's records once it has all of them). */
  midBatch: boolean;
  /** When something last came from the aggregator (the clock's time). */
  lastRxMs: number | undefined;
}

const DEFAULT_RECORD_BYTES = 1 << 20;

/** A copy of a head. */
const copyHead = (head: SessionHead): SessionHead => ({ ...head, cursors: { ...head.cursors } });

/**
 * Checks a write against a session's head by the rules of its store method
 * (appends must follow what is there); throws when it does not.
 */
function checkWrite(head: SessionHead, write: ShippedWrite): void {
  switch (write.type) {
    case "store_raw":
      if (write.record.seq <= head.raw_seq) throw new Error(`raw record seq ${write.record.seq} does not follow ${head.raw_seq}`);
      return;
    case "store_term":
      if (write.entry.seq <= head.term_seq) throw new Error(`terminal entry seq ${write.entry.seq} does not follow ${head.term_seq}`);
      return;
    case "store_event":
      if (write.envelope.epoch < head.epoch) throw new Error(`epoch ${write.envelope.epoch} is older than the current one`);
      if (write.envelope.epoch === head.epoch && write.envelope.seq <= head.event_seq) throw new Error(`event seq ${write.envelope.seq} does not follow ${head.event_seq}`);
      return;
    case "begin_epoch":
      if (write.epoch < head.epoch || (write.epoch === head.epoch && head.event_seq > 0)) throw new Error(`epoch ${write.epoch} already has events or is older than the current one`);
      return;
    default:
      return;
  }
}

/** Where a session's streams end after a write. */
export function headAfter(head: SessionHead, write: ShippedWrite): SessionHead {
  switch (write.type) {
    case "store_raw":
      return { ...head, raw_seq: Math.max(head.raw_seq, write.record.seq) };
    case "store_term":
      return { ...head, term_seq: Math.max(head.term_seq, write.entry.seq) };
    case "store_event": {
      if (write.envelope.epoch > head.epoch) {
        const { decoder: _d, ...rest } = head;
        return { ...rest, epoch: write.envelope.epoch, event_seq: write.envelope.seq };
      }
      return write.envelope.epoch === head.epoch ? { ...head, event_seq: Math.max(head.event_seq, write.envelope.seq) } : head;
    }
    case "begin_epoch":
      return write.epoch >= head.epoch ? { ...head, epoch: write.epoch, event_seq: 0, decoder: write.decoder } : head;
    case "store_turn":
    case "store_item":
    case "store_interaction": {
      if (write.epoch <= head.epoch) return head;
      const { decoder: _d, ...rest } = head;
      return { ...rest, epoch: write.epoch, event_seq: 0 };
    }
    case "store_cursor":
      return { ...head, cursors: { ...head.cursors, [write.path]: write.cursor } };
    case "put_summary":
      return head;
  }
}

/** The JSON text of a record, as the outbox keeps it and the link carries it. */
function recordText(record: ShippedRecord): string {
  return JSON.stringify(ShippedRecordSchema.encode(record));
}

/**
 * The bridge's {@link Store} when its data is kept at an aggregator. Create
 * it with {@link ShippedStore.open}, pass it to the `Bridge` as its store,
 * and connect its link: `connected(send, close)` when the aggregator opened
 * the store link, `received(bytes)` for what arrives on it, `disconnected()`
 * when it closed.
 */
export class ShippedStore implements Store {
  readonly #outbox: Outbox;
  readonly #options: ShippedStoreOptions;
  /** Where each session's streams end, as appended to the outbox. */
  readonly #heads = new Map<string, SessionHead>();
  /** The same, counting writes accepted and not appended yet: what the next write is checked against. */
  readonly #accepted = new Map<string, SessionHead>();
  /** As of the last checkpoint and the records acknowledged since, in order. */
  readonly #acked = new Map<string, SessionHead>();
  /** Records appended and not acknowledged in order yet, by `n`. */
  readonly #tail: Tail[] = [];
  /** Every record up to this one is acknowledged. */
  #through = 0;
  #nextN = 1;
  /** Every record up to this one went to the outbox, or failed to. */
  #settled = 0;
  /** Writes waiting for the outbox, and whether an outbox call is under way. */
  readonly #appending: Appending[] = [];
  #io: Promise<void> = Promise.resolve();
  #busy = false;
  #sinceCheckpoint = 0;
  /** Reads waiting to be sent. */
  readonly #reads: Reading[] = [];
  #link: Link | undefined;

  private constructor(outbox: Outbox, options: ShippedStoreOptions) {
    this.#outbox = outbox;
    this.#options = options;
  }

  /** Reads the outbox and returns the store, ready for the bridge: heads and unacknowledged records are known without the aggregator. */
  static async open(outbox: Outbox, options: ShippedStoreOptions = {}): Promise<ShippedStore> {
    return ShippedStore.from(outbox, await outbox.read(), options);
  }

  /** The store on what an outbox holds, read already (`Outbox.read` is not called again). */
  static from(outbox: Outbox, contents: OutboxContents, options: ShippedStoreOptions = {}): ShippedStore {
    const store = new ShippedStore(outbox, options);
    store.#load(contents);
    return store;
  }

  #load(contents: OutboxContents): void {
    if (contents.checkpoint !== undefined) {
      const parsed = CheckpointSchema.safeParse(JSON.parse(contents.checkpoint));
      if (!parsed.success) throw new Error(`the outbox's checkpoint cannot be read: ${parsed.error.message}`);
      this.#through = parsed.data.through;
      for (const [session, head] of Object.entries(parsed.data.heads)) {
        this.#acked.set(session, head);
        this.#heads.set(session, copyHead(head));
      }
    }
    this.#nextN = this.#through + 1;
    for (const { n, data } of contents.records) {
      this.#nextN = Math.max(this.#nextN, n + 1);
      // Acknowledged and checkpointed already, not dropped yet.
      if (n <= this.#through) continue;
      const parsed = ShippedRecordSchema.safeParse(JSON.parse(data));
      if (!parsed.success || parsed.data.n !== n) throw new Error(`outbox record ${n} cannot be read`);
      this.#tail.push({ record: parsed.data, data, acked: false });
      this.#heads.set(parsed.data.session, parsed.data.writes.reduce(headAfter, this.#heads.get(parsed.data.session) ?? EMPTY_HEAD));
    }
    for (const [session, head] of this.#heads) this.#accepted.set(session, copyHead(head));
    this.#settled = this.#nextN - 1;
  }

  // ------------------------------------------------------------------ Store

  appendRaw(session: string, record: RawRecord): Promise<void> {
    return this.#write(session, [{ type: "store_raw", session, record }]);
  }

  appendEvent(session: string, envelope: EventEnvelope): Promise<void> {
    return this.#write(session, [{ type: "store_event", session, envelope }]);
  }

  appendTerm(session: string, entry: TermEntry): Promise<void> {
    return this.#write(session, [{ type: "store_term", session, entry }]);
  }

  beginEpoch(session: string, epoch: number, decoder: string): Promise<void> {
    return this.#write(session, [{ type: "begin_epoch", session, epoch, decoder }]);
  }

  writeCursor(session: string, path: string, cursor: FileCursor): Promise<void> {
    return this.#write(session, [{ type: "store_cursor", session, path, cursor }]);
  }

  putSummary(summary: SessionSummary): Promise<void> {
    return this.#write(summary.id, [{ type: "put_summary", summary }]);
  }

  putTurn(session: string, epoch: number, turn: Turn): Promise<void> {
    return this.#write(session, [{ type: "store_turn", session, epoch, turn }]);
  }

  putItem(session: string, epoch: number, item: Item): Promise<void> {
    return this.#write(session, [{ type: "store_item", session, epoch, item }]);
  }

  putInteraction(session: string, epoch: number, interaction: Interaction): Promise<void> {
    return this.#write(session, [{ type: "store_interaction", session, epoch, interaction }]);
  }

  writeBatch(session: string, writes: readonly StoreWrite[]): Promise<void> {
    return this.#write(session, writes);
  }

  /** Where the session's streams end: from the outbox, without the aggregator. */
  head(session: string): Promise<SessionHead> {
    return Promise.resolve(copyHead(this.#heads.get(session) ?? EMPTY_HEAD));
  }

  async readRaw(session: string, range?: SeqRange): Promise<RawRecord[]> {
    return this.#readAll(
      range,
      (from) => ({ kind: "raw", session, ...(from === undefined ? {} : { from }), ...(range?.to === undefined ? {} : { to: range.to }) }),
      (r) => (r.kind === "raw" ? r.records : []),
    );
  }

  async readEvents(session: string, epoch: number, range?: SeqRange): Promise<EventEnvelope[]> {
    return this.#readAll(
      range,
      (from) => ({ kind: "events", session, epoch, ...(from === undefined ? {} : { from }), ...(range?.to === undefined ? {} : { to: range.to }) }),
      (r) => (r.kind === "events" ? r.events : []),
    );
  }

  async readTerm(session: string, range?: SeqRange): Promise<TermEntry[]> {
    return this.#readAll(
      range,
      (from) => ({ kind: "term", session, ...(from === undefined ? {} : { from }), ...(range?.to === undefined ? {} : { to: range.to }) }),
      (r) => (r.kind === "term" ? r.entries : []),
    );
  }

  async readTurns(session: string, epoch: number, query: { before_pos?: number; limit: number }): Promise<TurnPage> {
    const result = await this.#read({ kind: "turns", session, epoch, ...(query.before_pos === undefined ? {} : { before_pos: query.before_pos }), limit: query.limit });
    if (result.kind !== "turns") throw new Error("the aggregator answered another kind of read");
    return result.page;
  }

  async listSummaries(query: SummaryQuery): Promise<SummaryPage> {
    const host = query.host ?? this.#options.host;
    const result = await this.#read({ kind: "summaries", query: { ...query, ...(host === undefined ? {} : { host }) } });
    if (result.kind !== "summaries") throw new Error("the aggregator answered another kind of read");
    return result.page;
  }

  // ------------------------------------------------------------------ what the product may want to know

  /** Sessions this machine stored anything for (from the outbox): what a restart opens again. */
  sessions(): string[] {
    return [...this.#heads.keys()];
  }

  /** Records in the outbox the aggregator has not acknowledged yet. */
  get unacknowledged(): number {
    return this.#tail.filter((t) => !t.acked).length + this.#appending.reduce((n, a) => n + a.records.length, 0);
  }

  /** Whether the store link is open (reads can be answered). */
  get linked(): boolean {
    return this.#link?.open === true;
  }

  /** Writes the checkpoint now (before the product stops, for example), trimming what was acknowledged. */
  flush(): Promise<void> {
    return this.#checkpoint(true);
  }

  /**
   * Gives up shipping what the aggregator has not acknowledged (it takes no
   * more of this machine's records): once the writes accepted so far are in
   * the outbox, a checkpoint that covers them all is written, and the outbox
   * drops them. Heads stay where those writes left them, so a session
   * written again numbers after them.
   */
  async discard(): Promise<void> {
    while (this.#busy) await this.#io;
    this.#tail.length = 0;
    this.#through = this.#settled;
    this.#acked.clear();
    for (const [session, head] of this.#heads) this.#acked.set(session, copyHead(head));
    // Reads waiting for those records to go first wait no more.
    if (this.#link) this.#link.sentThrough = Math.max(this.#link.sentThrough, this.#through);
    this.#pump();
    return this.#checkpoint(true);
  }

  // ------------------------------------------------------------------ writing

  /** Checks writes, numbers them as records and appends them to the outbox; resolves once they are there. */
  #write(session: string, writes: readonly ShippedWrite[]): Promise<void> {
    if (writes.length === 0) return Promise.resolve();
    let head = this.#accepted.get(session) ?? EMPTY_HEAD;
    try {
      for (const write of writes) {
        checkWrite(head, write);
        head = headAfter(head, write);
      }
    } catch (error) {
      return Promise.reject(error);
    }
    this.#accepted.set(session, head);
    const records = this.#split(session, writes);
    return new Promise<void>((resolve, reject) => {
      this.#appending.push({ records, resolve, reject });
      this.#kick();
    });
  }

  /** The records a batch becomes: one, or several (`more`) when it is larger than a record may be. */
  #split(session: string, writes: readonly ShippedWrite[]): Tail[] {
    const limit = this.#options.recordBytes ?? DEFAULT_RECORD_BYTES;
    const parts: ShippedWrite[][] = [[]];
    let bytes = 0;
    for (const write of writes) {
      const size = JSON.stringify(ShippedWriteSchema.encode(write)).length;
      if (parts.at(-1)!.length > 0 && bytes + size > limit) {
        parts.push([]);
        bytes = 0;
      }
      parts.at(-1)!.push(write);
      bytes += size;
    }
    return parts.map((part, i) => {
      const record: ShippedRecord = { n: this.#nextN++, session, writes: part, ...(i < parts.length - 1 ? { more: true } : {}) };
      return { record, data: recordText(record), acked: false };
    });
  }

  /** Appends what waits, all of it at once (one outbox call), then the next. */
  #kick(): void {
    if (this.#busy || this.#appending.length === 0) return;
    const batch = this.#appending.splice(0);
    const records = batch.flatMap((a) => a.records);
    this.#run(async () => {
      try {
        await this.#outbox.append(records.map((t) => ({ n: t.record.n, data: t.data })));
      } catch (error) {
        // Not stored: what was accepted counts again from what the outbox has.
        this.#accepted.clear();
        for (const [session, head] of this.#heads) this.#accepted.set(session, copyHead(head));
        for (const waiting of this.#appending)
          for (const t of waiting.records) this.#accepted.set(t.record.session, t.record.writes.reduce(headAfter, this.#accepted.get(t.record.session) ?? EMPTY_HEAD));
        for (const a of batch) a.reject(error instanceof Error ? error : new Error(String(error)));
        this.#settled = Math.max(this.#settled, records.at(-1)?.record.n ?? 0);
        this.#pump();
        return;
      }
      this.#settled = Math.max(this.#settled, records.at(-1)?.record.n ?? 0);
      for (const t of records) {
        this.#tail.push(t);
        this.#heads.set(t.record.session, t.record.writes.reduce(headAfter, this.#heads.get(t.record.session) ?? EMPTY_HEAD));
      }
      for (const a of batch) a.resolve();
      this.#pump();
    });
  }

  /** Runs one outbox call after the one before; then looks for more to append. */
  #run(task: () => Promise<void>): void {
    this.#busy = true;
    this.#io = this.#io.then(task).finally(() => {
      this.#busy = false;
      this.#kick();
    });
  }

  /** Writes the checkpoint when enough was acknowledged since the last one (or now, `force`). */
  #checkpoint(force = false): Promise<void> {
    if (!force && this.#sinceCheckpoint < (this.#options.checkpointEvery ?? 256)) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      const through = this.#through;
      const text = JSON.stringify({ v: 1, through, heads: Object.fromEntries(this.#acked) });
      this.#sinceCheckpoint = 0;
      const run = async () => {
        try {
          await this.#outbox.checkpoint(text, through);
          resolve();
        } catch (error) {
          this.#options.onError?.(`the outbox's checkpoint could not be written: ${error instanceof Error ? error.message : String(error)}`, { code: "checkpoint_failed" });
          reject(error instanceof Error ? error : new Error(String(error)));
        }
      };
      this.#io = this.#io.then(run);
    });
  }

  // ------------------------------------------------------------------ reading

  /** Reads a range, following `more` until it is complete. */
  async #readAll<T extends { seq: number }>(range: SeqRange | undefined, ask: (from: number | undefined) => StoreRead, take: (result: StoreReadResult) => readonly T[]): Promise<T[]> {
    const out: T[] = [];
    let from = range?.from;
    for (;;) {
      const result = await this.#read(ask(from));
      const got = take(result);
      out.push(...got);
      if (!("more" in result) || result.more !== true || got.length === 0) return out;
      from = got.at(-1)!.seq + 1;
    }
  }

  /** Sends a read once every record appended before it was sent; fails at once while the aggregator cannot be reached. */
  #read(read: StoreRead): Promise<StoreReadResult> {
    if (!this.#link?.open) return Promise.reject(new StoreUnavailableError("the aggregator that keeps the store cannot be reached"));
    const parsed = StoreReadSchema.safeParse(read);
    if (!parsed.success) return Promise.reject(new Error(`bad read: ${parsed.error.message}`));
    // After every record numbered before it, those still on their way to the outbox included.
    const after = this.#nextN - 1;
    return new Promise((resolve, reject) => {
      this.#reads.push({ read, after, atMs: this.#options.clock?.now(), resolve, reject });
      this.#pump();
    });
  }

  // ------------------------------------------------------------------ the link

  /**
   * The aggregator opened the store link: `send` writes bytes to it. Anything
   * unacknowledged is shipped again, in order. `close` closes it: called when
   * this side gives the link up (it broke, or the aggregator went silent), so
   * the aggregator hears of it at once and opens another.
   */
  connected(send: (bytes: Uint8Array) => Promise<void> | void, close?: () => void): void {
    if (this.#link) this.disconnected();
    const link: Link = {
      send,
      close,
      frames: new FrameDecoder(this.#options.maxFramePayload ?? DEFAULT_MAX_PAYLOAD),
      open: false,
      nextId: 1,
      pending: new Map(),
      sentThrough: this.#through,
      inflight: 0,
      midBatch: false,
      lastRxMs: this.#options.clock?.now(),
    };
    this.#link = link;
    const id = link.nextId++;
    link.pending.set(id, { kind: "open" });
    this.#send(
      link,
      encodeRpc(
        rpcRequest(id, "store/open", { protocol_versions: [...(this.#options.protocolVersions ?? [PROTOCOL_VERSION])], ...(this.#options.host === undefined ? {} : { host: this.#options.host }) }),
      ),
    );
  }

  /** The store link closed: reads under way fail as unreachable; what was not acknowledged is shipped again on the next link. */
  disconnected(): void {
    const link = this.#link;
    if (!link) return;
    this.#link = undefined;
    const gone = () => new StoreUnavailableError("the link to the aggregator closed");
    for (const pending of link.pending.values()) if (pending.kind === "read") pending.reading.reject(gone());
    for (const reading of this.#reads.splice(0)) reading.reject(gone());
  }

  /** Gives the link up from this side: the product closes it. */
  #drop(link: Link): void {
    if (this.#link !== link) return;
    this.disconnected();
    link.close?.();
  }

  /**
   * Lets time pass (with a `clock`; call it regularly, as the bridge's own
   * tick): a link the aggregator has been silent on for `silenceMs` is
   * dropped, and reads unanswered for `readTimeoutMs` fail as unreachable.
   */
  tick(): void {
    const now = this.#options.clock?.now();
    const link = this.#link;
    if (now === undefined || !link) return;
    if (link.lastRxMs !== undefined && now - link.lastRxMs >= (this.#options.silenceMs ?? 60_000)) {
      this.#options.onError?.("the aggregator was silent on the store link: dropped", { code: "link_silent" });
      return this.#drop(link);
    }
    const limit = this.#options.readTimeoutMs ?? 30_000;
    const late = (r: Reading) => r.atMs !== undefined && now - r.atMs >= limit;
    for (const [id, pending] of [...link.pending]) {
      if (pending.kind !== "read" || !late(pending.reading)) continue;
      link.pending.delete(id);
      pending.reading.reject(new StoreUnavailableError("the aggregator did not answer the read in time"));
    }
    for (let i = this.#reads.length - 1; i >= 0; i--) {
      if (!late(this.#reads[i]!)) continue;
      this.#reads.splice(i, 1)[0]!.reject(new StoreUnavailableError("the read could not be sent in time"));
    }
  }

  /** Bytes from the store link. */
  received(bytes: Uint8Array): void {
    const link = this.#link;
    if (!link) return;
    link.lastRxMs = this.#options.clock?.now();
    const { frames, error } = link.frames.push(bytes);
    for (const frame of frames) {
      if (frame.kind !== FrameKind.Rpc) continue;
      const packet = parsePacket(frame.payload);
      if (!packet.ok || packet.value.kind !== "single") continue;
      const message = packet.value.message;
      if (message.kind === "request") {
        // The aggregator keeps the link alive; nothing else is asked of this side.
        if (message.method === "ping") this.#send(link, encodeRpc(success(message.id, {})));
        else this.#send(link, encodeRpc(failure(message.id, { code: -32601, message: `${message.method} is not a method of this side`, data: { name: "method_not_found" } })));
        continue;
      }
      if (message.kind === "response") this.#answered(link, message);
      if (this.#link !== link) return;
    }
    if (error) {
      const detail: ShippedStoreError = error.kind === "too_large" ? { code: "frame_too_large", bytes: error.len, limit: error.max } : { code: "frame_version" };
      this.#options.onError?.(`the store link broke: ${frameErrorMessage(error)}`, detail);
      this.#drop(link);
    }
  }

  #answered(link: Link, message: Extract<Message, { kind: "response" }>): void {
    if (typeof message.id !== "number") return;
    const pending = link.pending.get(message.id);
    if (!pending) return;
    link.pending.delete(message.id);
    const failed = isErrorResponse(message) ? message.error : undefined;
    const result = isErrorResponse(message) ? undefined : message.result;
    switch (pending.kind) {
      case "open":
        if (failed) {
          this.#options.onError?.(`the aggregator refused the store link: ${failed.message}`, { code: "link_refused" });
          return this.#drop(link);
        }
        link.open = true;
        this.#pump();
        this.#options.onOpen?.();
        return;
      case "ship":
        link.inflight--;
        if (failed) this.#options.onError?.(`the aggregator refused outbox record ${pending.n}: ${failed.message}`, { code: "record_refused" });
        else this.#acknowledged(pending.n);
        return this.#pump();
      case "read":
        if (failed) return pending.reading.reject(readError(failed));
        {
          const parsed = StoreReadResultSchema.safeParse(result);
          if (!parsed.success) return pending.reading.reject(new Error(`bad read result: ${parsed.error.message}`));
          return pending.reading.resolve(parsed.data);
        }
    }
  }

  /** The aggregator has record `n`: the records acknowledged in order are dropped from the outbox (with the next checkpoint). */
  #acknowledged(n: number): void {
    const t = this.#tail.find((x) => x.record.n === n);
    if (!t) return;
    t.acked = true;
    while (this.#tail[0]?.acked) {
      const done = this.#tail.shift()!;
      this.#through = done.record.n;
      this.#acked.set(done.record.session, done.record.writes.reduce(headAfter, this.#acked.get(done.record.session) ?? EMPTY_HEAD));
      this.#sinceCheckpoint++;
    }
    void this.#checkpoint().catch(() => undefined);
  }

  /** Ships records in order while the window allows, then the reads whose records went before them. */
  #pump(): void {
    const link = this.#link;
    if (!link?.open) return;
    const window = this.#options.window ?? 64;
    for (const t of this.#tail) {
      if (t.record.n <= link.sentThrough) continue;
      // The window is checked between batches: the parts of one go together.
      if (link.inflight >= window && !link.midBatch) break;
      link.sentThrough = t.record.n;
      if (t.acked) continue;
      link.midBatch = t.record.more === true;
      const id = link.nextId++;
      link.pending.set(id, { kind: "ship", n: t.record.n });
      link.inflight++;
      this.#send(link, encodeFrame(FrameKind.Rpc, 0, utf8Encode(`{"jsonrpc":"2.0","id":${id},"method":"store/ship","params":{"record":${t.data}}}`)));
    }
    // Every record appended was sent: what was numbered and is not yet in the outbox (or never got there) holds a read until it settles.
    const shipped = link.sentThrough >= (this.#tail.at(-1)?.record.n ?? this.#through) ? this.#settled : link.sentThrough;
    while (this.#reads.length > 0 && this.#reads[0]!.after <= shipped) {
      const reading = this.#reads.shift()!;
      const id = link.nextId++;
      link.pending.set(id, { kind: "read", reading });
      this.#send(link, encodeRpc(rpcRequest(id, "store/read", StoreReadSchema.encode(reading.read) as JsonObject)));
    }
  }

  #send(link: Link, bytes: Uint8Array): void {
    try {
      const sent = link.send(bytes);
      if (sent instanceof Promise) sent.catch((error: unknown) => this.#linkFailed(link, error));
    } catch (error) {
      this.#linkFailed(link, error);
    }
  }

  #linkFailed(link: Link, error: unknown): void {
    if (this.#link !== link) return;
    this.#options.onError?.(`sending on the store link failed: ${error instanceof Error ? error.message : String(error)}`, { code: "send_failed" });
    this.#drop(link);
  }
}

/** A failed read: unreachable when the aggregator says so (it is retryable), else a failure. */
function readError(error: ErrorObject): Error {
  const data = error.data as { retryable?: unknown } | undefined;
  return data?.retryable === true ? new StoreUnavailableError(error.message) : new Error(error.message);
}
