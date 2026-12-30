// Local line-framed NDJSON sockets (Unix domain sockets or Windows named pipes) and WebSocket client
// abstractions isolated in `platform/`.
import { chmod } from "node:fs/promises";
import { dirname } from "node:path";
import type { Socket } from "bun";

import { ensureSecureDir, removeIfExists, SECURE_FILE_MODE } from "../shared/json-file.js";
import { isNamedPipePath } from "../shared/node-socket.js";
import { dialPinnedWebSocket } from "./pinned-websocket.js";

export interface UnixLineConnection {
  sendLine(line: string): void;
  close(): void;
  onLine(listener: (line: string) => void): () => void;
  onClose(listener: () => void): () => void;
}

export interface UnixLineServer {
  readonly path: string;
  stop(): Promise<void>;
}

export interface UnixSocketTransport {
  listen(path: string, onConnection: (conn: UnixLineConnection) => void): Promise<UnixLineServer>;
  connect(path: string): Promise<UnixLineConnection>;
}

interface SocketState {
  buffer: string;
  closed: boolean;
  ending: boolean;
  blocked: boolean;
  readonly decoder: TextDecoder;
  readonly out: Set<Uint8Array>;
  offset: number;
  readonly lineListeners: Set<(line: string) => void>;
  readonly closeListeners: Set<() => void>;
}

function makeSocketState(): SocketState {
  return {
    buffer: "",
    closed: false,
    ending: false,
    blocked: false,
    decoder: new TextDecoder(),
    out: new Set(),
    offset: 0,
    lineListeners: new Set(),
    closeListeners: new Set(),
  };
}

function feedChunk(state: SocketState, chunk: Buffer | Uint8Array): void {
  state.buffer += state.decoder.decode(chunk, { stream: true });
  deliverLines(state);
}

function deliverLines(state: SocketState): void {
  let from = 0;
  // In particular, keep the bytes of a line that arrives before its listener is registered.
  while (state.lineListeners.size > 0) {
    const nl = state.buffer.indexOf("\n", from);
    if (nl < 0) break;
    const line = state.buffer.slice(from, nl).replace(/\r$/, "");
    from = nl + 1;
    if (line.length === 0) continue;
    for (const listener of state.lineListeners) listener(line);
  }
  if (from > 0) state.buffer = state.buffer.slice(from);
}

const encoder = new TextEncoder();

/** Bun's low-level write returns only the bytes accepted, not a buffered write. */
function drainOut(socket: Socket<SocketState>): void {
  const state = socket.data;
  if (state.closed) return;
  state.blocked = false;
  for (const frame of state.out) {
    const pending = frame.subarray(state.offset);
    const n = socket.write(pending);
    if (n < 0) {
      markClosed(state);
      return;
    }
    if (n < pending.length) {
      state.offset += n;
      state.blocked = true;
      return;
    }
    state.out.delete(frame);
    state.offset = 0;
  }
  if (state.ending) {
    socket.end();
    markClosed(state);
  }
}

function markClosed(state: SocketState): void {
  if (state.closed) return;
  state.closed = true;
  state.out.clear();
  for (const listener of state.closeListeners) listener();
}

const noop = (): void => undefined;

function wrapBunSocket(socket: Socket<SocketState>, state: SocketState): UnixLineConnection {
  return {
    sendLine(line) {
      if (state.closed || state.ending) return;
      state.out.add(encoder.encode(`${line}\n`));
      if (!state.blocked) drainOut(socket);
    },
    close() {
      if (state.closed || state.ending) return;
      state.ending = true;
      if (!state.blocked) drainOut(socket);
    },
    onLine(listener) {
      state.lineListeners.add(listener);
      if (state.buffer.length > 0) queueMicrotask(() => deliverLines(state));
      return () => {
        state.lineListeners.delete(listener);
      };
    },
    onClose(listener) {
      if (state.closed) {
        listener();
        return noop;
      }
      state.closeListeners.add(listener);
      return () => {
        state.closeListeners.delete(listener);
      };
    },
  };
}

