// Attachment HTTP carries bytes without collecting an upload or a download in memory.
import { open } from "node:fs/promises";
import { Readable } from "node:stream";

import { runDetached } from "../../shared/detached.js";
import type { Download } from "../files/access.js";

export async function* bodyChunks(body: Request["body"], signal?: AbortSignal): AsyncIterable<Uint8Array> {
  if (body === null) return;
  const reader = body.getReader();
  let all = false;
  const cancel = () =>
    runDetached(
      "cancel_blob_body",
      reader.cancel().catch(() => undefined),
    );
  signal?.addEventListener("abort", cancel, { once: true });
  if (signal?.aborted === true) cancel();
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) {
        all = true;
        return;
      }
      yield next.value;
    }
  } finally {
    signal?.removeEventListener("abort", cancel);
    // An oversized upload may stop consuming before the request ends; a dropped peer may have already errored.
    if (!all) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export function downloadDisposition(filename?: string): string {
  const name = filename === undefined ? undefined : encodeURIComponent(new TextDecoder().decode(new TextEncoder().encode(filename))).replaceAll("'", "%27");
  return name === undefined ? "attachment" : "attachment; filename*=UTF-8''" + name;
}

/** Streams an authorized download, or reports that its stored bytes are missing. */
export async function fileResponse(file: Download): Promise<Response | undefined> {
  const { range, size } = file;
  const headers = new Headers({ "accept-ranges": "bytes", "x-content-type-options": "nosniff", "cache-control": "private, no-store" });
  if (range.kind === "unsatisfiable") {
    headers.set("content-range", `bytes */${size}`);
    return new Response(null, { status: 416, headers });
  }
  headers.set("content-type", file.mime);
  headers.set("content-disposition", downloadDisposition(file.name));
  const length = range.kind === "part" ? range.end - range.start + 1 : size;
  headers.set("content-length", String(length));
  if (range.kind === "part") headers.set("content-range", `bytes ${range.start}-${range.end}/${size}`);
  const status = range.kind === "part" ? 206 : 200;
  const handle = await open(file.path, "r").catch((error: unknown) => {
    if (typeof error === "object" && error !== null && Reflect.get(error, "code") === "ENOENT") return undefined;
    throw error;
  });
  if (handle === undefined) return undefined;
  if (length === 0) {
    await handle.close();
    return new Response(null, { status, headers });
  }
  const stream = Readable.toWeb(handle.createReadStream(range.kind === "part" ? { start: range.start, end: range.end } : {}));
  return new Response(stream, { status, headers });
}
