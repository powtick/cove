/**
 * OSC 7501, the Program Status Protocol.
 *
 * A program reports its status by writing
 * `ESC ] 7501 ; key=value:key=value… ST`, where ST is `ESC \` or BEL. It
 * probes for support with `ESC ] 7501 ; ? ST`; a supporting terminal answers
 * with the same bytes, using the terminator of the query.
 *
 * Parsing rules implemented here:
 *
 * - Whitespace around keys and values is trimmed. Unknown keys are ignored; a
 *   repeated key keeps its last value. A pair is skipped when it has no `=`,
 *   its key is not lowercase ASCII letters, or its value has a byte outside
 *   `A–Z a–z 0–9 _ . , + / = -`.
 * - A probe and a probe reply look the same (`?`); pairs after the `?` (a
 *   reply may list supported `states` and `kinds`) are ignored.
 * - The whole report is dropped when `state` is missing or unknown, `id` is
 *   malformed, a size limit is exceeded, or `title`/`msg` is not valid base64
 *   of UTF-8 text without control characters.
 * - `kind` is read only with `state=blocked`, `progress` only with `working`
 *   or `blocked`; unknown or invalid values count as absent, as does an
 *   invalid `app`.
 */

import { base64Decode, base64Encode, concatBytes, err, ok, type Result, utf8Decode, utf8DecodeStrict, utf8Encode } from "@agent-bridge/protocol";

import { trim, trimStart } from "./whitespace.js";

/** Maximum length of a whole sequence, from `ESC ]` through the terminator. */
export const MAX_SEQUENCE_LEN = 4096;
/** Maximum key length. */
export const MAX_KEY_LEN = 16;
/** Maximum `id` length. */
export const MAX_ID_LEN = 128;
/** Maximum length of one `id` segment. */
export const MAX_ID_SEGMENT_LEN = 32;
/** Maximum number of `id` segments. */
export const MAX_ID_DEPTH = 8;
/** Maximum `app` length. */
export const MAX_APP_LEN = 32;
/** Maximum encoded / decoded `title` length. */
export const MAX_TITLE_LEN = Object.freeze({ encoded: 256, decoded: 192 });
/** Maximum encoded / decoded `msg` length. */
export const MAX_MSG_LEN = Object.freeze({ encoded: 2732, decoded: 2048 });

const PREFIX = Uint8Array.from("\x1b]7501;", (c) => c.charCodeAt(0));

/** Sequence terminator: `st` is `ESC \`, `bel` is BEL (0x07). */
export type Terminator = "st" | "bel";

function terminatorBytes(terminator: Terminator): Uint8Array {
  return terminator === "st" ? Uint8Array.of(0x1b, 0x5c) : Uint8Array.of(0x07);
}

/**
 * Program state: `idle`, `working`, `done` (outlives the program), `blocked`
 * (waiting on the user), `error` (outlives the program), `clear` (remove the
 * addressed record and everything beneath it).
 */
export type OscState = "idle" | "working" | "done" | "blocked" | "error" | "clear";

const STATES: ReadonlySet<string> = new Set<OscState>(["idle", "working", "done", "blocked", "error", "clear"]);

/** What a blocked program is waiting for. */
export type OscKind = "permission" | "question" | "auth";

const KINDS: ReadonlySet<string> = new Set<OscKind>(["permission", "question", "auth"]);

/** A status report. Absent fields are omitted. */
export interface StatusReport {
  /** State. */
  state: OscState;
  /** Record id (`/`-separated); absent addresses the root record. */
  id?: string;
  /** What the program waits for (only with `blocked`). */
  kind?: OscKind;
  /** Percentage 0–100 (only with `working` / `blocked`); absent is indeterminate. */
  progress?: number;
  /** Program name. */
  app?: string;
  /** Title text (decoded). */
  title?: string;
  /** Message text (decoded). */
  msg?: string;
}

/** One OSC 7501 sequence: a support probe or a status report. */
export type OscMessage = { type: "probe" } | { type: "report"; report: StatusReport };

/** Why a sequence was dropped. */
export type OscParseError = { kind: "missing_state" } | { kind: "unknown_state"; state: string } | { kind: "bad_id" } | { kind: "too_long"; field: string } | { kind: "bad_text"; field: string };

function isAsciiAlnum(c: number): boolean {
  return (c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a);
}

function allChars(text: string, allowed: (c: number) => boolean): boolean {
  for (let i = 0; i < text.length; i++) {
    if (!allowed(text.charCodeAt(i))) return false;
  }
  return true;
}

/** `A–Z a–z 0–9 _ . , + / = -` */
function isValueChar(c: number): boolean {
  return isAsciiAlnum(c) || c === 0x5f || c === 0x2e || c === 0x2c || c === 0x2b || c === 0x2f || c === 0x3d || c === 0x2d;
}

/** `A–Z a–z 0–9 _ . + -` */
function isNameChar(c: number): boolean {
  return isAsciiAlnum(c) || c === 0x5f || c === 0x2e || c === 0x2b || c === 0x2d;
}

function byteLength(text: string): number {
  return utf8Encode(text).length;
}