export function createBunUnixTransport(): UnixSocketTransport {
  return {
    async listen(path, onConnection) {
      // Bun 1.4.5 listens on Windows named pipes through the same `unix` field; only file sockets
      // have a directory, a mode and a leftover entry to remove.
      const pipe = isNamedPipePath(path);
      if (!pipe) {
        await ensureSecureDir(dirname(path));
        await removeIfExists(path);
      }
      const listener = Bun.listen<SocketState>({
        unix: path,
        socket: {
          open(socket) {
            const state = makeSocketState();
            socket.data = state;
            onConnection(wrapBunSocket(socket, state));
          },
          data(socket, data) {
            feedChunk(socket.data, data);
          },
          drain: drainOut,
          close(socket) {
            markClosed(socket.data);
          },
          error(socket) {
            markClosed(socket.data);
          },
        },
      });
      if (!pipe) await chmod(path, SECURE_FILE_MODE);
      return {
        path,
        async stop() {
          listener.stop(true);
          if (!pipe) await removeIfExists(path);
        },
      };
    },
    async connect(path) {
      const state = makeSocketState();
      const socket = await Bun.connect<SocketState>({
        unix: path,
        data: state,
        socket: {
          open: noop,
          data(sock, data) {
            feedChunk(sock.data, data);
          },
          drain: drainOut,
          close(sock) {
            markClosed(sock.data);
          },
          error(sock) {
            markClosed(sock.data);
          },
        },
      });
      return wrapBunSocket(socket, state);
    },
  };
}

// ------------------------------------------------------------------ raw byte streams (a terminal host's protocol)

/** A duplex byte stream: framing is the protocol's business, not the transport's. */
export interface ByteStream {
  write(bytes: Uint8Array): void;
  close(): void;
  onData(listener: (bytes: Uint8Array) => void): () => void;
  onClose(listener: () => void): () => void;
}

/** Dials a local byte stream, such as a terminal manager's Unix socket. */
export interface ByteStreamDialer {
  dial(path: string): Promise<ByteStream>;
}

interface ByteState {
  closed: boolean;
  ending: boolean;
  blocked: boolean;
  readonly out: Uint8Array[];
  offset: number;
  readonly dataListeners: Set<(bytes: Uint8Array) => void>;
  readonly closeListeners: Set<() => void>;
}

function makeByteState(): ByteState {
  return { closed: false, ending: false, blocked: false, out: [], offset: 0, dataListeners: new Set(), closeListeners: new Set() };
}

function drainByteOut(socket: Socket<ByteState>): void {
  const state = socket.data;
  if (state.closed) return;
  state.blocked = false;
  while (state.out.length > 0) {
    const frame = state.out[0];
    if (frame === undefined) return;
    const pending = frame.subarray(state.offset);
    const n = socket.write(pending);
    if (n < 0) {
      markByteClosed(state);
      return;
    }
    if (n < pending.length) {
      state.offset += n;
      state.blocked = true;
      return;
    }
    state.out.shift();
    state.offset = 0;
  }
  if (state.ending) {
    socket.end();
    markByteClosed(state);
  }
}

function markByteClosed(state: ByteState): void {
  if (state.closed) return;
  state.closed = true;
  state.out.length = 0;
  for (const listener of state.closeListeners) listener();
}

function wrapBunByteSocket(socket: Socket<ByteState>, state: ByteState): ByteStream {
  return {
    write(bytes) {
      if (state.closed || state.ending || bytes.length === 0) return;
      state.out.push(bytes);
      if (!state.blocked) drainByteOut(socket);
    },
    close() {
      if (state.closed || state.ending) return;
      state.ending = true;
      if (!state.blocked) drainByteOut(socket);
    },
    onData(listener) {
      state.dataListeners.add(listener);
      return () => {
        state.dataListeners.delete(listener);
      };
    },
    onClose(listener) {
      if (state.closed) {
        listener();
        return noop;
      }
      state.closeListeners.add(listener);
      return () => {
        state.closeListeners.delete(listener);
      };
    },
  };
}

