// Upgrade the same verified TLS stream used for HTTPS and expose the node's WebSocket transport interface.
import { createHash, randomBytes } from "node:crypto";
import type { ClientRequest } from "node:http";
import type { Duplex } from "node:stream";

import { pinnedGet } from "./hub-tls.js";
import type { WsConnection, WsDialOptions } from "./socket.js";
import { clientFrame, controlPayloadLimit, opcode, ServerFrames } from "./websocket-frames.js";

const upgradeGuid = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

type CloseInfo = { code?: number; reason?: string };

function subscribe<T>(listeners: Set<(value: T) => void>, listener: (value: T) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function closePayload(code: number, reason: string): Buffer {
  const text = Buffer.from(reason, "utf8");
  let length = Math.min(text.length, controlPayloadLimit - 2);
  // Trim at a code point boundary, not the middle of a multibyte sequence.
  while (length < text.length && ((text[length] ?? 0) & 0xc0) === 0x80) length -= 1;
  const payload = Buffer.allocUnsafe(2 + length);
  payload.writeUInt16BE(code, 0);
  text.copy(payload, 2, 0, length);
  return payload;
}

class PinnedWebSocket implements WsConnection {
  readonly #socket: Duplex;
  readonly #frames = new ServerFrames();
  readonly #texts = new Set<(text: string) => void>();
  readonly #binaries = new Set<(bytes: Uint8Array) => void>();
  readonly #closes = new Set<(info: CloseInfo) => void>();
  readonly #activity = new Set<() => void>();
  #closed = false;
  #closeInfo: CloseInfo | undefined;

  constructor(socket: Duplex) {
    this.#socket = socket;
    this.#socket.pause();
    socket.on("error", (error: Error) => this.#finish({ code: 1006, reason: error.message }));
    socket.once("close", () => this.#finish({ code: 1006 }));
  }

  start(head: Buffer): void {
    if (this.#closed) return;
    if (head.length > 0) this.#read(head);
    if (this.#closed) return;
    this.#socket.on("data", (chunk: Buffer) => this.#read(chunk));
    this.#socket.resume();
  }

  sendText(text: string): void {
    this.#send(opcode.text, Buffer.from(text, "utf8"));
  }

  sendBinary(bytes: Uint8Array): void {
    this.#send(opcode.binary, bytes);
  }

  close(code = 1000, reason = ""): void {
    this.#closeWith(closePayload(code, reason));
  }

  ping(): void {
    this.#send(opcode.ping, Buffer.alloc(0));
  }

  onActivity(listener: () => void): () => void {
    return subscribe(this.#activity, listener);
  }

  onText(listener: (text: string) => void): () => void {
    return subscribe(this.#texts, listener);
  }

  onBinary(listener: (bytes: Uint8Array) => void): () => void {
    return subscribe(this.#binaries, listener);
  }

  onClose(listener: (info: CloseInfo) => void): () => void {
    if (!this.#closed) return subscribe(this.#closes, listener);
    if (this.#closeInfo) listener(this.#closeInfo);
    return () => undefined;
  }

  #send(op: number, payload: Uint8Array): void {
    if (!this.#closed && !this.#socket.destroyed) this.#socket.write(clientFrame(op, payload));
  }

  #closeWith(payload: Buffer, info?: CloseInfo): void {
    if (this.#closed) return;
    if (!this.#socket.destroyed) this.#socket.end(clientFrame(opcode.close, payload));
    this.#finish(info);
  }

  #finish(info?: CloseInfo): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#closeInfo = info;
    // As with the unpinned transport, the owner already knows about a close it initiated.
    if (info) {
      for (const listener of this.#closes) listener(info);
    }
    this.#closes.clear();
    this.#texts.clear();
    this.#binaries.clear();
    this.#activity.clear();
  }

  #read(chunk: Buffer): void {
    for (const listener of this.#activity) listener();
    try {
      for (const { op, payload } of this.#frames.push(chunk)) this.#receive(op, payload);
    } catch {
      const reason = "invalid WebSocket frame";
      this.#closeWith(closePayload(1002, reason), { code: 1002, reason });
    }
  }

  #receive(op: number, bytes: Buffer): void {
    if (this.#closed) return;
    if (op === opcode.ping) this.#send(opcode.pong, bytes);
    if (op === opcode.close) {
      if (bytes.length === 1) throw new Error("invalid WebSocket close frame");
      const code = bytes.length >= 2 ? bytes.readUInt16BE(0) : 1005;
      const reason = utf8.decode(bytes.subarray(2));
      this.#closeWith(bytes, { code, reason });
    }
    if (op === opcode.text) {
      const text = utf8.decode(bytes);
      for (const listener of this.#texts) listener(text);
    }
    if (op === opcode.binary) {
      const payload = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      for (const listener of this.#binaries) listener(payload);
    }
  }
}

export function dialPinnedWebSocket(options: WsDialOptions, fingerprint: string): Promise<WsConnection> {
  const url = new URL(options.url);
  if (url.protocol !== "wss:") return Promise.reject(new Error("a pinned WebSocket requires WSS"));
  const key = randomBytes(16).toString("base64");
  const accept = createHash("sha1")
    .update(key + upgradeGuid)
    .digest("base64");
  const headers = new Headers(options.headers);
  if (options.bearerToken !== undefined) headers.set("authorization", `Bearer ${options.bearerToken}`);
  headers.set("connection", "Upgrade");
  headers.set("upgrade", "websocket");
  headers.set("sec-websocket-version", "13");
  headers.set("sec-websocket-key", key);
  headers.delete("sec-websocket-extensions");
  headers.delete("sec-websocket-protocol");
  const upgrade = (req: ClientRequest) =>
    new Promise<WsConnection>((resolve, reject) => {
      req.once("error", reject);
      req.once("response", (res) => {
        res.resume();
        reject(new Error(`hub refused the WebSocket upgrade (${res.statusCode ?? 0})`));
      });
      req.once("upgrade", (res, socket, head) => {
        if (
          res.statusCode !== 101 ||
          res.headers.upgrade?.toLowerCase() !== "websocket" ||
          res.headers["sec-websocket-accept"] !== accept ||
          res.headers["sec-websocket-extensions"] !== undefined ||
          res.headers["sec-websocket-protocol"] !== undefined
        ) {
          socket.destroy();
          reject(new Error("hub sent an invalid WebSocket upgrade"));
          return;
        }
        socket.setTimeout(0);
        const connection = new PinnedWebSocket(socket);
        resolve(connection);
        // Let the caller subscribe before reading bytes delivered with the upgrade or immediately after it.
        setImmediate(() => connection.start(head));
      });
      req.end();
    });
  return pinnedGet({ url, fingerprint, headers: Object.fromEntries(headers), signal: options.signal }, upgrade);
}
