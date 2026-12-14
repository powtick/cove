// One bounded, newline-delimited request and reply on a private local Unix socket.
import { chmod, lstat, unlink } from "node:fs/promises";
import { createConnection, createServer, type Server, type Socket } from "node:net";
import { dirname } from "node:path";

import { ADMIN_MAX_FRAME_BYTES, HUB_TRANSPORT_TIMEOUT_MS } from "../shared/constants.js";
import { ensureSecureDir, SECURE_FILE_MODE } from "../shared/json-file.js";

function hasCode(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === code;
}

async function socketEntry(path: string) {
  return lstat(path).catch((error: unknown) => {
    if (!hasCode(error, "ENOENT")) throw error;
    return undefined;
  });
}

async function removeStaleSocket(path: string): Promise<void> {
  const before = await socketEntry(path);
  if (before === undefined) return;
  if (!before.isSocket()) throw new Error("admin socket path is not a socket");
  const probe = createConnection(path);
  try {
    await new Promise<void>((resolve, reject) => {
      probe.once("connect", resolve);
      probe.on("error", reject);
      probe.setTimeout(HUB_TRANSPORT_TIMEOUT_MS, () => probe.destroy(new Error("admin socket did not answer")));
    });
    throw new Error("admin socket is already in use");
  } catch (error) {
    if (!hasCode(error, "ECONNREFUSED") && !hasCode(error, "ENOENT")) throw error;
  } finally {
    probe.destroy();
  }
  const after = await socketEntry(path);
  if (after === undefined) return;
  if (before.ino !== after.ino || before.dev !== after.dev) throw new Error("admin socket changed during start");
  await unlink(path);
}

function frame(socket: Socket): Promise<string> {
  return new Promise((resolve, reject) => {
    let length = 0;
    const chunks: Buffer[] = [];
    socket.on("error", reject);
    socket.once("close", () => reject(new Error("admin socket closed before replying")));
    socket.setTimeout(HUB_TRANSPORT_TIMEOUT_MS, () => socket.destroy(new Error("admin socket timed out")));
    socket.on("data", function read(chunk: Buffer) {
      const newline = chunk.indexOf(0x0a);
      const content = newline === -1 ? chunk : chunk.subarray(0, newline);
      length += content.length;
      if (length > ADMIN_MAX_FRAME_BYTES) {
        socket.destroy(new Error("admin socket frame too large"));
      } else {
        chunks.push(content);
        if (newline !== -1) {
          socket.off("data", read);
          resolve(Buffer.concat(chunks, length).toString("utf8"));
        }
      }
    });
  });
}

function encode(value: unknown): string {
  const text = JSON.stringify(value);
  if (text === undefined || Buffer.byteLength(text) > ADMIN_MAX_FRAME_BYTES) throw new Error("invalid admin socket frame");
  return text + "\n";
}

function close(server: Server): Promise<void> {
  return new Promise((resolve, reject) => server.close((error) => (error === undefined ? resolve() : reject(error))));
}

/** Drains requests that already arrived before stop, so the caller can then close its database. */
export async function listenUnixRpc(path: string, handle: (request: string) => Promise<unknown>): Promise<{ drain(): Promise<void>; stop(): Promise<void> }> {
  await ensureSecureDir(dirname(path));
  await removeStaleSocket(path);
  const sockets = new Set<Socket>();
  const pending = new Set<Promise<void>>();
  let draining = false;
  const drain = async () => {
    draining = true;
    for (const socket of sockets) socket.destroy();
    await Promise.all(pending);
  };
  const server = createServer((socket) => {
    if (draining) {
      socket.destroy();
      return;
    }
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    const work = frame(socket)
      .then((text) => {
        sockets.delete(socket);
        return handle(text);
      })
      .then((answer) => {
        if (!socket.destroyed)
          return new Promise<void>((resolve) => {
            socket.once("close", resolve);
            socket.end(encode(answer), resolve);
          });
      })
      .catch(() => socket.destroy())
      .then(() => {
        pending.delete(work);
      });
    pending.add(work);
  });
  await new Promise<void>((resolve, reject) => {
    server.on("error", reject);
    server.listen(path, resolve);
  });
  try {
    await chmod(path, SECURE_FILE_MODE);
  } catch (error) {
    await drain();
    await close(server);
    throw error;
  }
  return {
    drain,
    async stop() {
      await drain();
      await close(server);
    },
  };
}

export async function callUnixRpc(path: string, request: unknown): Promise<string> {
  const line = encode(request);
  const socket = createConnection(path);
  const reply = frame(socket);
  try {
    socket.write(line);
    return await reply;
  } finally {
    socket.destroy();
  }
}