export function createBunByteStreamDialer(): ByteStreamDialer {
  return {
    async dial(path) {
      const state = makeByteState();
      const socket = await Bun.connect<ByteState>({
        unix: path,
        data: state,
        socket: {
          open: noop,
          data(sock, data) {
            for (const listener of sock.data.dataListeners) listener(new Uint8Array(data));
          },
          drain: drainByteOut,
          close(sock) {
            markByteClosed(sock.data);
          },
          error(sock) {
            markByteClosed(sock.data);
          },
        },
      });
      return wrapBunByteSocket(socket, state);
    },
  };
}

// ------------------------------------------------------------------ WebSocket client

export interface WsConnection {
  sendText(text: string): void;
  sendBinary(bytes: Uint8Array): void;
  close(code?: number, reason?: string): void;
  onText(listener: (text: string) => void): () => void;
  onBinary(listener: (bytes: Uint8Array) => void): () => void;
  onClose(listener: (info: { code?: number; reason?: string }) => void): () => void;
  /** Asks the other end for a sign of life. Absent where the transport has no ping, and then nobody waits for one. */
  ping?(): void;
  /** Whatever arrives, answers to a ping included. */
  onActivity?(listener: () => void): () => void;
}

export interface WsDialOptions {
  readonly url: string;
  readonly bearerToken?: string;
  readonly fingerprint?: string;
  readonly headers?: Readonly<Record<string, string>>;
  /** Gives up a pinned dial that has not opened yet. */
  readonly signal?: AbortSignal;
}

export interface WsDialer {
  dial(options: WsDialOptions): Promise<WsConnection>;
}

export function createBunWsDialer(): WsDialer {
  return {
    async dial(options) {
      if (options.fingerprint !== undefined) return dialPinnedWebSocket(options, options.fingerprint);
      return new Promise<WsConnection>((resolve, reject) => {
        const headers: Record<string, string> = { ...(options.headers ?? {}) };
        if (options.bearerToken !== undefined) {
          headers.Authorization = `Bearer ${options.bearerToken}`;
        }
        const ws = new WebSocket(options.url, { headers });
        ws.binaryType = "arraybuffer";

        const textListeners = new Set<(text: string) => void>();
        const binaryListeners = new Set<(bytes: Uint8Array) => void>();
        const closeListeners = new Set<(info: { code?: number; reason?: string }) => void>();
        let opened = false;
        let closed = false;

        const conn: WsConnection = {
          sendText(text) {
            if (!closed && ws.readyState === WebSocket.OPEN) ws.send(text);
          },
          sendBinary(bytes) {
            if (!closed && ws.readyState === WebSocket.OPEN) ws.send(bytes);
          },
          close(code = 1000, reason = "") {
            if (!closed) {
              closed = true;
              ws.close(code, reason.slice(0, 120));
            }
          },
          onText(listener) {
            textListeners.add(listener);
            return () => {
              textListeners.delete(listener);
            };
          },
          onBinary(listener) {
            binaryListeners.add(listener);
            return () => {
              binaryListeners.delete(listener);
            };
          },
          onClose(listener) {
            closeListeners.add(listener);
            return () => {
              closeListeners.delete(listener);
            };
          },
        };

        ws.addEventListener("open", () => {
          opened = true;
          resolve(conn);
        });

        ws.addEventListener("message", (event) => {
          if (typeof event.data === "string") {
            for (const listener of textListeners) listener(event.data);
          } else if (event.data instanceof ArrayBuffer) {
            const bytes = new Uint8Array(event.data);
            for (const listener of binaryListeners) listener(bytes);
          }
        });

        ws.addEventListener("error", () => {
          if (!opened) {
            reject(new Error(`WebSocket connection failed: ${options.url}`));
          }
        });

        ws.addEventListener("close", (event) => {
          if (!opened) {
            reject(new Error(`WebSocket closed before open (${event.code})`));
            return;
          }
          if (closed) return;
          closed = true;
          for (const listener of closeListeners) listener({ code: event.code, reason: event.reason });
        });
      });
    },
  };
}
