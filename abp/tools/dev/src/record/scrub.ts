// Scrubbing at the product boundary.
//
// The recorder hands the bridge only scrubbed data: hook bodies, the bytes
// of session record files, terminal output and screen snapshots all go
// through a Scrubber before the bridge sees them, and what the bridge writes
// back to the agent goes through the reverse rules. The recording is then
// consistent by construction: offsets in record files, sizes and every
// stored record are those of the scrubbed data, so a replay of
// `bridge.jsonl` reproduces `raw.jsonl` exactly.
//
// Rules are literal replacements of UTF-8 strings, applied to bytes (as
// binary strings, so invalid UTF-8 survives), longest first; email
// addresses are replaced by a placeholder; base64 `msg` and `title` values
// of OSC 7501 reports are decoded, scrubbed and encoded again.
import { base64Decode, base64Encode, utf8DecodeStrict, utf8Encode } from "@agent-bridge/protocol";

/** CLI formatters indent blank lines between option paragraphs. Keep only the line break. */
export function normalizeHelp(text: string): string {
  return text.replace(/^[ \t]+$/gm, "");
}

/** A replacement by pattern (a global regular expression over the text; ASCII only), applied after the literal ones. */
export interface ScrubPattern {
  readonly pattern: RegExp;
  readonly to: string;
}

/** One literal replacement. */
export interface ScrubRule {
  readonly from: string;
  readonly to: string;
  /** Whether writes to the agent get `to` turned back into `from` (paths the agent must find). */
  readonly reverse?: boolean;
}

/** UTF-8 text as a binary string: one char per byte. */
export function binary(text: string): string {
  return latin1(new TextEncoder().encode(text));
}

/** Bytes as a binary string. */
export function latin1(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return out;
}

/** A binary string as bytes. */
export function fromLatin1(text: string): Uint8Array {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i);
  return out;
}

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z][A-Za-z0-9-]*(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/g;
const PLACEHOLDER_EMAIL = /no-?reply|@(?:[A-Za-z0-9-]+\.)*(?:example\.(?:com|org|net)|example|invalid|test|localhost)$/i;
/** OSC 7501 with its body and terminator. */
const OSC7501 = /\x1b\]7501;([^\x07\x1b]*)(\x07|\x1b\\)/g;
const OSC7501_START = "\x1b]7501;";
const WRAPPED_HOME = "/home/";
// Sandboxed tool errors can name the host's per-user macOS cache directory.
const CACHE_ROOTS = ["/private/var/folders/", "/var/folders/"];
const CACHE_PATH = /(?:\/private)?\/var\/folders\/[\w-]+\/[\w-]+(?:\/T)?/g;
// Keep at most two path components and the optional /T while a terminal chunk can still extend the match.
const CACHE_TAIL = /(?:\/private)?\/var\/folders\/[\w-]{0,255}(?:\/[\w-]{0,255}(?:\/T?)?)?$/;

function b64decode(value: string): string | undefined {
  const bytes = base64Decode(value);
  return bytes === undefined ? undefined : utf8DecodeStrict(bytes);
}

function b64encode(text: string): string {
  return base64Encode(utf8Encode(text));
}

export class Scrubber {
  /** Rules as binary strings, longest `from` first. */
  #rules: { from: string; to: string }[] = [];
  #reverse: { from: string; to: string }[] = [];
  #maxFrom = 1;
  readonly #given: ScrubRule[] = [];

  readonly #patterns: ScrubPattern[] = [];
  /** Tails a chunk may end with that could still become a match, for {@link holdBack}. */
  #tails = new Set<string>();

  constructor(rules: readonly ScrubRule[], patterns: readonly ScrubPattern[] = []) {
    this.add(...rules);
    this.#patterns.push(...patterns);
  }

