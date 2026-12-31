// Stages uploaded attachments from the hub (`GET /node/files/{ref}`) into `~/.cove/node/staged/<session>/`
// before the adapter types their paths into the agent, and removes staged directories once done.
import { chmod, readdir, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import type { Attachments } from "@agent-bridge/bridge";
import type { InputPart } from "@agent-bridge/protocol";
import { HttpErrorBodySchema, UploadDoneSchema } from "../../ops/http.js";
import { blobChunks } from "../../platform/safe-fs.js";
import { ensureSecureDir, SECURE_FILE_MODE } from "../../shared/json-file.js";
import { errorCodeForLog, type Logger, noopLogger } from "../../shared/log.js";
import type { NodeError } from "../../shared/schemas/node.js";
import type { PathPolicy } from "../fs/policy.js";
import type { HubClient } from "../hub-link/hub-client.js";
import { assertSafeSegment, type NodePaths } from "../storage/paths.js";

export interface AttachmentStagerOptions {
  readonly paths: NodePaths;
  readonly hub: Pick<HubClient, "addr" | "download" | "upload">;
  readonly log?: Logger;
}

/** Terminal agents recognize a pasted image path by its suffix, even when the hub sends no filename. */
const IMAGE_SUFFIXES = new Map([
  ["image/jpeg", ".jpg"],
  ["image/png", ".png"],
  ["image/webp", ".webp"],
  ["image/heic", ".heic"],
  ["image/heif", ".heif"],
  ["image/gif", ".gif"],
]);

function safeFileNameFromDisposition(disposition: string | undefined, fallbackRef: string): string {
  if (disposition !== undefined) {
    const match = /filename\*?=(?:UTF-8'')?"?([^";\r\n"]+)"?/i.exec(disposition);
    const candidate = match?.[1]?.trim();
    if (candidate) {
      const cleaned = candidate.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^\.+/, "");
      if (cleaned.length > 0 && cleaned !== "." && cleaned !== "..") {
        return cleaned;
      }
    }
  }
  return fallbackRef;
}

export class AttachmentStager implements Attachments {
  readonly #paths: NodePaths;
  readonly #hub: AttachmentStagerOptions["hub"];
  readonly #log: Logger;

  constructor(options: AttachmentStagerOptions) {
    this.#paths = options.paths;
    this.#hub = options.hub;
    this.#log = options.log ?? noopLogger;
  }

  async upload(policy: PathPolicy, path: string, transfer?: string): Promise<{ ok: true; part: InputPart } | { ok: false; error: NodeError }> {
    if (this.#hub.addr === undefined) return { ok: false, error: { name: "host_unreachable", retryable: true } };
    const file = await policy.openVerifiedFile(path);
    if (!file.ok) return { ok: false, error: { name: file.error, message: file.message } };
    const body = blobChunks(file.handle, file.stat.size);
    try {
      const original = basename(path);
      const query = new URLSearchParams(transfer ? { name: original.replace(/[\p{Cc}\p{Bidi_Control}\\/]/gu, "_"), transfer } : { name: original });
      const response = await this.#hub.upload(`/node/files/uploads?${query}`, { size: file.stat.size, body, readReceipt: true });
      const receipt: unknown = response.body && JSON.parse(response.body);
      if (!response.ok) {
        const error = HttpErrorBodySchema.safeParse(receipt);
        return { ok: false, error: error.success ? error.data.error : { name: "attachment_unavailable" } };
      }
      const done = UploadDoneSchema.safeParse(receipt);
      if (!done.success) return { ok: false, error: { name: "internal", message: "invalid attachment receipt" } };
      const { kind, ref, mime, name } = done.data;
      return { ok: true, part: { type: kind === "image" ? "image" : "attachment", ref, mime, name } };
    } catch {
      return { ok: false, error: { name: "attachment_unavailable", message: "attachment upload failed" } };
    } finally {
      await body.return();
      await file.handle.close();
    }
  }

  async cancelTransfer(transfer: string) {
    const body = {
      async *[Symbol.asyncIterator]() {
        yield new Uint8Array(0);
      },
    };
    await this.#hub.upload("/node/files/uploads?discard=" + encodeURIComponent(transfer), { body, size: 0 });
  }

  /** Downloads `ref` from hub into `~/.cove/node/staged/<session>/` and returns the local path, or `undefined` on error. */
  async stage(session: string, ref: string): Promise<string | undefined> {
    let safeRef: string;
    let sessionDir: string;
    try {
      safeRef = assertSafeSegment(ref, "attachment ref");
      sessionDir = this.#paths.stagedSessionDir(session);
    } catch {
      this.#log.warn("attachment_unsafe_id", { session, code: "unsafe_ref" });
      return undefined;
    }

    if (this.#hub.addr === undefined) {
      this.#log.warn("attachment_hub_unavailable", { session, ref: safeRef });
      return undefined;
    }

    try {
      const response = await this.#hub.download(`/node/files/${encodeURIComponent(safeRef)}`);
      if (!response.ok || !response.bytes) {
        this.#log.warn("attachment_download_failed", { session, ref: safeRef, status: response.status });
        return undefined;
      }
      await ensureSecureDir(sessionDir);
      const mime = response.contentType?.split(";", 1)[0]?.trim().toLowerCase();
      const suffix = mime === undefined ? "" : (IMAGE_SUFFIXES.get(mime) ?? "");
      const fileName = safeFileNameFromDisposition(response.contentDisposition, safeRef + suffix);
      const targetPath = join(sessionDir, fileName);
      await writeFile(targetPath, response.bytes, { mode: SECURE_FILE_MODE });
      await chmod(targetPath, SECURE_FILE_MODE);
      return targetPath;
    } catch (error) {
      this.#log.warn("attachment_stage_error", { session, ref: safeRef, code: errorCodeForLog(error, "attachment_failed") });
      return undefined;
    }
  }

  /** Deletes all staged attachments for `session`. */
  async cleanupSession(session: string): Promise<void> {
    try {
      const dir = this.#paths.stagedSessionDir(session);
      await rm(dir, { recursive: true, force: true });
    } catch {
      // Safe best-effort cleanup when directory does not exist.
    }
  }

  /** Removes orphaned staged session directories on startup for sessions no longer alive. */
  async cleanupStale(activeSessions: ReadonlySet<string>): Promise<void> {
    const entries: string[] = await readdir(this.#paths.stagedDir).catch((): string[] => []);
    for (const entry of entries) {
      if (activeSessions.has(entry)) continue;
      await rm(join(this.#paths.stagedDir, entry), { recursive: true, force: true }).catch(() => undefined);
    }
  }
}
