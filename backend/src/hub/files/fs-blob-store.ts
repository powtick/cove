// A spool for temporary file-panel downloads. It lives outside the attachment tree and never goes into backups.
import { createReadStream } from "node:fs";
import { open, rm } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";

import { ensureSecureDir, SECURE_FILE_MODE } from "../../shared/json-file.js";

export const FS_DOWNLOAD_ID = /^[A-Za-z0-9_-]{1,128}$/;

interface BlobWriteResult {
  readonly written: number;
  readonly over: boolean;
  readonly broken: boolean;
}

export interface FsBlobStore {
  write(id: string, body: AsyncIterable<Uint8Array>, maxBytes: number, afterChunk: (chunk: Uint8Array) => Promise<void>): Promise<BlobWriteResult>;
  read(id: string, slice?: { readonly start: number; readonly end: number }): ReadableStream<Uint8Array>;
  discard(id: string): Promise<void>;
}

export class LocalFsBlobStore implements FsBlobStore {
  readonly #dir: string;

  constructor(hubDir: string) {
    this.#dir = join(hubDir, ".downloads");
  }

  /** No slots survive a hub restart; neither should any of their files. Called by the process owning the hub directory. */
  async recover(): Promise<void> {
    await rm(this.#dir, { recursive: true, force: true });
  }

  #pathOf(id: string): string {
    if (!FS_DOWNLOAD_ID.test(id)) throw new Error("invalid download id");
    return join(this.#dir, id);
  }

  async write(id: string, body: AsyncIterable<Uint8Array>, maxBytes: number, afterChunk: (chunk: Uint8Array) => Promise<void>): Promise<BlobWriteResult> {
    await ensureSecureDir(this.#dir);
    const handle = await open(this.#pathOf(id), "wx", SECURE_FILE_MODE);
    let written = 0;
    const iter = body[Symbol.asyncIterator]();
    try {
      for (;;) {
        const next = await iter.next().catch(() => undefined);
        if (next === undefined) return { written, broken: true, over: false };
        if (next.done) return { written, broken: false, over: false };
        const chunk = next.value;
        if (chunk.length === 0) continue;
        if (written + chunk.length > maxBytes) return { written, broken: false, over: true };
        await handle.writeFile(chunk);
        written += chunk.length;
        await afterChunk(chunk);
      }
    } finally {
      try {
        await iter.return?.();
      } finally {
        await handle.close();
      }
    }
  }

  read(id: string, slice?: { readonly start: number; readonly end: number }): ReadableStream<Uint8Array> {
    return Readable.toWeb(createReadStream(this.#pathOf(id), slice));
  }

  async discard(id: string): Promise<void> {
    await rm(this.#pathOf(id), { force: true });
  }
}
