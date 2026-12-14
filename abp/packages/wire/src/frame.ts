/**
 * Binary frames.
 *
 * Every frame is an 8-byte header followed by the payload:
 *
 * ```text
 * offset  size  field
 * 0       1     version   (currently 1)
 * 1       1     kind      (1 = JSON-RPC, 2 = terminal output, 3 = terminal input)
 * 2       2     channel   big-endian; terminal channel for terminal frames, 0 otherwise
 * 4       4     length    big-endian payload length in bytes
 * ```
 *
 * Receivers skip frames whose kind they do not know. A frame with an unknown
 * version or an oversized length is a fatal stream error: the stream cannot be
 * resynchronised and the connection should be closed.
 */

/** Header length in bytes. */
export const HEADER_LEN = 8;

/** Header version written by this package. */
export const FRAME_VERSION = 1;

/** Default maximum payload length (16 MiB). */
export const DEFAULT_MAX_PAYLOAD = 16 * 1024 * 1024;

/** Frame kinds this version knows. Any other kind is returned as is for the caller to skip. */
export const FrameKind = {
  /** One JSON-RPC 2.0 message or batch, UTF-8 JSON. */
  Rpc: 1,
  /** Terminal plane: bytes the terminal program wrote. */
  TerminalOutput: 2,
  /** Terminal plane: bytes to write to the terminal program. */
  TerminalInput: 3,
} as const;

/** A complete frame. */
export interface Frame {
  /** What the payload carries (see {@link FrameKind}). */
  readonly kind: number;
  /** Channel (terminal channel for terminal frames, 0 otherwise). */
  readonly channel: number;
  /** Payload. */
  readonly payload: Uint8Array;
}

/** Frame stream errors. All are fatal for the stream. */
export type FrameError = { readonly kind: "version"; readonly version: number } | { readonly kind: "too_large"; readonly len: number; readonly max: number };

/** A human-readable description of a frame error. */
export function frameErrorMessage(error: FrameError): string {
  switch (error.kind) {
    case "version":
      return `unsupported frame version ${error.version}`;
    case "too_large":
      return `frame payload of ${error.len} bytes exceeds the limit of ${error.max}`;
  }
}

const MAX_U32 = 0xffff_ffff;

/**
 * Encodes a frame. Throws a `RangeError` for a kind outside 0..255, a channel
 * outside 0..65535 or a payload longer than 2^32 - 1 bytes; these are
 * programming errors, not bad input.
 */
export function encodeFrame(kind: number, channel: number, payload: Uint8Array): Uint8Array {
  if (!Number.isInteger(kind) || kind < 0 || kind > 0xff) throw new RangeError(`frame kind ${kind} out of range`);
  if (!Number.isInteger(channel) || channel < 0 || channel > 0xffff) {
    throw new RangeError(`frame channel ${channel} out of range`);
  }
  if (payload.length > MAX_U32) throw new RangeError("frame payload longer than 2^32 - 1 bytes");
  const out = new Uint8Array(HEADER_LEN + payload.length);
  const len = payload.length;
  out[0] = FRAME_VERSION;
  out[1] = kind;
  out[2] = (channel >>> 8) & 0xff;
  out[3] = channel & 0xff;
  out[4] = (len >>> 24) & 0xff;
  out[5] = (len >>> 16) & 0xff;
  out[6] = (len >>> 8) & 0xff;
  out[7] = len & 0xff;
  out.set(payload, HEADER_LEN);
  return out;
}

/**
 * Incremental frame decoder. Push received bytes; get back every frame they
 * complete. Bytes are kept as a list of chunks and only copied once a frame
 * is complete, so feeding the stream byte by byte stays linear.
 */
export class FrameDecoder {
  readonly #maxPayload: number;
  #chunks: Uint8Array[] = [];
  /** Index of the first unread chunk. */
  #head = 0;
  /** Offset into that chunk of the first unread byte. */
  #offset = 0;
  #buffered = 0;
  #failed: FrameError | undefined;

  /** A decoder that rejects payloads above `maxPayload` bytes. */
  constructor(maxPayload: number = DEFAULT_MAX_PAYLOAD) {
    this.#maxPayload = maxPayload;
  }

  /** Bytes buffered but not yet returned as frames. */
  get buffered(): number {
    return this.#buffered;
  }

  /**
   * Appends received bytes and returns every complete frame. After a fatal
   * error the buffer is dropped and every call returns the same error.
   */
  push(bytes: Uint8Array): { frames: Frame[]; error?: FrameError } {
    if (this.#failed) return { frames: [], error: this.#failed };
    if (bytes.length > 0) {
      this.#chunks.push(bytes);
      this.#buffered += bytes.length;
    }
    const frames: Frame[] = [];
    while (this.#buffered >= HEADER_LEN) {
      const head = this.#peek(HEADER_LEN);
      const version = head[0]!;
      if (version !== FRAME_VERSION) return this.#fail(frames, { kind: "version", version });
      const len = ((head[4]! << 24) >>> 0) + (head[5]! << 16) + (head[6]! << 8) + head[7]!;
      if (len > this.#maxPayload) return this.#fail(frames, { kind: "too_large", len, max: this.#maxPayload });
      if (this.#buffered < HEADER_LEN + len) break;
      this.#skip(HEADER_LEN);
      const payload = this.#take(len);
      frames.push({ kind: head[1]!, channel: (head[2]! << 8) | head[3]!, payload });
    }
    return { frames };
  }

  #fail(frames: Frame[], error: FrameError): { frames: Frame[]; error: FrameError } {
    this.#failed = error;
    this.#chunks = [];
    this.#head = 0;
    this.#offset = 0;
    this.#buffered = 0;
    return { frames, error };
  }

  /** Copies the first `n` buffered bytes without consuming them. */
  #peek(n: number): Uint8Array {
    const out = new Uint8Array(n);
    let filled = 0;
    let offset = this.#offset;
    for (let i = this.#head; i < this.#chunks.length; i++) {
      const chunk = this.#chunks[i]!;
      const part = chunk.subarray(offset, Math.min(chunk.length, offset + n - filled));
      out.set(part, filled);
      filled += part.length;
      offset = 0;
      if (filled === n) break;
    }
    return out;
  }

  /** Consumes and returns the first `n` buffered bytes. */
  #take(n: number): Uint8Array {
    const out = new Uint8Array(n);
    let filled = 0;
    while (filled < n) {
      const chunk = this.#chunks[this.#head]!;
      const part = chunk.subarray(this.#offset, Math.min(chunk.length, this.#offset + n - filled));
      out.set(part, filled);
      filled += part.length;
      this.#advance(part.length);
    }
    return out;
  }

  /** Consumes the first `n` buffered bytes. */
  #skip(n: number): void {
    let left = n;
    while (left > 0) {
      const chunk = this.#chunks[this.#head]!;
      const step = Math.min(left, chunk.length - this.#offset);
      this.#advance(step);
      left -= step;
    }
  }

  #advance(n: number): void {
    this.#offset += n;
    this.#buffered -= n;
    if (this.#offset === this.#chunks[this.#head]!.length) {
      this.#head++;
      this.#offset = 0;
      if (this.#head === this.#chunks.length) {
        this.#chunks = [];
        this.#head = 0;
      } else if (this.#head >= 1024 && this.#head * 2 >= this.#chunks.length) {
        this.#chunks = this.#chunks.slice(this.#head);
        this.#head = 0;
      }
    }
  }
}
