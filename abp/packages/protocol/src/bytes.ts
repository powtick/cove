/**
 * Byte helpers that work in every JavaScript runtime: UTF-8 and base64.
 *
 * UTF-8 decoding replaces each maximal invalid subsequence with U+FFFD, the
 * same way every conforming decoder does, so text derived from bytes is
 * identical across languages.
 */

const REPLACEMENT = 0xfffd;

// Every JavaScript runtime has these two; the types of the language alone do not name them.
declare const TextEncoder: new () => { encode(text: string): Uint8Array };
declare const TextDecoder: new (label: "utf-8", options: { readonly fatal: true; readonly ignoreBOM: true }) => { decode(bytes: Uint8Array): string };

const encoder = new TextEncoder();
const strict = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** Encodes a string as UTF-8. Lone surrogates become U+FFFD. */
export function utf8Encode(text: string): Uint8Array {
  return encoder.encode(text);
}

/** Where the last whole sequence ends: a chunk can cut one off. */
function wholeEnd(bytes: Uint8Array): number {
  for (let i = bytes.length - 1; i >= 0 && i > bytes.length - 4; i--) {
    const b = bytes[i]!;
    if ((b & 0xc0) === 0x80) continue;
    const length = b >= 0xf0 ? 4 : b >= 0xe0 ? 3 : b >= 0xc0 ? 2 : 1;
    return i + length > bytes.length ? i : bytes.length;
  }
  return bytes.length;
}

/**
 * Incremental UTF-8 decoder. An incomplete sequence at the end of a chunk is
 * kept for the next one; invalid bytes become U+FFFD.
 */
export class Utf8Decoder {
  #codePoint = 0;
  #needed = 0;
  #seen = 0;
  #lower = 0x80;
  #upper = 0xbf;
  #errors = 0;

  /** Number of U+FFFD substitutions made so far. */
  get errors(): number {
    return this.#errors;
  }