  /** More rules (a value known only once the recording runs, such as the hook endpoint). */
  add(...rules: readonly ScrubRule[]): void {
    this.#given.push(...rules);
    const usable = this.#given.filter((r) => r.from !== "" && r.from !== r.to);
    this.#rules = usable.map((r) => ({ from: binary(r.from), to: binary(r.to) })).sort((a, b) => b.from.length - a.from.length);
    this.#reverse = usable
      .filter((r) => r.reverse)
      .map((r) => ({ from: binary(r.to), to: binary(r.from) }))
      .sort((a, b) => b.from.length - a.from.length);
    const starts = [...this.#rules.map((r) => r.from), OSC7501_START, WRAPPED_HOME, ...CACHE_ROOTS];
    this.#maxFrom = Math.max(...starts.map((s) => s.length));
    // A chunk ending in a proper prefix may still complete a match.
    this.#tails = new Set<string>();
    for (const from of starts) {
      for (let n = 1; n < from.length; n++) this.#tails.add(from.slice(0, n));
    }
  }

  /** Scrubs a binary string. */
  binary(text: string): string {
    let out = text;
    for (const r of this.#rules) if (out.includes(r.from)) out = out.split(r.from).join(r.to);
    out = out.replace(CACHE_PATH, "/path/to/tmp");
    for (const p of this.#patterns) out = out.replace(p.pattern, p.to);
    // Match guessed Linux home names before replacing the home fragment of a wrapped lab path.
    out = out.replaceAll(WRAPPED_HOME, "/user/");
    out = out.replace(EMAIL, (m) => (PLACEHOLDER_EMAIL.test(m) ? m : "user@example.com"));
    return out.replace(OSC7501, (_m, body: string, end: string) => `\x1b]7501;${this.#oscBody(body)}${end}`);
  }

  /** Scrubs UTF-8 text. */
  text(text: string): string {
    return new TextDecoder().decode(this.bytes(new TextEncoder().encode(text)));
  }

  /** Scrubs bytes. */
  bytes(bytes: Uint8Array): Uint8Array {
    return fromLatin1(this.binary(latin1(bytes)));
  }

  /** Turns placeholders the agent must resolve (paths) back into the real values. */
  unscrubBytes(bytes: Uint8Array): Uint8Array {
    let out = latin1(bytes);
    for (const r of this.#reverse) if (out.includes(r.from)) out = out.split(r.from).join(r.to);
    return fromLatin1(out);
  }

  unscrubText(text: string): string {
    return new TextDecoder().decode(this.unscrubBytes(new TextEncoder().encode(text)));
  }

  /** `key=value` fields of an OSC 7501 report, with `msg` and `title` decoded, scrubbed and encoded again. */
  #oscBody(body: string): string {
    if (body === "?") return body;
    return body
      .split(":")
      .map((field) => {
        const eq = field.indexOf("=");
        const key = field.slice(0, eq);
        if (eq < 0 || (key !== "msg" && key !== "title")) return field;
        const decoded = b64decode(field.slice(eq + 1));
        if (decoded === undefined) return field;
        const clean = this.text(decoded);
        return clean === decoded ? field : `${key}=${b64encode(clean)}`;
      })
      .join(":");
  }

  /**
   * How many bytes at the end of `text` must wait for more input: the
   * longest tail that could still become a match, or an OSC 7501 sequence
   * that has not ended yet.
   */
  holdBack(text: string): number {
    const osc = text.lastIndexOf(OSC7501_START);
    if (osc >= 0 && text.length - osc < 4200 && !/[\x07]|\x1b\\/.test(text.slice(osc + OSC7501_START.length))) return text.length - osc;
    const cache = CACHE_TAIL.exec(text)?.[0].length ?? 0;
    const tailMax = Math.min(text.length, this.#maxFrom - 1);
    for (let n = tailMax; n > cache; n--) if (this.#tails.has(text.slice(text.length - n))) return n;
    return cache;
  }

  /** A scrubber for one byte stream (terminal output), holding back bytes that may complete a match. */
  stream(): ScrubStream {
    return new ScrubStream(this);
  }
}

/** Scrubs a byte stream split at arbitrary points. */
export class ScrubStream {
  #pending = "";
  constructor(private readonly scrubber: Scrubber) {}

  /** Bytes in; the scrubbed bytes that are safe to pass on now. */
  push(bytes: Uint8Array): Uint8Array {
    const text = this.#pending + latin1(bytes);
    const hold = this.scrubber.holdBack(text);
    this.#pending = text.slice(text.length - hold);
    return fromLatin1(this.scrubber.binary(text.slice(0, text.length - hold)));
  }

  /** Whether bytes are being held. */
  get holding(): boolean {
    return this.#pending.length > 0;
  }

  /** Everything held, scrubbed. */
  flush(): Uint8Array {
    const text = this.#pending;
    this.#pending = "";
    return fromLatin1(this.scrubber.binary(text));
  }
}
