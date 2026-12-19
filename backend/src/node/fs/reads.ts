import type { BigIntStats } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import type { OpParams } from "../../ops/index.js";
import { hashFileHandle, readSliceFromHandle } from "../../platform/safe-fs.js";
import { FS_BINARY_SNIFF_BYTES, FS_EDIT_MAX_BYTES, FS_VERSION_CACHE_ENTRIES } from "../../shared/constants.js";
import type { OpCallOutcome } from "../hub-link/control.js";
import { isBinaryContent } from "./git-diff-parse.js";

const DEFAULT_READ_CHUNK_BYTES = 256 * 1024;

function identity({ dev, ino, size, mtimeNs, ctimeNs }: BigIntStats) {
  return [dev, ino, size, mtimeNs, ctimeNs].join("/");
}

/** Reuse only the digest across pages. Every read still opens and verifies its own descriptor.
 * Writes compare a freshly streamed digest, independent of this cache. */
export class FileReads {
  readonly #versions = new Map<string, string>();

  constructor(private readonly hash = hashFileHandle) {}

  clear() {
    this.#versions.clear();
  }

  async read(handle: FileHandle, writable: boolean, { offset = 0, length = DEFAULT_READ_CHUNK_BYTES }: Pick<OpParams<"fs/read">, "offset" | "length">): Promise<OpCallOutcome> {
    const before = await handle.stat({ bigint: true });
    const key = identity(before);
    const size = Number(before.size);
    const binary = isBinaryContent(await readSliceFromHandle(handle, 0, Math.min(size, FS_BINARY_SNIFF_BYTES)));
    const version = this.#versions.get(key) ?? (await this.hash(handle));
    const count = Math.min(Math.max(0, size - offset), length, FS_EDIT_MAX_BYTES);
    const chunk = binary ? Buffer.alloc(0) : await readSliceFromHandle(handle, offset, count);
    // An in-place change during the hash or slice must not label new bytes with an old version.
    if (identity(await handle.stat({ bigint: true })) !== key) {
      return { ok: false, error: { name: "conflict", retryable: false, message: "file changed during read" } };
    }
    this.#versions.delete(key);
    this.#versions.set(key, version);
    if (this.#versions.size > FS_VERSION_CACHE_ENTRIES) {
      const oldest = this.#versions.keys().next().value;
      if (oldest !== undefined) this.#versions.delete(oldest);
    }
    return {
      ok: true,
      result: {
        content_base64: Buffer.from(chunk).toString("base64"),
        total_bytes: size,
        version,
        binary,
        editable: !binary && size <= FS_EDIT_MAX_BYTES && writable,
        fs_edit_max_bytes: FS_EDIT_MAX_BYTES,
        eof: binary || offset + chunk.byteLength >= size,
      },
    };
  }
}
