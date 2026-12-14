// RFC 6455 framing for a client on an already verified TLS stream. No extensions are negotiated.
import { randomBytes } from "node:crypto";

import { HUB_WS_MAX_MESSAGE_BYTES } from "../shared/constants.js";

export const opcode = { continuation: 0, text: 1, binary: 2, close: 8, ping: 9, pong: 10 } as const;
export const controlPayloadLimit = 125;
const final = 0x80;
const length16 = 126;
const length64 = 127;
const maskBytes = 4;

export function clientFrame(op: number, payload: Uint8Array): Buffer {
  const length = payload.length;
  const offset = length < length16 ? 2 : length <= 0xffff ? 4 : 10;
  const mask = randomBytes(maskBytes);
  const frame = Buffer.allocUnsafe(offset + maskBytes + length);
  frame[0] = final | op;
  if (offset === 2) frame[1] = final | length;
  else if (offset === 4) {
    frame[1] = final | length16;
    frame.writeUInt16BE(length, 2);
  } else {
    frame[1] = final | length64;
    frame.writeBigUInt64BE(BigInt(length), 2);
  }
  mask.copy(frame, offset);
  for (let i = 0; i < length; i++) frame[offset + maskBytes + i] = (payload[i] ?? 0) ^ (mask[i % maskBytes] ?? 0);
  return frame;
}

interface Header {
  readonly op: number;
  readonly fin: boolean;
  readonly offset: number;
  readonly length: number;
}

type Message = { op: number; payload: Buffer };

function readHeader(bytes: Buffer): Header | undefined {
  if (bytes.length < 2) return undefined;
  const first = bytes.readUInt8(0);
  const second = bytes.readUInt8(1);
  const op = first & 0x0f;
  if ((first & 0x70) !== 0 || (second & final) !== 0 || (op > opcode.binary && op < opcode.close) || op > opcode.pong) {
    throw new Error("invalid WebSocket frame header");
  }
  const fin = (first & final) !== 0;
  let length = second;
  let offset = 2;
  if (op >= opcode.close && (!fin || length > controlPayloadLimit)) throw new Error("invalid WebSocket control frame");
  if (length === length16) {
    if (bytes.length < 4) return undefined;
    length = bytes.readUInt16BE(2);
    if (length < length16) throw new Error("non-minimal WebSocket frame length");
    offset = 4;
  } else if (length === length64) {
    if (bytes.length < 10) return undefined;
    const large = bytes.readBigUInt64BE(2);
    if (large <= 0xffffn || large > BigInt(HUB_WS_MAX_MESSAGE_BYTES)) throw new Error("invalid WebSocket frame length");
    length = Number(large);
    offset = 10;
  }
  return { op, fin, length, offset };
}

export class ServerFrames {
  #pending: Buffer = Buffer.alloc(0);
  #fragment: { op: number; parts: Buffer[]; size: number } | undefined;

  push(chunk: Buffer): Message[] {
    const messages: Message[] = [];
    this.#pending = this.#pending.length === 0 ? chunk : Buffer.concat([this.#pending, chunk]);
    for (;;) {
      const head = readHeader(this.#pending);
      if (!head || this.#pending.length < head.offset + head.length) return messages;
      const payload = this.#pending.subarray(head.offset, head.offset + head.length);
      this.#pending = this.#pending.subarray(head.offset + head.length);
      this.#take(head, payload, messages);
    }
  }

  #take(head: Header, payload: Buffer, messages: Message[]): void {
    if (head.op >= opcode.close) {
      messages.push({ op: head.op, payload });
      return;
    }
    if (head.op !== opcode.continuation) {
      if (this.#fragment) throw new Error("WebSocket message interrupted by another data frame");
      if (head.fin) messages.push({ op: head.op, payload });
      else this.#fragment = { op: head.op, parts: [payload], size: payload.length };
      return;
    }
    const fragment = this.#fragment;
    if (!fragment) throw new Error("unexpected WebSocket continuation");
    fragment.size += payload.length;
    if (fragment.size > HUB_WS_MAX_MESSAGE_BYTES) throw new Error("WebSocket message is too large");
    if (payload.length > 0) fragment.parts.push(payload);
    if (head.fin) {
      this.#fragment = undefined;
      messages.push({ op: fragment.op, payload: Buffer.concat(fragment.parts, fragment.size) });
    }
  }
}
