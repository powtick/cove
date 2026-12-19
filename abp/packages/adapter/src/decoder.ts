/**
 * Decoders turn raw records into timeline events, and the helpers they
 * share. Decoders are deterministic: the same records in the same order,
 * with the same decoder version, give the same events with the same ids.
 * That is what makes the timeline recomputable and golden tests possible.
 */
import {
  type Bounded,
  type Event,
  type ItemSource,
  isJsonObject,
  type JsonObject,
  type Path,
  parseJson,
  type RawData,
  type RawRecord,
  rawRecordText,
  type SessionSnapshot,
  type SessionStatus,
  type Turn,
  utf8Encode,
} from "@agent-bridge/protocol";

import type { Diagnostic } from "./diagnostics.js";
import type { Profile } from "./resolve.js";

/** A file the decoder asks the bridge to read as well. */
export interface FollowRequest {
  /** The file; must pass the transcript source's `accepts`. */
  readonly path: string;
  /** Its role in the session. */
  readonly role: "main" | "subagent" | "segment" | "attachment";
  /** Id within the role (a sub-agent id), stored in the records' label. */
  readonly key?: string;
}

/** What one decoding step produced. */
export interface DecodeOutput {
  /** Numbered events (items carry no `pos` and `rev` 1; the bridge sets both). */
  readonly events: readonly Event[];
  /** Transient status, not numbered or stored. */
  readonly status?: Omit<SessionStatus, "session">;
  /**
   * Streamed text appended to an item that is not final yet (`stream.delta@1`):
   * not numbered or stored; the item's final text arrives as an update.
   */
  readonly streams?: readonly { readonly item: string; readonly field: "text" | "output"; readonly append: string }[];
  /** A rewind: this turn and later ones are no longer on the timeline; the bridge starts a new epoch. */
  readonly rewind?: { readonly to: string };
  /** Call `tick` at this time (the product's clock, ms). */
  readonly wake_at?: number;
  /** More files to read (sub-agent files, the next segment). */
  readonly follow?: readonly FollowRequest[];
  /**
   * Sessions of the same agent, by the agent's own id, whose records this
   * one builds on (a fork whose record file refers to its parent's for the
   * history). The bridge reads the record files it follows for that session,
   * from the start and as they are now, once; their records come with the
   * label `base:<native id>`. A `base_read` record (`{ native_id, files }`)
   * follows when all of them were read, also when the bridge knows no such
   * session (no files).
   */
  readonly bases?: readonly string[];
  /**
   * Ids from `InputLedger.taken` for inputs the agent accepted before
   * recording their user messages. The first acknowledgement starts a
   * longer, bounded wait for the match (6.3).
   */
  readonly taken?: readonly string[];
  /** Taken inputs that lost their match to local typing or a different user message. This ends the wait. */
  readonly unmatched?: readonly string[];
  /** Facts found (version, permission mode, native id, …); they take part in capability resolution. */
  readonly facts?: Readonly<Record<string, string>>;
  /** Lines that could not be decoded, format changes, … */
  readonly diagnostics?: readonly Diagnostic[];
}

/** Nothing. */
export const NO_OUTPUT: DecodeOutput = Object.freeze({ events: [] });

/**
 * What one decode call produces, collected as a decoder goes: events and
 * everything else a {@link DecodeOutput} carries. The optional fields are
 * left out of `result()` when empty, so a caller gets a small object.
 */
export class OutputCollector {
  events: Event[] = [];
  status: Omit<SessionStatus, "session"> | undefined;
  facts: Record<string, string> | undefined;
  follow: FollowRequest[] = [];
  bases: string[] = [];
  taken: string[] = [];
  diagnostics: Diagnostic[] = [];
  rewind: { to: string } | undefined;

  setStatus(status: Omit<SessionStatus, "session">): void {
    this.status = { ...this.status, ...status };
  }

  fact(name: string, value: string): void {
    this.facts = { ...this.facts, [name]: value };
  }

  result(): DecodeOutput {
    return {
      events: this.events,
      ...(this.status ? { status: this.status } : {}),
      ...(this.facts ? { facts: this.facts } : {}),
      ...(this.follow.length > 0 ? { follow: this.follow } : {}),
      ...(this.bases.length > 0 ? { bases: this.bases } : {}),
      ...(this.taken.length > 0 ? { taken: this.taken } : {}),
      ...(this.diagnostics.length > 0 ? { diagnostics: this.diagnostics } : {}),
      ...(this.rewind ? { rewind: this.rewind } : {}),
    };
  }
}

/** The confirmed part of the original session, in timeline order. */
export type ForkProjection = Pick<SessionSnapshot, "turns" | "items" | "interactions">;

/**
 * Raw records → events. Records arrive in `seq` order. Time-based rules
 * (debouncing, waiting for a record line, falling back after silence) run
 * in `tick`, called once the `wake_at` an output asked for has come; events
 * from a tick carry the deadline as their time. A decoder is always run by
 * a {@link DecoderRunner}, in the bridge and in tests alike, so decoding a
 * log again gives the same result as decoding it live.
 */
