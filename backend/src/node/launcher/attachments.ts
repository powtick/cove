// Stages uploaded attachments from the hub (`GET /node/files/{ref}`) into `~/.cove/node/staged/<session>/`
// before the adapter types their paths into the agent, and removes staged directories once done.
import { chmod, readdir, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import type { Attachments } from "@agent-bridge/bridge";
import type { InputPart } from "@agent-bridge/protocol";
import { HttpErrorBodySchema, UploadDoneSchema } from "../../ops/http.js";
import type { NodeHttpClient } from "../../platform/http.js";
import { blobChunks } from "../../platform/safe-fs.js";
import { ensureSecureDir, SECURE_FILE_MODE } from "../../shared/json-file.js";
import { errorCodeForLog, type Logger, noopLogger } from "../../shared/log.js";
import type { NodeError } from "../../shared/schemas/node.js";
import type { PathPolicy } from "../fs/policy.js";
import { assertSafeSegment, type NodePaths } from "../storage/paths.js";

export interface AttachmentSource {
  readonly baseAddr: string;
  readonly bearerToken: string;
  readonly fingerprint?: string;
}

export interface AttachmentStagerOptions {
  readonly paths: NodePaths;
  readonly http: NodeHttpClient;
  readonly getSource: () => AttachmentSource | undefined;
  readonly log?: Logger;
}

function buildHttpUrl(baseAddr: string, pathname: string): string {
  const withScheme = baseAddr.includes("://") ? baseAddr : `https://${baseAddr}`;
  const url = new URL(withScheme);
  if (url.protocol === "wss:") url.protocol = "https:";
  else if (url.protocol === "ws:") url.protocol = "http:";
  url.pathname = pathname;
  url.search = "";
  url.hash = "";
  return url.toString();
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
  readonly #http: NodeHttpClient;
  readonly #getSource: () => AttachmentSource | undefined;
  readonly #log: Logger;

  constructor(options: AttachmentStagerOptions) {
    this.#paths = options.paths;
    this.#http = options.http;
    this.#getSource = options.getSource;
    this.#log = options.log ?? noopLogger;
  }

  async upload(policy: PathPolicy, path: string): Promise<{ ok: true; part: InputPart } | { ok: false; error: NodeError }> {
    const source = this.#getSource();
    if (!source || !this.#http.upload) return { ok: false, error: { name: "host_unreachable", retryable: true } };
    const file = await policy.openVerifiedFile(path);
    if (!file.ok) return { ok: false, error: { name: file.error, message: file.message } };
    const body = blobChunks(file.handle, file.stat.size);
    try {
      const url = new URL(buildHttpUrl(source.baseAddr, "/node/files/uploads"));
      url.searchParams.set("name", basename(path));
      const response = await this.#http.upload({
        url: url.toString(),
        size: file.stat.size,
        body,
        bearerToken: source.bearerToken,
        ...(source.fingerprint && { fingerprint: source.fingerprint }),
        readReceipt: true,
      });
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

    const source = this.#getSource();
    if (!source) {
      this.#log.warn("attachment_hub_unavailable", { session, ref: safeRef });
      return undefined;
    }

    const url = buildHttpUrl(source.baseAddr, `/node/files/${encodeURIComponent(safeRef)}`);
    try {
      const response = await this.#http.download({
        url,
        bearerToken: source.bearerToken,
        ...(source.fingerprint === undefined ? {} : { fingerprint: source.fingerprint }),
      });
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