function validId(id: string): boolean {
  const segments = id.split("/");
  return byteLength(id) <= MAX_ID_LEN && segments.length <= MAX_ID_DEPTH && segments.every((seg) => seg.length > 0 && byteLength(seg) <= MAX_ID_SEGMENT_LEN && allChars(seg, isNameChar));
}

function validApp(app: string): boolean {
  return app.length > 0 && byteLength(app) <= MAX_APP_LEN && allChars(app, isNameChar);
}

function hasControl(text: string): boolean {
  return /[\u0000-\u001f\u007f-\u009f]/.test(text);
}

function decodeText(value: string, field: string, limits: { readonly encoded: number; readonly decoded: number }): Result<string, OscParseError> {
  if (byteLength(value) > limits.encoded) return err({ kind: "too_long", field });
  const bytes = base64Decode(value);
  if (!bytes) return err({ kind: "bad_text", field });
  if (bytes.length > limits.decoded) return err({ kind: "too_long", field });
  const text = utf8DecodeStrict(bytes);
  if (text === undefined || hasControl(text)) return err({ kind: "bad_text", field });
  return ok(text);
}

/** Parses a progress value the way an unsigned 8-bit integer parse would, then caps it at 100. */
function parseProgress(value: string): number | undefined {
  if (!/^\+?[0-9]+$/.test(value)) return undefined;
  const n = Number(value.startsWith("+") ? value.slice(1) : value);
  return n <= 100 ? n : undefined;
}

const KEYS = ["state", "id", "kind", "progress", "app", "title", "msg"] as const;
type Field = (typeof KEYS)[number];

/** Parses the body of a sequence: the bytes between `7501;` and the terminator. */
export function parseOscBody(bodyBytes: Uint8Array): Result<OscMessage, OscParseError> {
  const body = utf8Decode(bodyBytes);
  const trimmed = trimStart(body);
  if (trimmed.startsWith("?")) {
    const rest = trimmed.slice(1);
    if (trim(rest) === "" || trimStart(rest).startsWith(":")) return ok({ type: "probe" });
  }
  const fields: Partial<Record<Field, string>> = {};
  for (const pair of body.split(":")) {
    const eq = pair.indexOf("=");
    if (eq < 0) continue;
    const key = trim(pair.slice(0, eq));
    const value = trim(pair.slice(eq + 1));
    if (byteLength(key) > MAX_KEY_LEN) return err({ kind: "too_long", field: "key" });
    if (key === "" || !/^[a-z]+$/.test(key) || !allChars(value, isValueChar)) continue;
    if ((KEYS as readonly string[]).includes(key)) fields[key as Field] = value;
  }

  if (fields.state === undefined) return err({ kind: "missing_state" });
  if (!STATES.has(fields.state)) return err({ kind: "unknown_state", state: fields.state });
  const state = fields.state as OscState;
  if (fields.id !== undefined && !validId(fields.id)) return err({ kind: "bad_id" });

  const report: StatusReport = { state };
  if (fields.id !== undefined) report.id = fields.id;
  let title: string | undefined;
  if (fields.title !== undefined) {
    const decoded = decodeText(fields.title, "title", MAX_TITLE_LEN);
    if (!decoded.ok) return decoded;
    title = decoded.value;
  }
  let msg: string | undefined;
  if (fields.msg !== undefined) {
    const decoded = decodeText(fields.msg, "msg", MAX_MSG_LEN);
    if (!decoded.ok) return decoded;
    msg = decoded.value;
  }
  if (state === "blocked" && fields.kind !== undefined && KINDS.has(fields.kind)) report.kind = fields.kind as OscKind;
  if ((state === "working" || state === "blocked") && fields.progress !== undefined) {
    const progress = parseProgress(fields.progress);
    if (progress !== undefined) report.progress = progress;
  }
  if (fields.app !== undefined && validApp(fields.app)) report.app = fields.app;
  if (title !== undefined) report.title = title;
  if (msg !== undefined) report.msg = msg;
  return ok({ type: "report", report });
}

function sequence(body: Uint8Array, terminator: Terminator): Uint8Array {
  return concatBytes(PREFIX, body, terminatorBytes(terminator));
}

/**
 * Encodes a report as a complete sequence. The error names the field that
 * violates the protocol (`id`, `progress`, `app`, `title`, `msg`, or
 * `sequence length`).
 */
export function encodeOscReport(report: StatusReport, terminator: Terminator): Result<Uint8Array, string> {
  let body = `state=${report.state}`;
  if (report.id !== undefined) {
    if (!validId(report.id)) return err("id");
    body += `:id=${report.id}`;
  }
  if (report.kind !== undefined) body += `:kind=${report.kind}`;
  if (report.progress !== undefined) {
    if (!Number.isInteger(report.progress) || report.progress < 0 || report.progress > 100) return err("progress");
    body += `:progress=${report.progress}`;
  }
  if (report.app !== undefined) {
    if (!validApp(report.app)) return err("app");
    body += `:app=${report.app}`;
  }
  for (const [key, text, limits] of [
    ["title", report.title, MAX_TITLE_LEN],
    ["msg", report.msg, MAX_MSG_LEN],
  ] as const) {
    if (text === undefined) continue;
    const bytes = utf8Encode(text);
    if (bytes.length > limits.decoded || hasControl(text)) return err(key);
    body += `:${key}=${base64Encode(bytes)}`;
  }
  const out = sequence(utf8Encode(body), terminator);
  if (out.length > MAX_SEQUENCE_LEN) return err("sequence length");
  return ok(out);
}