  /** Decodes as much of the pending bytes plus `bytes` as possible. */
  push(bytes: Uint8Array): string {
    let text = "";
    let at = 0;
    while (this.#needed > 0 && at < bytes.length) text += this.#decode(bytes.subarray(at, ++at));
    const rest = at === 0 ? bytes : bytes.subarray(at);
    // The runtime decodes what is whole and valid far faster. The rest goes byte by byte.
    const end = wholeEnd(rest);
    const whole = end > 0 ? utf8DecodeStrict(rest.subarray(0, end)) : undefined;
    return text + (whole === undefined ? this.#decode(rest) : whole + this.#decode(rest.subarray(end)));
  }

  #decode(bytes: Uint8Array): string {
    const units: number[] = [];
    const emit = (cp: number): void => {
      if (cp >= 0x10000) {
        const v = cp - 0x10000;
        units.push(0xd800 + (v >> 10), 0xdc00 + (v & 0x3ff));
      } else {
        units.push(cp);
      }
    };
    for (let i = 0; i < bytes.length; i++) {
      const b = bytes[i]!;
      if (this.#needed === 0) {
        if (b <= 0x7f) {
          emit(b);
        } else if (b >= 0xc2 && b <= 0xdf) {
          this.#needed = 1;
          this.#codePoint = b & 0x1f;
        } else if (b >= 0xe0 && b <= 0xef) {
          if (b === 0xe0) this.#lower = 0xa0;
          if (b === 0xed) this.#upper = 0x9f;
          this.#needed = 2;
          this.#codePoint = b & 0x0f;
        } else if (b >= 0xf0 && b <= 0xf4) {
          if (b === 0xf0) this.#lower = 0x90;
          if (b === 0xf4) this.#upper = 0x8f;
          this.#needed = 3;
          this.#codePoint = b & 0x07;
        } else {
          this.#errors++;
          emit(REPLACEMENT);
        }
        continue;
      }
      if (b < this.#lower || b > this.#upper) {
        this.#reset();
        this.#errors++;
        emit(REPLACEMENT);
        i--; // reprocess this byte as the start of a new sequence
        continue;
      }
      this.#lower = 0x80;
      this.#upper = 0xbf;
      this.#codePoint = (this.#codePoint << 6) | (b & 0x3f);
      this.#seen++;
      if (this.#seen === this.#needed) {
        emit(this.#codePoint);
        this.#reset();
      }
    }
    return unitsToString(units);
  }

  /** Flushes an incomplete trailing sequence as U+FFFD. */
  finish(): string {
    if (this.#needed === 0) return "";
    this.#reset();
    this.#errors++;
    return String.fromCharCode(REPLACEMENT);
  }

  #reset(): void {
    this.#codePoint = 0;
    this.#needed = 0;
    this.#seen = 0;
    this.#lower = 0x80;
    this.#upper = 0xbf;
  }
}

function unitsToString(units: number[]): string {
  let out = "";
  for (let i = 0; i < units.length; i += 8192) {
    out += String.fromCharCode(...units.slice(i, i + 8192));
  }
  return out;
}

/** Decodes UTF-8, replacing invalid bytes with U+FFFD. */
export function utf8Decode(bytes: Uint8Array): string {
  const decoder = new Utf8Decoder();
  return decoder.push(bytes) + decoder.finish();
}

/** Decodes UTF-8, or returns `undefined` if the bytes are not valid UTF-8. */
export function utf8DecodeStrict(bytes: Uint8Array): string | undefined {
  try {
    return strict.decode(bytes);
  } catch {
    return undefined;
  }
}

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** Standard base64 with padding. */
export function base64Encode(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const len = Math.min(3, bytes.length - i);
    const n = (bytes[i]! << 16) | ((len > 1 ? bytes[i + 1]! : 0) << 8) | (len > 2 ? bytes[i + 2]! : 0);
    for (let j = 0; j < 4; j++) {
      out += j <= len ? ALPHABET[(n >> (18 - 6 * j)) & 0x3f] : "=";
    }
  }
  return out;
}

function sextet(c: number): number {
  if (c >= 0x41 && c <= 0x5a) return c - 0x41;
  if (c >= 0x61 && c <= 0x7a) return c - 0x61 + 26;
  if (c >= 0x30 && c <= 0x39) return c - 0x30 + 52;
  if (c === 0x2b) return 62;
  if (c === 0x2f) return 63;
  return -1;
}

/**
 * Decodes standard base64. Padding is optional; anything else that is not
 * canonical (bad characters, bad padding, non-zero trailing bits) gives
 * `undefined`.
 */
export function base64Decode(text: string): Uint8Array | undefined {
  let end = text.length;
  const padAt = text.indexOf("=");
  if (padAt >= 0) {
    const pad = text.slice(padAt);
    if (text.length % 4 !== 0 || pad.length > 2 || /[^=]/.test(pad)) return undefined;
    end = padAt;
  }
  if (end % 4 === 1) return undefined;
  const out: number[] = [];
  for (let i = 0; i < end; i += 4) {
    const chunk = Math.min(4, end - i);
    let n = 0;
    for (let j = 0; j < chunk; j++) {
      const v = sextet(text.charCodeAt(i + j));
      if (v < 0) return undefined;
      n |= v << (18 - 6 * j);
    }
    const produced = chunk - 1;
    for (let j = 0; j < produced; j++) out.push((n >> (16 - 8 * j)) & 0xff);
    const usedBits = 8 * produced;
    const totalBits = 6 * chunk;
    if (totalBits > usedBits && (n & ((1 << (24 - usedBits)) - 1) & ~((1 << (24 - totalBits)) - 1)) !== 0) {
      return undefined;
    }
  }
  return Uint8Array.from(out);
}

/** Concatenates byte arrays. */
export function concatBytes(...parts: Uint8Array[]): Uint8Array {
  let len = 0;
  for (const p of parts) len += p.length;
  const out = new Uint8Array(len);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** Whether two byte arrays hold the same bytes. */
export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
