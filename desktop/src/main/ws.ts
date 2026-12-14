// A WebSocket client (RFC 6455) over a socket the caller has already opened and checked against the
// pinned fingerprint. Node's own WebSocket cannot take such a socket, and a dependency for one framing
// layer is not worth it: ABP brings its own length-prefixed frames, so this only carries binary messages,
// answers pings and closes. No extensions are offered, so none can be in use.

import { createHash } from "node:crypto";
import type { Duplex } from "node:stream";

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

export const OP = { continuation: 0x0, text: 0x1, binary: 0x2, close: 0x8, ping: 0x9, pong: 0xa } as const;

/** The `Sec-WebSocket-Accept` a server must answer `key` with. */
export function acceptKey(key: string): string {
  return createHash("sha1")
    .update(key + GUID)
    .digest("base64");
}

/** One final frame from the client; a client masks every frame. */
export function encodeFrame(opcode: number, payload: Uint8Array, mask: Uint8Array): Buffer {
  const len = payload.length;
  const head = len < 126 ? 2 : len < 0x10000 ? 4 : 10;
  const out = Buffer.allocUnsafe(head + 4 + len);
  out[0] = 0x80 | opcode;
  if (len < 126) out[1] = 0x80 | len;
  else if (len < 0x10000) {
    out[1] = 0x80 | 126;
    out.writeUInt16BE(len, 2);
  } else {
    out[1] = 0x80 | 127;
    out.writeBigUInt64BE(BigInt(len), 2);
  }
  for (let i = 0; i < 4; i++) out[head + i] = mask[i] ?? 0;
  for (let i = 0; i < len; i++) out[head + 4 + i] = (payload[i] ?? 0) ^ (mask[i & 3] ?? 0);
  return out;
}

export interface WsMessage {
  readonly opcode: number;
  readonly payload: Buffer;
}

interface Header {
  readonly fin: boolean;
  readonly opcode: number;
  readonly offset: number;
  readonly length: number;
}

/**
 * Reads the server's frames: unmasked, no reserved bits, fragments joined into one message; control frames
 * come out as they arrive, even between fragments. After an error the reader is done and the caller closes.
 */
export class FrameReader {
  #buf: Buffer = Buffer.alloc(0);
  #parts: Buffer[] = [];
  #partOpcode = -1;
  #partLength = 0;
  readonly #max: number;

  constructor(maxMessage: number) {
    this.#max = maxMessage;
  }