export interface Decoder {
  /** Decoder version, stamped into every entry's source. */
  readonly version: string;
  /** Seeds a fork whose native file can appear late. Returned input records are decoded in the child before launch. */
  forkHistory?(history: ForkProjection): Iterable<RawData>;
  decode(record: RawRecord): DecodeOutput;
  tick?(now_ms: number): DecodeOutput;
}

/** Where an output came from: a record, or a timer due at `at_ms`. */
export type RunOutput = (output: DecodeOutput, at_ms?: number) => void;

/**
 * Runs a decoder over raw records, the one way the bridge and the tests
 * share: before each record, the timers the decoder asked for (`wake_at`)
 * run up to the record's time, deadline by deadline. A decoder that throws
 * gives nothing for that call; `failed` hears about it.
 */
export class DecoderRunner {
  #wake: number | undefined;

  constructor(
    readonly decoder: Decoder,
    private readonly failed: (error: unknown, record?: RawRecord) => void = () => {},
  ) {}

  /** The earliest time the decoder asked to be ticked at. */
  get wakeAt(): number | undefined {
    return this.#wake;
  }

  /** The timers due at `now_ms`, one deadline at a time. */
  tick(now_ms: number, take: RunOutput): void {
    while (this.decoder.tick && this.#wake !== undefined && this.#wake <= now_ms) {
      const at = this.#wake;
      this.#wake = undefined;
      let output: DecodeOutput = NO_OUTPUT;
      try {
        output = this.decoder.tick(at);
      } catch (error) {
        this.failed(error);
      }
      this.#noteWake(output);
      take(output, at);
    }
  }

  /**
   * One record: the timers due by its time first (its `observed_at`, else
   * `now_ms` when the caller has a clock; without either no timer runs).
   */
  decode(record: RawRecord, take: RunOutput, now_ms?: number): void {
    const at = record.observed_at === undefined ? now_ms : Date.parse(record.observed_at);
    if (at !== undefined && !Number.isNaN(at)) this.tick(at, take);
    let output: DecodeOutput = NO_OUTPUT;
    try {
      output = this.decoder.decode(record);
    } catch (error) {
      this.failed(error, record);
    }
    this.#noteWake(output);
    take(output);
  }

  /** The log is over: every timer the decoder still asks for runs, in order (a golden test, reading a record again). */
  drain(take: RunOutput): void {
    for (let guard = 0; this.#wake !== undefined && guard < 10_000; guard++) this.tick(this.#wake, take);
  }

  #noteWake(output: DecodeOutput): void {
    if (output.wake_at !== undefined) this.#wake = this.#wake === undefined ? output.wake_at : Math.min(this.#wake, output.wake_at);
  }
}

/** Runs records through a decoder (`DecoderRunner`); with `drain`, the timers still due after the last one run too. */
export function runDecoder(decoder: Decoder, records: readonly RawRecord[], take: RunOutput, options: { readonly drain?: boolean } = {}): DecoderRunner {
  const runner = new DecoderRunner(decoder);
  for (const record of records) runner.decode(record, take);
  if (options.drain) runner.drain(take);
  return runner;
}

/** What a decoder factory gets. */
export interface DecoderContext {
  /** The session's resolved profile. */
  readonly profile: Profile;
  /** Decoder name, `<agent>/<form>` (`claude-code/terminal`). */
  readonly name: string;
}

/** A decoder that produces nothing (facets that do not decode yet, the shell). */
export function nullDecoder(version: string): Decoder {
  return { version, decode: () => NO_OUTPUT };
}

/** Item source for a record. */
export function sourceOf(ctx: { readonly name: string }, version: string, record: RawRecord): ItemSource {
  return { decoder: ctx.name, decoder_version: version, channel: record.channel, records: [record.seq] };
}

/** The record's text as a JSON object, or `{}`. */
export function recordObject(record: RawRecord): JsonObject {
  const text = rawRecordText(record);
  if (text === undefined) return {};
  const parsed = parseJson(text);
  return parsed.ok && isJsonObject(parsed.value) ? (parsed.value as JsonObject) : {};
}

// ------------------------------------------------------------------ normalized fields

/** Text as a bounded field: whole, with its size in UTF-8 bytes; `agent` when the agent kept only this much. */
export function bounded(text: string, truncated?: "agent"): Bounded {
  return { text, bytes: utf8Encode(text).length, ...(truncated ? { truncated } : {}) };
}

/** Where paths are made relative: the session's working directory, and the home directory written as `~`. */
export interface PathScope {
  readonly cwd?: string;
  readonly home?: string;
}

/**
 * A path as items show it (timeline.md, Paths): relative inside the working
 * directory; outside it, as the agent reported it with the home directory
 * written as `~`, and marked `outside`.
 */
