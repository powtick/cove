// Where attachment bytes live (docs/architecture/storage.md “File directory”): by content under `files/<ref[0:2]>/<ref>`,
// written once and never changed; an upload in progress is a partial file under `files/.uploads/`. Both directions
// stream to and from disk, never holding a whole file in memory. An interface, so object storage can come later.
//
// Finishing an upload and cleaning up content nobody uses never lose a file to each other: the upload's `files` row is
// written before its content is placed, and cleanup deletes the row before it moves the content aside, then checks the
// row again and puts the content back if an upload wrote it meanwhile.
import { createHash } from "node:crypto";
import { constants, createReadStream } from "node:fs";
import { link, mkdir, open, readdir, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";

import { SNIFF_BYTES } from "./sniff.js";

/** An upload's content: its ref, size and first bytes, to tell what it is. */
export interface Digest {
  readonly ref: string;
  readonly size: number;
  readonly head: Uint8Array;
}

/** How far one `append` got. */
export interface Appended {
  readonly offset: number;
  /** The body had more than `limit` allowed: what came after the limit was not written. */
  readonly over: boolean;
  /** The body broke off; what came before is written and counts. */
  readonly broken: boolean;
}

export interface AttachmentStore {
  /**
   * Writes `body` into an upload's partial file from `offset`, dropping anything after it first (a write that broke
   * may have left more than the hub counted). Stops at `limit` total bytes.
   */
  append(upload: string, offset: number, body: AsyncIterable<Uint8Array>, limit: number): Promise<Appended>;
  /** Hashes an upload's partial file. */
  digest(upload: string): Promise<Digest>;
  /** Moves the partial file to its content place, or drops it when that content is already there. */
  place(upload: string, ref: string): Promise<void>;
  /** Drops an upload's partial file. */
  discard(upload: string): Promise<void>;
  /** Uploads with a partial file, to sort out after a restart. */
  partials(): Promise<string[]>;
  /** Removes content whose row is gone, unless `wanted` (asked after it is moved aside) says an upload wrote it again. */
  retire(ref: string, wanted: () => Promise<boolean>): Promise<void>;
  /** The local path of stored content, for the HTTP layer to stream (with a range). */
  pathOf(ref: string): string;
}

const ID = /^[A-Za-z0-9-]{1,64}$/;
const REF = /^[0-9a-f]{64}$/;
const PARTIALS = ".uploads";
const RETIRING = ".retiring";

export class LocalAttachmentStore implements AttachmentStore {
  readonly #root: string;

  /** `root` is the data directory's `files/`. */
  constructor(root: string) {
    this.#root = root;
  }

  partialPath(upload: string): string {
    if (!ID.test(upload)) throw new Error("not an upload id");
    return join(this.#root, PARTIALS, upload);
  }

  pathOf(ref: string): string {
    if (!REF.test(ref)) throw new Error("not a ref");
    return join(this.#root, ref.slice(0, 2), ref);
  }

  async append(upload: string, offset: number, body: AsyncIterable<Uint8Array>, limit: number): Promise<Appended> {
    const path = this.partialPath(upload);
    await mkdir(join(this.#root, PARTIALS), { recursive: true, mode: 0o700 });
    // Read-write, made if missing, not truncated on open: the offset decides what stays.
    const file = await open(path, constants.O_RDWR | constants.O_CREAT, 0o600);
    let at = offset;
    let over = false;
    let broken = false;
    try {
      await file.truncate(offset);
      const chunks = body[Symbol.asyncIterator]();
      for (;;) {
        const next = await chunks.next().then(
          (r) => r,
          () => undefined,
        );
        if (next === undefined) {
          broken = true;
          break;
        }
        if (next.done === true) break;
        const bytes = next.value;
        const take = bytes.subarray(0, Math.max(0, limit - at));
        if (take.length > 0) {
          await file.write(take, 0, take.length, at);
          at += take.length;
        }
        if (take.length < bytes.length) {
          over = true;
          await chunks.return?.();
          break;
        }
      }
      await file.sync();
    } finally {
      await file.close();
    }
    return { offset: at, over, broken };
  }

  async digest(upload: string): Promise<Digest> {
    const hash = createHash("sha256");
    let head = new Uint8Array(0);
    let size = 0;
    for await (const piece of createReadStream(this.partialPath(upload))) {
      if (!(piece instanceof Uint8Array)) throw new Error("expected bytes");
      if (head.length < SNIFF_BYTES) head = new Uint8Array([...head, ...piece.subarray(0, SNIFF_BYTES - head.length)]);
      hash.update(piece);
      size += piece.length;
    }
    return { ref: hash.digest("hex"), size, head };
  }

  async place(upload: string, ref: string): Promise<void> {
    const path = this.partialPath(upload);
    const target = this.pathOf(ref);
    await mkdir(join(this.#root, ref.slice(0, 2)), { recursive: true, mode: 0o700 });
    // A link, never a rename over: content already in place stays as it is.
    if (!(await exists(target))) await link(path, target).catch(ignoreCode("EEXIST"));
    await rm(path, { force: true });
  }

  async discard(upload: string): Promise<void> {
    await rm(this.partialPath(upload), { force: true });
  }

  async partials(): Promise<string[]> {
    const names = await readdir(join(this.#root, PARTIALS)).catch((error: unknown) => {
      if (codeOf(error) === "ENOENT") return [];
      throw error;
    });
    return names.filter((n) => ID.test(n)).sort();
  }

  async retire(ref: string, wanted: () => Promise<boolean>): Promise<void> {
    const target = this.pathOf(ref);
    const aside = join(this.#root, RETIRING, ref);
    await mkdir(join(this.#root, RETIRING), { recursive: true, mode: 0o700 });
    const moved = await rename(target, aside).then(
      () => true,
      (error: unknown) => {
        if (codeOf(error) === "ENOENT") return false;
        throw error;
      },
    );
    if (!moved) return;
    if (await wanted()) await link(aside, target).catch(ignoreCode("EEXIST"));
    await rm(aside, { force: true });
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

function codeOf(error: unknown): unknown {
  return typeof error === "object" && error !== null ? Reflect.get(error, "code") : undefined;
}

function ignoreCode(code: string): (error: unknown) => void {
  return (error) => {
    if (codeOf(error) !== code) throw error;
  };
}
