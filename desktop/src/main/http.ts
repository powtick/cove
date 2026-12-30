// HTTPS to a hub over a pinned socket (pin.ts): JSON requests for the routes the main process makes
// (docs/architecture/api.md §5.1) and the WebSocket upgrade of GET /abp. The credential is added to a
// request here and nowhere else; it goes in the Authorization header, never in a query string.

import { randomBytes } from "node:crypto";
import { type IncomingHttpHeaders, type IncomingMessage, request } from "node:http";
import type { Duplex } from "node:stream";
import { type AuthInfoSchema, CLIENT_ROUTES, type CoveClientInfoSchema, HttpErrorBodySchema, NODE_ROUTES } from "@cove/backend/ops";
import type * as z from "zod";
import { hostHeader, openPinned, parseAddr } from "./pin";
import { acceptKey, type WsHandlers, WsLink } from "./ws";

/** One address of a hub and the fingerprint its key must have. */
export interface HubTarget {
  readonly addr: string;
  readonly fingerprint: string;
  readonly signal?: AbortSignal;
}

/** The hub answered, but not with success: `status` and the error name from its body, when it gave one. */
export class HubHttpError extends Error {
  override readonly name = "HubHttpError";
  readonly status: number;
  readonly error: string | undefined;
  readonly data: Readonly<Record<string, unknown>>;

  constructor(status: number, error: string | undefined, data: Readonly<Record<string, unknown>> = {}) {
    super(error ? `${status} ${error}` : `HTTP ${status}`);
    this.status = status;
    this.error = error;
    this.data = data;
  }
}

/** A JSON body the hub sent that does not have the contract's shape. */
export class HubResponseError extends Error {
  override readonly name = "HubResponseError";
}

const TIMEOUT_MS = 15_000;
/** JSON answers are small; anything bigger is not one. */
const MAX_JSON_BYTES = 1024 * 1024;

export interface HubRequest {
  readonly method: string;
  readonly path: string;
  readonly json?: unknown;
  readonly body?: Uint8Array;
  readonly headers?: Readonly<Record<string, string>>;
  readonly credential?: string;
  readonly maxResponseBytes?: number;
  /** Stream a successful GET directly to disk. Errors keep the normal JSON body limit. */
  readonly receive?: (res: IncomingMessage) => Promise<void>;
}

export interface HubResponse {
  readonly status: number;
  readonly headers: IncomingHttpHeaders;
  readonly body: Buffer;
}

/** A pinned socket to `target` and the headers every request on it carries. */
async function connectTo(target: HubTarget, credential: string | undefined): Promise<{ socket: Duplex; headers: Record<string, string> }> {
  const to = parseAddr(target.addr);
  if (!to) throw new Error(`not a hub address: ${target.addr}`);
  const socket = await openPinned(to, target.fingerprint, TIMEOUT_MS, target.signal);
  return { socket, headers: { host: hostHeader(to), ...(credential ? { authorization: `Bearer ${credential}` } : {}) } };
}

function readBody(res: IncomingMessage, max: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    res.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > max) res.destroy(new HubResponseError("the answer is too large"));
      else chunks.push(chunk);
    });
    res.on("end", () => resolve(Buffer.concat(chunks)));
    res.on("error", reject);
  });
}