export function scopedPath(path: string, scope: PathScope): Path {
  const windows = /^[A-Za-z]:[\\/]/.test(path) || path.startsWith("\\\\");
  if (windows) {
    const fold = (value: string) => value.toLowerCase().replace(/\\/g, "/").replace(/\/+$/, "");
    const folded = fold(path);
    const cwd = scope.cwd === undefined || scope.cwd === "" ? "" : fold(scope.cwd);
    if (cwd !== "") {
      if (folded === cwd) return { path: "." };
      if (folded.startsWith(`${cwd}/`)) return { path: path.slice(scope.cwd!.replace(/[\\/]+$/, "").length + 1) };
    }
    const home = scope.home === undefined || scope.home === "" ? "" : fold(scope.home);
    if (home !== "" && (folded === home || folded.startsWith(`${home}/`))) return { path: `~${path.slice(scope.home!.replace(/[\\/]+$/, "").length)}`, outside: true };
    return { path, outside: true };
  }
  const cwd = scope.cwd?.replace(/\/+$/, "");
  if (cwd !== undefined && cwd !== "") {
    if (path === cwd) return { path: "." };
    if (path.startsWith(`${cwd}/`)) return { path: path.slice(cwd.length + 1) };
  }
  if (!path.startsWith("/")) return { path };
  const home = scope.home?.replace(/\/+$/, "");
  if (home !== undefined && home !== "" && (path === home || path.startsWith(`${home}/`))) return { path: `~${path.slice(home.length)}`, outside: true };
  return { path, outside: true };
}

// ------------------------------------------------------------------ turns

/**
 * Keeps track of the running turn, so every item has one (13.5). Turn ids
 * are the native ones when given, else `<prefix><n>` in order.
 */
export class TurnTracker {
  #count = 0;
  #current: Turn | undefined;

  constructor(readonly prefix = "t") {}

  /** The running turn. */
  get current(): Turn | undefined {
    return this.#current;
  }

  /** Starts a turn; ends a running one first (as `unknown`). */
  start(at: string, fields: Partial<Omit<Turn, "pos" | "started_at" | "status">> = {}): Event[] {
    const events = this.#current ? this.end(at, "unknown") : [];
    const turn: Turn = {
      id: fields.id ?? `${this.prefix}${++this.#count}`,
      pos: 0,
      initiator: fields.wake ? { kind: "system" } : (fields.initiator ?? { kind: "user" }),
      status: "running",
      started_at: at,
      ...(fields.wake ? { wake: fields.wake } : fields.input === undefined ? {} : { input: fields.input }),
      ...(fields.ext === undefined ? {} : { ext: fields.ext }),
    };
    this.#current = turn;
    events.push({ type: "turn_started", turn });
    return events;
  }

  /** The running turn, started now if there is none (for items that arrive without one). */
  ensure(at: string): { turn: Turn; events: Event[] } {
    if (this.#current) return { turn: this.#current, events: [] };
    const events = this.start(at, { initiator: { kind: "system" } });
    return { turn: this.#current!, events };
  }

  /** Changes the running turn. */
  update(fields: Partial<Turn>): Event[] {
    if (!this.#current) return [];
    this.#current = { ...this.#current, ...fields };
    return [{ type: "turn_updated", turn: this.#current }];
  }

  /** Ends the running turn. "Completed" needs evidence: pass `unknown` when there is none. */
  end(at: string, status: Turn["status"], fields: Partial<Turn> = {}): Event[] {
    if (!this.#current) return [];
    const turn: Turn = { ...this.#current, ...fields, status, ended_at: at };
    this.#current = undefined;
    return [{ type: "turn_updated", turn }];
  }
}

// ------------------------------------------------------------------ time

/**
 * A deadline for one time-based rule (debounce a `done` for 1.5 s, fall
 * back after 2 minutes of hook silence). Values are adapter data.
 */
export class Deadline {
  #at: number | undefined;

  /** Sets the deadline `ms` after `now_ms`; returns it (to put into `wake_at`). */
  arm(now_ms: number, ms: number): number {
    this.#at = now_ms + ms;
    return this.#at;
  }

  cancel(): void {
    this.#at = undefined;
  }

  get at(): number | undefined {
    return this.#at;
  }

  /** Whether it passed at `now_ms`; a passed deadline is cleared. Returns the deadline itself (the time events take). */
  due(now_ms: number): number | undefined {
    if (this.#at === undefined || now_ms < this.#at) return undefined;
    const at = this.#at;
    this.#at = undefined;
    return at;
  }
}

// ------------------------------------------------------------------ rollback points

/**
 * The current branch of a tree of records linked by parent pointers (one
 * agent writes every message with a parent id, and a rewind starts a new
 * branch from an older message): ids from the root to `leaf`, in order.
 */
export function currentBranch(parents: ReadonlyMap<string, string | undefined>, leaf: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (let at: string | undefined = leaf; at !== undefined && !seen.has(at); at = parents.get(at)) {
    seen.add(at);
    out.push(at);
  }
  return out.reverse();
}

/**
 * Orders segment files linked by a reference to the previous one (an agent
 * that starts a new file on rewind): from the first segment to `last`. The
 * same walk as {@link currentBranch}, under the name the rewind shapes use.
 */
export const chainSegments = currentBranch;

/**
 * Whether a step number went backwards (an agent that reuses step numbers
 * after a rewind): `next` is not after `previous`.
 */
export function stepRewound(previous: number | undefined, next: number): boolean {
  return previous !== undefined && next <= previous;
}