const PROBE_BODY = Uint8Array.of(0x3f);

/** The probe a program sends to ask whether the terminal supports OSC 7501. */
export function oscProbeQuery(terminator: Terminator): Uint8Array {
  return sequence(PROBE_BODY, terminator);
}

/**
 * The bytes a supporting terminal writes back to the program in answer to a
 * probe. Use the terminator the probe used.
 */
export function oscProbeReply(terminator: Terminator): Uint8Array {
  return sequence(PROBE_BODY, terminator);
}

/** What {@link OscScanner.push} found. */
export interface OscFound {
  /** The parsed sequence, or why it was dropped. */
  message: Result<OscMessage, OscParseError>;
  /** The terminator it used (answer probes with the same one). */
  terminator: Terminator;
  /** The body bytes, between `7501;` and the terminator, verbatim. */
  body: Uint8Array;
}

const Scan = {
  Ground: 0,
  Esc: 1,
  /** Inside `ESC ]`, matching the `7501;` prefix. */
  Prefix: 2,
  /** Inside a 7501 body. */
  Body: 3,
  /** Inside a body, after an ESC. */
  BodyEsc: 4,
  /** Inside some other OSC (or an oversized 7501 one); skip to its end. */
  Skip: 5,
  SkipEsc: 6,
} as const;
type Scan = (typeof Scan)[keyof typeof Scan];

const TAIL = Uint8Array.from("7501;", (c) => c.charCodeAt(0));
// Longest body that keeps the whole sequence within the limit with the
// one-byte terminator; the two-byte one is checked on completion.
const MAX_BODY = MAX_SEQUENCE_LEN - PREFIX.length - 1;

/**
 * Finds OSC 7501 sequences in a terminal output stream, across arbitrary
 * chunk boundaries. It only observes: the caller still forwards every byte.
 * Only the 7-bit form (`ESC ]`) is recognised.
 */
export class OscScanner {
  #state: Scan = Scan.Ground;
  #prefix = 0;
  #body: number[] = [];

  /** Scans a chunk of output and returns every sequence completed in it. */
  push(bytes: Uint8Array): OscFound[] {
    const found: OscFound[] = [];
    for (let i = 0; i < bytes.length; i++) {
      const b = bytes[i]!;
      switch (this.#state) {
        case Scan.Ground:
          this.#state = b === 0x1b ? Scan.Esc : Scan.Ground;
          break;
        case Scan.Esc:
          if (b === 0x5d) this.#enterPrefix();
          else this.#state = b === 0x1b ? Scan.Esc : Scan.Ground;
          break;
        case Scan.Prefix:
          if (b === TAIL[this.#prefix]) {
            this.#prefix++;
            if (this.#prefix === TAIL.length) {
              this.#body = [];
              this.#state = Scan.Body;
            }
          } else {
            this.#state = skipState(b);
          }
          break;
        case Scan.Body:
          if (b === 0x07) {
            found.push(this.#finish("bel"));
            this.#state = Scan.Ground;
          } else if (b === 0x1b) {
            this.#state = Scan.BodyEsc;
          } else if (b === 0x18 || b === 0x1a) {
            // CAN and SUB abort a control string.
            this.#state = Scan.Ground;
          } else if (this.#body.length >= MAX_BODY) {
            this.#state = Scan.Skip;
          } else {
            this.#body.push(b);
          }
          break;
        case Scan.BodyEsc:
          if (b === 0x5c) {
            found.push(this.#finish("st"));
            this.#state = Scan.Ground;
          } else if (b === 0x5d) {
            // Any other ESC sequence aborts the string; ESC ] starts a new one.
            this.#enterPrefix();
          } else {
            this.#state = Scan.Ground;
          }
          break;
        case Scan.Skip:
          this.#state = skipState(b);
          break;
        case Scan.SkipEsc:
          if (b === 0x5d) this.#enterPrefix();
          else this.#state = Scan.Ground;
          break;
      }
    }
    return found;
  }

  #enterPrefix(): void {
    this.#state = Scan.Prefix;
    this.#prefix = 0;
  }

  #finish(terminator: Terminator): OscFound {
    const body = Uint8Array.from(this.#body);
    this.#body = [];
    const len = PREFIX.length + body.length + terminatorBytes(terminator).length;
    const message: Result<OscMessage, OscParseError> = len > MAX_SEQUENCE_LEN ? err({ kind: "too_long", field: "sequence" }) : parseOscBody(body);
    return { message, terminator, body };
  }
}

function skipState(b: number): Scan {
  if (b === 0x07 || b === 0x18 || b === 0x1a) return Scan.Ground;
  if (b === 0x1b) return Scan.SkipEsc;
  return Scan.Skip;
}