/** One request on a fresh pinned connection. */
export async function hubRequest(target: HubTarget, req: HubRequest): Promise<HubResponse> {
  const payload = req.body !== undefined ? Buffer.from(req.body) : req.json === undefined ? undefined : Buffer.from(JSON.stringify(req.json));
  const contentHeaders =
    req.body !== undefined
      ? { "content-type": "application/octet-stream", "content-length": String(payload?.length ?? 0) }
      : payload
        ? { "content-type": "application/json", "content-length": String(payload.length) }
        : {};
  const { socket, headers } = await connectTo(target, req.credential);
  const maxBytes = req.maxResponseBytes ?? MAX_JSON_BYTES;
  return new Promise((resolve, reject) => {
    const r = request({
      method: req.method,
      path: req.path,
      headers: { accept: "application/json", ...contentHeaders, ...req.headers, ...headers },
      signal: target.signal,
      createConnection: () => socket,
    });
    r.setTimeout(TIMEOUT_MS, () => r.destroy(new Error("timed out")));
    r.on("error", reject);
    r.on("response", (res) => {
      const receive = res.statusCode === 200 ? req.receive : undefined;
      // The download stream can fail while the receiver is still preparing its destination.
      if (receive) res.once("error", reject);
      const body = receive ? receive(res).then(() => Buffer.alloc(0)) : readBody(res, maxBytes);
      body.then(
        (buf) => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: buf }),
        (error) => {
          res.destroy();
          reject(error);
        },
      );
    });
    r.end(payload);
  });
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** The error a non-2xx answer stands for, its name read from the contract's `{ error }` body. */
export function errorOf(status: number, body: Buffer): HubHttpError {
  const parsed = HttpErrorBodySchema.safeParse(parseJson(body.toString("utf8")));
  if (!parsed.success) return new HubHttpError(status, undefined);
  const { name, ...data } = parsed.data.error;
  return new HubHttpError(status, name, data);
}

/** The body of a 2xx answer, checked against `schema`; HubHttpError otherwise. */
export function expectJson<T extends z.ZodType>(res: HubResponse, schema: T): z.output<T> {
  if (res.status < 200 || res.status > 299) throw errorOf(res.status, res.body);
  const parsed = schema.safeParse(parseJson(res.body.toString("utf8")));
  if (!parsed.success) throw new HubResponseError(`the hub's answer does not match the contract: ${parsed.error.message}`);
  return parsed.data;
}

/** An upgraded GET /abp: the socket the WebSocket runs on and whatever arrived with the 101. */
export interface Upgraded {
  readonly socket: Duplex;
  readonly head: Buffer;
}

/** Upgrades GET /abp to a WebSocket with `credential`. A refusal comes back as HubHttpError (401 and its name). */
export async function upgradeAbp(target: HubTarget, credential: string, key: string): Promise<Upgraded> {
  const route = CLIENT_ROUTES["GET /abp"];
  const { socket, headers } = await connectTo(target, credential);
  return new Promise((resolve, reject) => {
    const r = request({
      method: route.method,
      path: route.path,
      headers: { ...headers, connection: "Upgrade", upgrade: "websocket", "sec-websocket-version": "13", "sec-websocket-key": key },
      signal: target.signal,
      createConnection: () => socket,
    });
    r.setTimeout(TIMEOUT_MS, () => r.destroy(new Error("timed out")));
    r.on("error", reject);
    r.on("upgrade", (res, upgraded, head) => {
      upgraded.setTimeout(0);
      if (res.headers["sec-websocket-accept"] === acceptKey(key)) return resolve({ socket: upgraded, head });
      upgraded.destroy();
      reject(new HubResponseError("the hub did not accept the WebSocket key"));
    });
    r.on("response", (res) => {
      readBody(res, MAX_JSON_BYTES).then((buf) => reject(errorOf(res.statusCode ?? 0, buf)), reject);
    });
    r.end();
  });
}

/**
 * The largest WebSocket message taken. ABP frames are a byte stream of their own (one message may hold
 * several, or part of one), so this only bounds memory: twice ABP's largest frame.
 */
const MAX_MESSAGE_BYTES = 32 * 1024 * 1024;

/** GET /abp as a WebSocket, ready to start. */
export async function openAbp(target: HubTarget, credential: string, handlers: WsHandlers): Promise<WsLink> {
  const { socket, head } = await upgradeAbp(target, credential, randomBytes(16).toString("base64"));
  return new WsLink(socket, head, handlers, { maxMessage: MAX_MESSAGE_BYTES, mask: () => randomBytes(4) });
}

/** What GET /notify's body does as it arrives. */
export interface NotifyHandlers {
  chunk(bytes: Uint8Array): void;
  /** The stream ended or broke; once. */
  closed(): void;
}