  push(chunk: Uint8Array): { messages: WsMessage[]; error?: string } {
    this.#buf = this.#buf.length === 0 ? Buffer.from(chunk) : Buffer.concat([this.#buf, chunk]);
    const messages: WsMessage[] = [];
    for (;;) {
      const header = this.#header();
      if (typeof header === "string") return { messages, error: header };
      if (!header || this.#buf.length < header.offset + header.length) return { messages };
      const payload = Buffer.from(this.#buf.subarray(header.offset, header.offset + header.length));
      this.#buf = this.#buf.subarray(header.offset + header.length);
      const error = this.#take(header, payload, messages);
      if (error) return { messages, error };
    }
  }

  /** The next frame's header, undefined when more bytes are needed, or what is wrong with it. */
  #header(): Header | string | undefined {
    const buf = this.#buf;
    if (buf.length < 2) return undefined;
    const b0 = buf[0] ?? 0;
    const b1 = buf[1] ?? 0;
    if (b0 & 0x70) return "reserved bits set";
    if (b1 & 0x80) return "the server masked a frame";
    const fin = (b0 & 0x80) !== 0;
    const opcode = b0 & 0x0f;
    const control = opcode >= 0x8;
    if (opcode > OP.pong || (opcode > OP.binary && !control)) return `unknown opcode ${opcode}`;
    let length = b1 & 0x7f;
    let offset = 2;
    if (length === 126) {
      if (buf.length < 4) return undefined;
      length = buf.readUInt16BE(2);
      offset = 4;
    } else if (length === 127) {
      if (buf.length < 10) return undefined;
      const big = buf.readBigUInt64BE(2);
      if (big > BigInt(this.#max)) return "message too large";
      length = Number(big);
      offset = 10;
    }
    if (control && (!fin || length > 125)) return "bad control frame";
    if (length > this.#max) return "message too large";
    return { fin, opcode, offset, length };
  }

  #take(header: Header, payload: Buffer, messages: WsMessage[]): string | undefined {
    const { fin, opcode } = header;
    if (opcode >= 0x8) {
      messages.push({ opcode, payload });
      return undefined;
    }
    if (opcode === OP.continuation && this.#partOpcode < 0) return "continuation without a message";
    if (opcode !== OP.continuation && this.#partOpcode >= 0) return "new message before the last one ended";
    if (fin && opcode !== OP.continuation) {
      messages.push({ opcode, payload });
      return undefined;
    }
    if (opcode !== OP.continuation) this.#partOpcode = opcode;
    this.#partLength += payload.length;
    if (this.#partLength > this.#max) return "message too large";
    this.#parts.push(payload);
    if (fin) {
      messages.push({ opcode: this.#partOpcode, payload: Buffer.concat(this.#parts) });
      this.#parts = [];
      this.#partOpcode = -1;
      this.#partLength = 0;
    }
    return undefined;
  }
}

export interface WsHandlers {
  /** A whole data message, its bytes as sent. */
  message(bytes: Uint8Array): void;
  /** Any frame from the server, pongs included: the link is alive. */
  activity(): void;
  /** Once, when the link is gone for any reason. */
  closed(info: { code?: number; error?: string }): void;
}

/**
 * A WebSocket on an upgraded socket. `head` is whatever arrived with the 101 response: Bun hands the first
 * frames over there, Node on the socket afterwards. Nothing is read until `start`, so the owner can get ready
 * first; the socket holds what arrives meanwhile.
 */
export class WsLink {
  readonly #socket: Duplex;
  readonly #head: Uint8Array;
  readonly #reader: FrameReader;
  readonly #handlers: WsHandlers;
  readonly #mask: () => Uint8Array;
  #started = false;
  #done = false;

  constructor(socket: Duplex, head: Uint8Array, handlers: WsHandlers, options: { maxMessage: number; mask: () => Uint8Array }) {
    this.#socket = socket;
    this.#head = head;
    this.#reader = new FrameReader(options.maxMessage);
    this.#handlers = handlers;
    this.#mask = options.mask;
    socket.on("error", (error: Error) => this.#finish({ error: error.message }));
    socket.on("close", () => this.#finish({ code: 1006 }));
  }

  start(): void {
    if (this.#started) return;
    this.#started = true;
    if (this.#head.length > 0) this.#read(this.#head);
    this.#socket.on("data", (chunk: Buffer) => this.#read(chunk));
  }

  get open(): boolean {
    return !this.#done;
  }

  /** Sends one binary message. False when the link is already closed. */
  send(bytes: Uint8Array): boolean {
    return this.#write(OP.binary, bytes);
  }

  ping(): void {
    this.#write(OP.ping, new Uint8Array(0));
  }

  /** Closes with `code` (1000 normal, 1001 going away) and drops the socket. */
  close(code = 1000): void {
    if (this.#done) return;
    const payload = Buffer.alloc(2);
    payload.writeUInt16BE(code);
    this.#write(OP.close, payload);
    this.#socket.end();
    this.#finish({ code });
  }

  #write(opcode: number, payload: Uint8Array): boolean {
    if (this.#done) return false;
    this.#socket.write(encodeFrame(opcode, payload, this.#mask()));
    return true;
  }

  #read(chunk: Uint8Array): void {
    if (this.#done) return;
    const { messages, error } = this.#reader.push(chunk);
    for (const m of messages) {
      if (this.#done) return;
      this.#handlers.activity();
      if (m.opcode === OP.binary || m.opcode === OP.text) this.#handlers.message(new Uint8Array(m.payload));
      else if (m.opcode === OP.ping) this.#write(OP.pong, m.payload);
      else if (m.opcode === OP.close) this.#closedByServer(m.payload);
    }
    if (error && !this.#done) {
      const payload = Buffer.alloc(2);
      payload.writeUInt16BE(1002);
      this.#write(OP.close, payload);
      this.#socket.end();
      this.#finish({ code: 1002, error });
    }
  }

  #closedByServer(payload: Buffer): void {
    const code = payload.length >= 2 ? payload.readUInt16BE(0) : 1005;
    this.#write(OP.close, payload.subarray(0, 2));
    this.#socket.end();
    this.#finish({ code });
  }

  #finish(info: { code?: number; error?: string }): void {
    if (this.#done) return;
    this.#done = true;
    this.#handlers.closed(info);
  }
}
