import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

// Authenticated HTTP transfer client.
import { pinnedGet, pinnedRequest } from "./hub-tls.js";

export interface NodeDownloadRequest {
  readonly url: string;
  readonly bearerToken?: string;
  readonly fingerprint?: string;
}

export interface NodeDownloadResponse {
  readonly ok: boolean;
  readonly status: number;
  readonly bytes?: Uint8Array;
  readonly contentDisposition?: string;
  readonly contentType?: string;
}

export interface NodeUploadRequest {
  readonly readReceipt?: boolean;
  readonly url: string;
  readonly bearerToken: string;
  readonly body: AsyncIterable<Uint8Array>;
  readonly size: number;
  readonly contentType?: string;
  readonly fingerprint?: string;
}

export interface NodeUploadResponse {
  readonly body?: string;
  readonly ok: boolean;
  readonly status: number;
}

export interface NodeHttpClient {
  download(request: NodeDownloadRequest): Promise<NodeDownloadResponse>;
  upload?(request: NodeUploadRequest): Promise<NodeUploadResponse>;
}

function downloadPinned({ url, bearerToken }: NodeDownloadRequest, fingerprint: string): Promise<NodeDownloadResponse> {
  const address = new URL(url);
  if (address.protocol !== "https:") return Promise.reject(new Error("a pinned download requires HTTPS"));
  const headers: Record<string, string> = {
    Connection: "close",
    ...(bearerToken === undefined ? {} : { Authorization: `Bearer ${bearerToken}` }),
  };
  return pinnedGet(address, fingerprint, headers, (req) => {
    return new Promise((resolve, reject) => {
      req.once("error", reject);
      req.once("response", (response) => {
        const status = response.statusCode ?? 0;
        // Do not follow a redirect to a different TLS connection or send the credential there.
        if (status < 200 || status > 299) {
          response.resume();
          resolve({ ok: false, status });
          return;
        }
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.once("error", reject);
        response.once("aborted", () => reject(new Error("hub closed an incomplete download")));
        response.once("end", () => {
          const disposition = response.headers["content-disposition"];
          const contentType = response.headers["content-type"];
          resolve({
            ok: true,
            status,
            bytes: new Uint8Array(Buffer.concat(chunks)),
            ...(disposition === undefined ? {} : { contentDisposition: disposition }),
            ...(contentType === undefined ? {} : { contentType }),
          });
        });
      });
      req.end();
    });
  });
}

function uploadPinned(request: NodeUploadRequest, fingerprint: string): Promise<NodeUploadResponse> {
  const address = new URL(request.url);
  if (address.protocol !== "https:") return Promise.reject(new Error("a pinned upload requires HTTPS"));
  const headers: Record<string, string> = {
    Authorization: `Bearer ${request.bearerToken}`,
    "Content-Type": request.contentType ?? "application/octet-stream",
    "Content-Length": String(request.size),
    Connection: "close",
  };
  return pinnedRequest("PUT", address, fingerprint, headers, async (req) => {
    const result = new Promise<NodeUploadResponse>((resolve, reject) => {
      req.once("error", reject);
      req.once("response", (response) => {
        const status = response.statusCode ?? 0;
        response.once("error", reject);
        response.once("aborted", () => reject(new Error("hub closed an incomplete upload response")));
        const receipt: Buffer[] = [];
        if (request.readReceipt) response.on("data", (chunk: Buffer) => receipt.push(chunk));
        response.once("end", () => resolve({ ok: status >= 200 && status <= 299, status, ...(request.readReceipt && { body: Buffer.concat(receipt).toString("utf8") }) }));
        response.resume();
      });
    });
    const [answer] = await Promise.all([result, pipeline(Readable.from(request.body, { objectMode: false }), req)]);
    return answer;
  });
}

/** Downloads and uploads against a pinned hub, or uses normal CA policy when no pin is supplied. */
export function createFetchNodeHttpClient(): NodeHttpClient {
  return {
    async download(request) {
      if (request.fingerprint !== undefined) return downloadPinned(request, request.fingerprint);
      const response = await fetch(request.url, {
        method: "GET",
        ...(request.bearerToken === undefined ? {} : { headers: { Authorization: `Bearer ${request.bearerToken}` } }),
      });
      if (!response.ok) {
        return { ok: false, status: response.status };
      }
      const bytes = new Uint8Array(await response.arrayBuffer());
      const disposition = response.headers.get("content-disposition") ?? undefined;
      const contentType = response.headers.get("content-type") ?? undefined;
      return {
        ok: true,
        status: response.status,
        bytes,
        ...(disposition === undefined ? {} : { contentDisposition: disposition }),
        ...(contentType === undefined ? {} : { contentType }),
      };
    },
    async upload(request) {
      if (request.fingerprint !== undefined) return uploadPinned(request, request.fingerprint);
      const response = await fetch(request.url, {
        method: "PUT",
        redirect: "error",
        headers: {
          Authorization: `Bearer ${request.bearerToken}`,
          "Content-Type": request.contentType ?? "application/octet-stream",
          "Content-Length": String(request.size),
        },
        body: Readable.toWeb(Readable.from(request.body, { objectMode: false })),
      });
      return { ok: response.ok, status: response.status, ...(request.readReceipt && { body: await response.text() }) };
    },
  };
}

/** The caller decides whether each redirect is safe and supplies its own deadline. */
export function getWithoutRedirect(url: string, init: RequestInit): Promise<Response> {
  return fetch(url, { ...init, redirect: "manual" });
}

export interface PublicTextOptions {
  readonly timeoutMs: number;
  readonly maxBytes: number;
}

/** Reads a small public text over HTTPS; `undefined` when it cannot be read in time or is too large. */
export async function fetchPublicText(url: string, { timeoutMs, maxBytes }: PublicTextOptions): Promise<string | undefined> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok || !response.url.startsWith("https:") || response.body === null) {
      await response.body?.cancel();
      return undefined;
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.byteLength;
      if (size > maxBytes) return undefined;
      chunks.push(chunk);
    }
    return Buffer.concat(chunks, size).toString("utf8");
  } catch {
    return undefined;
  }
}
