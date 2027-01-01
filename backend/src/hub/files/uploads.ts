// Attachment uploads (docs/architecture/api.md §5.1): `POST /files/uploads` opens one, `PATCH` appends at
// `Upload-Offset`, `HEAD` tells how much arrived so a broken upload resumes there. The last byte in, the hub hashes the
// bytes, checks what they are by their first bytes, stores them once per content (tables.md `files`, `uploads`) and
// answers `{ ref, kind, mime, size, name }`. Unsent uploads go after `UNSENT_UPLOAD_TTL_MS` (`cleanup_uploads`).
// The HTTP layer has authenticated the client and passes the body as a stream; it turns the outcomes into statuses.
import type * as z from "zod";

import type { UploadDoneSchema } from "../../ops/index.js";
import type { SqlDatabase } from "../../platform/db.js";
import type { Clock } from "../../shared/clock.js";
import { ATTACHMENT_NAME_MAX_CHARS, CLEANUP_BATCH, DEFAULT_ATTACHMENT_MAX_BYTES, UNSENT_UPLOAD_TTL_MS } from "../../shared/constants.js";
import { completeUpload, deleteExpiredUploads, deleteUnusedFiles, getFile, getUpload, insertUpload, setReceived, type UploadRow } from "../db/repos/files.js";
import { readSettings } from "../db/repos/settings.js";
import { type Outcome, ok, refuse } from "../outcome.js";
import { sniff } from "./sniff.js";
import type { AttachmentStore } from "./store.js";

/** The last `PATCH`'s answer. */
export type UploadDone = z.infer<typeof UploadDoneSchema>;

export interface UploadDeps {
  readonly db: SqlDatabase;
  readonly clock: Clock;
  readonly newId: () => string;
  readonly store: AttachmentStore;
}

export interface UploadOpened {
  readonly upload: string;
  readonly offset: 0;
  readonly max_bytes: number;
}

/** A `PATCH` that is not the last: `204` with `Upload-Offset`; the last: `200` with the file. */
export type UploadStep = { readonly done: false; readonly offset: number } | { readonly done: true; readonly file: UploadDone };

/** What one cleanup run removed. */
export interface Cleaned {
  readonly uploads: number;
  readonly files: number;
}

// Control characters (C0, DEL, C1) never belong in a file name a header and an agent will carry.
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

export function validUploadName(name: string) {
  return name !== "" && [...name].length <= ATTACHMENT_NAME_MAX_CHARS && !CONTROL.test(name);
}

export class Uploads {
  readonly #deps: UploadDeps;
  /** Uploads a `PATCH` is writing now: a second one at the same time is told the offset to come back with. */
  readonly #busy = new Set<string>();

  constructor(deps: UploadDeps) {
    this.#deps = deps;
  }

