// Pinned-TLS JSON POST client for `cove node join` (`POST /node/join`), built on `hub-tls.ts`
// so the hub's SPKI fingerprint is verified on the exact TLS socket before any bytes are sent.
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";

import { HUB_TRANSPORT_TIMEOUT_MS } from "../shared/constants.js";
import { pinnedRequest } from "./hub-tls.js";

export interface NodeJoinPostRequest {
  readonly url: string;
  readonly body: unknown;
  readonly fingerprint?: string;
}

export interface NodeJoinPostResponse {
  readonly ok: boolean;
  readonly status: number;
  readonly body?: unknown;
}

export interface NodeJsonPoster {
  postJson(request: NodeJoinPostRequest): Promise<NodeJoinPostResponse>;
}

function parseJsonBody(text: string): unknown {
  if (text.length === 0) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function collectResponse(res: IncomingMessage, resolve: (value: NodeJoinPostResponse) => void, reject: (error: Error) => void): void {
  const chunks: Buffer[] = [];
  res.on("data", (chunk: Buffer | string) => {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk);
  });
  res.once("error", reject);
  res.once("aborted", () => reject(new Error("hub closed an incomplete join response")));
  res.once("end", () => {
    const status = res.statusCode ?? 0;
    const text = Buffer.concat(chunks).toString("utf8");
    const body = parseJsonBody(text);
    resolve({
      ok: status >= 200 && status < 300,
      status,
      ...(body === undefined ? {} : { body }),
    });
  });
}

function postPinned(url: URL, payload: string, fingerprint: string): Promise<NodeJoinPostResponse> {
  if (url.protocol !== "https:") return Promise.reject(new Error("a pinned node join requires HTTPS"));
  const headers = {
    "content-type": "application/json",
    "content-length": String(Buffer.byteLength(payload, "utf8")),
    Connection: "close",
  };
  return pinnedRequest("POST", { url, fingerprint, headers }, (req) => {
    return new Promise<NodeJoinPostResponse>((resolve, reject) => {
      req.once("error", reject);
      req.once("response", (res) => collectResponse(res, resolve, reject));
      req.end(payload);
    });
  });
}

function postUnpinned(url: URL, payload: string): Promise<NodeJoinPostResponse> {
  const headers = {
    "content-type": "application/json",
    "content-length": String(Buffer.byteLength(payload, "utf8")),
    Connection: "close",
  };
  const fn = url.protocol === "https:" ? httpsRequest : httpRequest;
  return new Promise<NodeJoinPostResponse>((resolve, reject) => {
    const req = fn(
      {
        hostname: url.hostname,
        port: url.port || (url.protocol === "https:" ? 443 : 80),
        path: `${url.pathname}${url.search}`,
        method: "POST",
        headers,
      },
      (res) => collectResponse(res, resolve, reject),
    );
    req.setTimeout(HUB_TRANSPORT_TIMEOUT_MS, () => req.destroy(new Error("hub HTTP request timed out")));
    req.once("error", reject);
    req.end(payload);
  });
}

export function createNodeJsonPoster(): NodeJsonPoster {
  return {
    postJson(request) {
      const parsed = new URL(request.url);
      const payload = JSON.stringify(request.body);
      if (request.fingerprint !== undefined) return postPinned(parsed, payload, request.fingerprint);
      return postUnpinned(parsed, payload);
    },
  };
}
