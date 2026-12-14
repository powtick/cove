// FD-bound filesystem primitives (`O_NOFOLLOW`, `O_DIRECTORY`, `fstat`, FD-only reads/hashing, atomic temp writes)
// isolated in `platform/` so node file/repo operations bind policy verification directly to open descriptors.
import { createHash } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import { type FileHandle, link, open, unlink } from "node:fs/promises";
import { join } from "node:path";
import { FS_DOWNLOAD_CHUNK_BYTES } from "../shared/constants.js";

import { removeIfExists } from "../shared/json-file.js";
import { randomToken } from "./crypto.js";

const HASH_CHUNK_BYTES = 64 * 1024;

export interface FileIdentity {
  readonly dev: number;
  readonly ino: number;
}

export function sameFileIdentity(a: FileIdentity, b: FileIdentity): boolean {
  return a.dev === b.dev && a.ino === b.ino;
}

export function errnoCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const desc = Object.getOwnPropertyDescriptor(error, "code");
  return typeof desc?.value === "string" ? desc.value : undefined;
}

export function isAccessDeniedErrno(code: string | undefined): boolean {
  return code === "EACCES" || code === "EPERM" || code === "ELOOP";
}

/** Opens a regular file without following a final symlink (`O_RDONLY | O_NOFOLLOW`). */
export function openFileNoFollow(absPath: string): Promise<FileHandle> {
  return open(absPath, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
}

/** Opens a directory without following a final symlink (`O_RDONLY | O_DIRECTORY | O_NOFOLLOW`). */
export function openDirNoFollow(absPath: string): Promise<FileHandle> {
  return open(absPath, fsConstants.O_RDONLY | fsConstants.O_DIRECTORY | fsConstants.O_NOFOLLOW);
}

/** Reads up to `length` bytes at `offset` directly from an already-verified open `FileHandle`. */
export async function readSliceFromHandle(handle: FileHandle, offset: number, length: number): Promise<Uint8Array> {
  if (length <= 0) return new Uint8Array(0);
  const buf = Buffer.alloc(length);
  const { bytesRead } = await handle.read(buf, 0, length, offset);
  return new Uint8Array(buf.subarray(0, bytesRead));
}

/** Reads the complete content of an already-verified open `FileHandle` sequentially from offset 0. */
export async function readAllFromHandle(handle: FileHandle, expectedMaxBytes?: number): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  let offset = 0;
  const buf = Buffer.alloc(HASH_CHUNK_BYTES);
  for (;;) {
    const { bytesRead } = await handle.read(buf, 0, buf.byteLength, offset);
    if (bytesRead === 0) break;
    chunks.push(new Uint8Array(buf.subarray(0, bytesRead)));
    total += bytesRead;
    offset += bytesRead;
    if (expectedMaxBytes !== undefined && total > expectedMaxBytes) {
      throw Object.assign(new Error("file grew beyond limit"), { code: "EFBIG" });
    }
  }
  const out = new Uint8Array(total);
  let cursor = 0;
  for (const chunk of chunks) {
    out.set(chunk, cursor);
    cursor += chunk.byteLength;
  }
  return out;
}

/** Computes SHA-256 hex digest by reading chunks directly from an already-verified open `FileHandle`. */
export async function hashFileHandle(handle: FileHandle): Promise<string> {
  const hash = createHash("sha256");
  const buf = Buffer.alloc(HASH_CHUNK_BYTES);
  let offset = 0;
  for (;;) {
    const { bytesRead } = await handle.read(buf, 0, buf.byteLength, offset);
    if (bytesRead === 0) break;
    hash.update(buf.subarray(0, bytesRead));
    offset += bytesRead;
  }
  return hash.digest("hex");
}

/** Creates an exclusive (`O_CREAT | O_EXCL | O_NOFOLLOW`) temporary file in `dir`, writes, fchmods, and fsyncs it. */
export async function writeTempFileNoFollow(dir: string, prefix: string, bytes: Uint8Array, mode: number): Promise<string> {
  const tmpPath = join(dir, `.${prefix}-${randomToken(8)}.tmp`);
  const flags = fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY | fsConstants.O_NOFOLLOW;
  let fh: FileHandle | undefined;
  try {
    fh = await open(tmpPath, flags, mode);
    await fh.writeFile(bytes);
    await fh.chmod(mode);
    await fh.sync();
    await fh.close();
    fh = undefined;
    return tmpPath;
  } catch (error) {
    if (fh !== undefined) await fh.close().catch(() => undefined);
    await removeIfExists(tmpPath).catch(() => undefined);
    throw error;
  }
}

/**
 * Atomically publishes a newly created temp file to `targetPath` without overwriting any existing entry or symlink.
 * Uses `link()` + `unlink()` so concurrent creation or symlink swaps fail safely with `EEXIST`.
 */
export async function publishNewFileExclusive(tmpPath: string, targetPath: string): Promise<"ok" | "exists"> {
  try {
    await link(tmpPath, targetPath);
    await unlink(tmpPath).catch(() => undefined);
    return "ok";
  } catch (error) {
    await removeIfExists(tmpPath).catch(() => undefined);
    if (errnoCode(error) === "EEXIST") return "exists";
    throw error;
  }
}

/** Read from the verified descriptor, not the pathname, and never buffer the whole file. */
export async function* blobChunks(handle: FileHandle, size: number): AsyncIterable<Uint8Array> {
  for (let offset = 0; offset < size; ) {
    const bytes = await readSliceFromHandle(handle, offset, Math.min(size - offset, FS_DOWNLOAD_CHUNK_BYTES));
    if (bytes.length === 0) throw new Error("file became shorter during transfer");
    offset += bytes.length;
    yield bytes;
  }
}
