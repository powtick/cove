// Attachment upload (POST/PATCH/HEAD /files/uploads) and download (GET /files/{ref}) in the main
// process over pinned TLS sockets (docs/architecture/api.md §5.2). Credentials never leave main.

import { createWriteStream } from "node:fs";
import { link, mkdtemp, rename, rm, stat } from "node:fs/promises";
import type { IncomingHttpHeaders } from "node:http";
import { dirname, join } from "node:path";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { CLIENT_ROUTES, UploadDoneSchema } from "@cove/backend/ops";
import { type DownloadedFile, MEMORY_DOWNLOAD_BYTES, type UploadedFile } from "../shared/bridge";
import { errorOf, expectJson, HubHttpError, HubResponseError, type HubTarget, hubRequest } from "./http";

/** Default chunk size for resumable PATCH uploads (1 MiB). */
export const DEFAULT_UPLOAD_CHUNK_BYTES = 1024 * 1024;
/** Maximum offset-recovery retries via HEAD /files/uploads/{upload}. */
const MAX_RESUME_RETRIES = 3;

function parseOffsetHeader(value: string | string[] | undefined): number {
  const text = Array.isArray(value) ? value[0] : value;
  const parsed = text === undefined ? Number.NaN : Number.parseInt(text, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 0) throw new HubResponseError("invalid upload-offset header");
  return parsed;
}

/** Queries the authoritative upload offset from `HEAD /files/uploads/{upload}`. */
export async function headUpload(target: HubTarget, credential: string, uploadId: string): Promise<number> {
  const res = await hubRequest(target, { method: "HEAD", path: `/files/uploads/${encodeURIComponent(uploadId)}`, credential });
  if (res.status < 200 || res.status > 299) throw errorOf(res.status, res.body);
  return parseOffsetHeader(res.headers["upload-offset"]);
}

export interface UploadInput {
  readonly progress?: ((offset: number) => void) | undefined;
  readonly name: string;
  readonly mime: string;
  readonly bytes: Uint8Array;
}

/**
 * Uploads an attachment via `POST /files/uploads` followed by chunked `PATCH /files/uploads/{upload}`
 * requests with `Upload-Offset`, recovering from `offset_mismatch` via `HEAD`.
 */
export async function uploadFile(target: HubTarget, credential: string, input: UploadInput, options: { chunkSize?: number } = {}): Promise<UploadedFile> {
  const startRoute = CLIENT_ROUTES["POST /files/uploads"];
  const initBody = startRoute.request.parse({ name: input.name, mime: input.mime, size: input.bytes.byteLength });
  const initRes = await hubRequest(target, { method: startRoute.method, path: startRoute.path, json: initBody, credential });
  const created = expectJson(initRes, startRoute.response);

  const uploadPath = `/files/uploads/${encodeURIComponent(created.upload)}`;
  const chunkSize = Math.max(1, options.chunkSize ?? DEFAULT_UPLOAD_CHUNK_BYTES);
  let offset: number = created.offset;
  let retries = 0;

  while (true) {
    const end = Math.min(input.bytes.byteLength, offset + chunkSize);
    const slice = input.bytes.subarray(offset, end);
    const res = await hubRequest(target, {
      method: "PATCH",
      path: uploadPath,
      body: slice,
      headers: { "upload-offset": String(offset) },
      credential,
    });
    if (res.status === 200) {
      const done = expectJson(res, UploadDoneSchema);
      return { ...done, kind: done.kind === "image" ? "image" : "file" };
    }
    if (res.status === 204) {
      offset = parseOffsetHeader(res.headers["upload-offset"]);
      input.progress?.(offset);
      continue;
    }
    const err = errorOf(res.status, res.body);
    if (err.error === "offset_mismatch" && retries < MAX_RESUME_RETRIES) {
      retries += 1;
      offset = await headUpload(target, credential, created.upload);
      continue;
    }
    throw err;
  }
}

export interface SaveTarget {
  path: string;
  /** The size the copy must have; 0: not known (an attachment whose size its message didn't say). */
  size: number;
  /** How many bytes have arrived so far. */
  progress?: ((received: number) => void) | undefined;
  /** Stops the download; the destination is left as it was. */
  signal?: AbortSignal | undefined;
  /** A file already at `path` is never replaced: the save fails instead (an opened copy in Downloads). */
  keep?: boolean | undefined;
}

/** Never truncate the selected destination on a partial response. The temporary
 * file stays on the same volume so replacing the destination is atomic. */
export async function saveDownload(source: Readable & { headers?: IncomingHttpHeaders }, target: SaveTarget, inspect?: (bytes: Uint8Array) => void) {
  const expected = expectedSize(source.headers?.["content-length"], target.size);
  const dir = await mkdtemp(join(dirname(target.path), ".cove-"));
  try {
    const path = join(dir, "download");
    await pipeline(
      source,
      async function* (chunks) {
        for await (const bytes of chunks) {
          if (!(bytes instanceof Uint8Array)) throw new HubResponseError("expected file bytes");
          inspect?.(bytes);
          yield bytes;
        }
      },
      createWriteStream(path, { flags: "wx", mode: 0o600 }),
    );
    if (expected !== undefined && (await stat(path)).size !== expected) throw new HubResponseError("unexpected download size");
    // A hard link fails when the name is taken, so a kept file is never replaced; the temporary name goes with the folder.
    if (target.keep) await link(path, target.path);
    else await rename(path, target.path);
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
}

/**
 * The size a download must arrive at: the answer's Content-Length, which must agree with the size asked for when both
 * are known; the size asked for without one; none when neither is known (then only a stream that ended cleanly counts).
 */
export function expectedSize(header: string | undefined, claimed: number): number | undefined {
  const length = header !== undefined && /^\d+$/.test(header) ? Number(header) : undefined;
  if (claimed > 0 && length !== undefined && length !== claimed) throw new HubResponseError("unexpected download size");
  return length ?? (claimed > 0 ? claimed : undefined);
}

/** Adds up the chunks for `progress`. */
function counter(progress: ((received: number) => void) | undefined) {
  if (!progress) return undefined;
  let received = 0;
  return (bytes: Uint8Array) => {
    received += bytes.byteLength;
    progress(received);
  };
}

/** Downloads an attachment or a prepared session file over a pinned TLS connection. */
export async function downloadFile(target: HubTarget, credential: string, ref: string, source?: "workspace", save?: SaveTarget): Promise<DownloadedFile> {
  const res = await hubRequest(save?.signal ? { ...target, signal: save.signal } : target, {
    method: "GET",
    path: `${source === "workspace" ? "/fs/downloads" : "/files"}/${encodeURIComponent(ref)}`,
    headers: { accept: "*/*" },
    credential,
    ...(save ? { receive: (body) => saveDownload(body, save, counter(save.progress)) } : { maxResponseBytes: MEMORY_DOWNLOAD_BYTES }),
  });
  if (res.status < 200 || res.status > 299) {
    if (res.body.byteLength > 0) throw errorOf(res.status, res.body);
    throw new HubHttpError(res.status, undefined);
  }
  if (save && res.status !== 200) throw new HubResponseError("expected a complete file");
  const rawType = res.headers["content-type"];
  const mime = (Array.isArray(rawType) ? rawType[0] : rawType)?.split(";")[0]?.trim() || "application/octet-stream";
  return { bytes: new Uint8Array(res.body), mime };
}
