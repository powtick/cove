// The HTTP side of the file-panel relay. The router has authenticated the bearer; the registry checks the client of the slot.
import { ERRORS, httpStatusOf } from "../../ops/index.js";
import type { FsDownloadRegistry } from "../handlers/fs-downloads.js";
import type { Outcome } from "../outcome.js";
import { bodyChunks, downloadDisposition } from "./file-response.js";

function failure(outcome: Extract<Outcome<unknown>, { ok: false }>): Response {
  const { error: name, data } = outcome;
  return Response.json({ error: { ...data, name, retryable: ERRORS[name].retryable } }, { status: httpStatusOf(name) });
}

export async function handleNodeBlobPut(registry: FsDownloadRegistry, node: { readonly device: string }, id: string, request: Request): Promise<Response> {
  const out = await registry.receiveNodeBlob(node.device, id, (signal) => bodyChunks(request.body, signal), request.headers.get("content-type"));
  return out.ok ? new Response(null, { status: 204 }) : failure(out);
}

export async function handleClientFsDownloadGet(registry: FsDownloadRegistry, client: { readonly client: string }, id: string, request: Request): Promise<Response> {
  const out = await registry.openClientDownload(client.client, id, request.headers.get("range"), request.signal);
  if (!out.ok) return failure(out);
  const res = out.value;
  const headers = new Headers({ "accept-ranges": "bytes", "x-content-type-options": "nosniff", "cache-control": "private, no-store" });
  if (res.kind === "unsatisfiable") {
    headers.set("content-range", "bytes */" + res.size);
    return new Response(null, { status: 416, headers });
  }
  headers.set("content-type", res.mime);
  headers.set("content-disposition", downloadDisposition(res.filename));
  if (res.size !== undefined) headers.set("content-length", String(res.size));
  if (res.contentRange !== undefined) headers.set("content-range", res.contentRange);
  return new Response(res.stream, { status: res.status, headers });
}