  /** The domain's plain-file size limit. */
  async maxBytes(): Promise<number> {
    const settings = await readSettings(this.#deps.db);
    return settings?.connection.value.attachment_max_bytes ?? DEFAULT_ATTACHMENT_MAX_BYTES;
  }

  async create(req: { readonly name: string; readonly mime: string; readonly size: number }): Promise<Outcome<UploadOpened>> {
    const name = req.name.trim();
    if (!validUploadName(name)) return refuse("invalid_params");
    const maxBytes = await this.maxBytes();
    if (req.size > maxBytes) return refuse("attachment_too_large", { max_bytes: maxBytes });
    const now = this.#deps.clock.now();
    const id = this.#deps.newId();
    await insertUpload(this.#deps.db, { id, name, mime: req.mime.trim(), size: req.size, expires_at: new Date(now.getTime() + UNSENT_UPLOAD_TTL_MS) }, now);
    return ok({ upload: id, offset: 0, max_bytes: maxBytes });
  }

  /** `HEAD`: how much of the upload the hub has. One already cleaned up is `not_found`. */
  async offset(upload: string): Promise<Outcome<number>> {
    const row = await this.#open(upload);
    if (row === undefined) return refuse("not_found");
    return ok(row.ref === null ? row.received : row.size);
  }

  /**
   * `PATCH` at `offset` with `body`. A body that breaks off keeps what arrived (the next `HEAD` says how much); the
   * last chunk answers the file, and asking again with the full offset answers it again.
   */
  async append(upload: string, offset: number, body: AsyncIterable<Uint8Array>): Promise<Outcome<UploadStep>> {
    const row = await this.#open(upload);
    if (row === undefined) return refuse("not_found");
    if (row.ref !== null) return offset === row.size ? this.#done(row, row.ref) : refuse("offset_mismatch", { offset: row.size });
    if (offset !== row.received || this.#busy.has(upload)) return refuse("offset_mismatch", { offset: row.received });
    this.#busy.add(upload);
    try {
      // The limit may have gone down since the upload was opened.
      const maxBytes = await this.maxBytes();
      if (row.size > maxBytes) return refuse("attachment_too_large", { max_bytes: maxBytes });
      const wrote = await this.#deps.store.append(upload, offset, body, row.size);
      // More than the size it was opened with: nothing of this chunk counts.
      if (wrote.over) return refuse("attachment_too_large", { max_bytes: row.size });
      await setReceived(this.#deps.db, upload, wrote.offset, this.#deps.clock.now());
      if (wrote.offset < row.size) return ok({ done: false, offset: wrote.offset });
      return ok({ done: true, file: await this.#finish(row) });
    } finally {
      this.#busy.delete(upload);
    }
  }

  /** At start: an upload whose row is complete but whose content was not placed yet is placed; orphans are dropped. */
  async recover(): Promise<void> {
    for (const id of await this.#deps.store.partials()) {
      const row = await getUpload(this.#deps.db, id);
      if (row === undefined) await this.#deps.store.discard(id);
      else if (row.ref !== null) await this.#deps.store.place(id, row.ref);
    }
  }

  /** `cleanup_uploads`: expired uploads, then content nobody uses any more. Batched; the job runs it until it removes nothing. */
  async cleanup(): Promise<Cleaned> {
    const now = this.#deps.clock.now();
    const expired = await deleteExpiredUploads(this.#deps.db, now, CLEANUP_BATCH);
    for (const u of expired) if (u.ref === null) await this.#deps.store.discard(u.id);
    const unused = await deleteUnusedFiles(this.#deps.db, new Date(now.getTime() - UNSENT_UPLOAD_TTL_MS), CLEANUP_BATCH);
    for (const ref of unused) await this.#deps.store.retire(ref, async () => (await getFile(this.#deps.db, ref)) !== undefined);
    return { uploads: expired.length, files: unused.length };
  }

  async #open(upload: string): Promise<UploadRow | undefined> {
    const row = await getUpload(this.#deps.db, upload);
    if (row === undefined) return undefined;
    if (row.expires_at !== null && Date.parse(row.expires_at) <= this.#deps.clock.now().getTime()) return undefined;
    return row;
  }

  /** Row first, then the content: cleanup never removes content an upload has just written a row for. */
  async #finish(row: UploadRow): Promise<UploadDone> {
    const digest = await this.#deps.store.digest(row.id);
    const sniffed = sniff(digest.head, row.mime);
    const now = this.#deps.clock.now();
    const file = await this.#deps.db.transaction((tx) => completeUpload(tx, row.id, { ref: digest.ref, size: digest.size, mime: sniffed.mime, kind: sniffed.kind }, now));
    await this.#deps.store.place(row.id, file.ref);
    return { ref: file.ref, kind: file.kind, mime: file.mime, size: file.size, name: row.name };
  }

  async #done(row: UploadRow, ref: string): Promise<Outcome<UploadStep>> {
    const file = await getFile(this.#deps.db, ref);
    if (file === undefined) return refuse("not_found");
    return ok({ done: true, file: { ref, kind: file.kind, mime: file.mime, size: file.size, name: row.name } });
  }
}