/** An open GET /notify. */
export interface NotifyLink {
  start(handlers: NotifyHandlers): void;
  close(): void;
}

/** TCP keepalive on the stream's socket: /notify can stay quiet for hours, and a dead peer must still show. */
const NOTIFY_KEEPALIVE_MS = 30_000;

/**
 * GET /notify with `credential` (api.md §5.1): resolves once the hub answers with its event stream, whose body
 * stays paused until the owner calls `start`. A refusal comes back as HubHttpError (401 and its name, 403, 409
 * `module_disabled`), anything but an event stream as HubResponseError.
 */
export async function openNotify(target: HubTarget, credential: string): Promise<NotifyLink> {
  const route = CLIENT_ROUTES["GET /notify"];
  const { socket, headers } = await connectTo(target, credential);
  return new Promise((resolve, reject) => {
    const r = request({ signal: target.signal, method: route.method, path: route.path, headers: { accept: "text/event-stream", ...headers }, createConnection: () => socket });
    r.setTimeout(TIMEOUT_MS, () => r.destroy(new Error("timed out")));
    r.on("error", reject);
    r.on("response", (res) => {
      if (res.statusCode !== 200) {
        readBody(res, MAX_JSON_BYTES).then((buf) => reject(errorOf(res.statusCode ?? 0, buf)), reject);
        return;
      }
      if (!String(res.headers["content-type"] ?? "").startsWith("text/event-stream")) {
        res.destroy();
        reject(new HubResponseError("GET /notify did not answer with an event stream"));
        return;
      }
      r.setTimeout(0);
      res.socket.setKeepAlive(true, NOTIFY_KEEPALIVE_MS);
      let done = false;
      let handlers: NotifyHandlers | undefined;
      const closed = () => {
        if (done) return;
        done = true;
        handlers?.closed();
      };
      r.removeListener("error", reject);
      r.on("error", closed);
      res.on("end", closed);
      res.on("close", closed);
      res.on("error", closed);
      resolve({
        start(sink) {
          if (done) return sink.closed();
          handlers = sink;
          res.on("data", (chunk: Buffer) => sink.chunk(chunk));
        },
        close: () => res.destroy(),
      });
    });
    r.end();
  });
}

export type AuthInfo = z.output<typeof AuthInfoSchema>;
export type CoveClientInfo = z.input<typeof CoveClientInfoSchema>;

export async function health(target: HubTarget): Promise<void> {
  const route = NODE_ROUTES["GET /healthz"];
  expectJson(await hubRequest(target, { method: route.method, path: route.path }), route.response);
}

/** GET /auth/info: who the hub is and which clients it takes. Needs no credential. */
export async function authInfo(target: HubTarget): Promise<AuthInfo> {
  const route = CLIENT_ROUTES["GET /auth/info"];
  return expectJson(await hubRequest(target, { method: route.method, path: route.path }), route.response);
}

/** POST /auth/pair: the one-time code from a connect link buys this client's long-lived credential. */
export async function pair(target: HubTarget, body: { code: string; client: CoveClientInfo }) {
  const route = CLIENT_ROUTES["POST /auth/pair"];
  const res = await hubRequest(target, { method: route.method, path: route.path, json: route.request.parse(body) });
  return expectJson(res, route.response);
}

/** POST /auth/logout: the hub revokes this credential. */
export async function logout(target: HubTarget, credential: string): Promise<void> {
  const route = CLIENT_ROUTES["POST /auth/logout"];
  const res = await hubRequest(target, { method: route.method, path: route.path, credential });
  if (res.status < 200 || res.status > 299) throw errorOf(res.status, res.body);
}

/** Tied to this client's /notify. The current session belongs to the window's ABP link. */
export async function presence(target: HubTarget, credential: string, active: boolean): Promise<void> {
  const route = CLIENT_ROUTES["POST /presence"];
  const res = await hubRequest(target, { method: route.method, path: route.path, credential, json: { active } });
  if (res.status !== 204) throw errorOf(res.status, res.body);
}
