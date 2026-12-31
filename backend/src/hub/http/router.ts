// The hub's HTTP entry points (docs/architecture/api.md §5) as far as this hub serves them: discovery and health,
// pairing and signing out, a node joining and its install script, and the WebSocket endpoints. A WebSocket route is
// authenticated here, before any upgrade: a bad credential gets 401 and the error body whether or not the request
// asks for `Upgrade` (a client whose handshake cannot read the body asks again without it); a good credential
// without `Upgrade` gets 426. The transport (`platform/`) performs the upgrade this decides.
import type { JsonObject } from "@agent-bridge/protocol";
import { AuthInfoSchema, CLIENT_ROUTES, CODE_USED_OPS, type CodeUsed, type ErrorName, httpStatusOf, NODE_ROUTES } from "../../ops/index.js";
import { COVE_API_VERSION } from "../../shared/constants.js";
import { authenticateClient, bearerSecret, type ClientIdentity } from "../auth/authenticate.js";
import type { AddressLimiter } from "../auth/limiter.js";
import { type PairingDeps, pair } from "../auth/pairing.js";
import { signOut } from "../auth/revoke.js";
import { getClient } from "../db/repos/clients.js";
import { readSettings } from "../db/repos/settings.js";
import type { TokenIssuer } from "../db/repos/tokens.js";
import { type AttachmentAccessDeps, clientDownload, nodeDownload } from "../files/access.js";
import type { Uploads } from "../files/uploads.js";
import { errorData } from "../gateway/frames.js";
import type { ClosingReason } from "../gateway/gateway.js";
import type { Effects, HubIdentity } from "../handlers/context.js";
import type { FsDownloadRegistry } from "../handlers/fs-downloads.js";
import type { ToolUploads } from "../modules/plugins/uploads.js";
import type { PushCoordinator } from "../modules/push/coordinator.js";
import { authenticateNode, type NodeIdentity } from "../nodes/authenticate.js";
import { type EnrollDeps, enrollNode } from "../nodes/enroll.js";
import { installScript } from "../nodes/install.js";
import { windowsInstallScript } from "../nodes/install-windows.js";
import { hubAddresses } from "../routes.js";
import { type ReleaseStore, serveRelease } from "../updates/releases.js";
import { ReleaseFailure } from "../updates/source.js";
import { bodyChunks, fileResponse } from "./file-response.js";
import { handleClientFsDownloadGet, handleNodeBlobPut } from "./fs-downloads.js";

/** A WebSocket the transport is to open, with who is on the other end. */
export type Upgrade =
  | { readonly kind: "client"; readonly client: ClientIdentity; readonly client_kind: "desktop" | "ios" }
  | { readonly kind: "node"; readonly node: NodeIdentity }
  /** A removed node: told so on the socket, then closed. */
  | { readonly kind: "node_removed" }
  | { readonly kind: "link"; readonly node: NodeIdentity; readonly link: string };

export type Routed = { readonly kind: "response"; readonly response: Response } | { readonly kind: "upgrade"; readonly upgrade: Upgrade };

export interface HttpDeps extends PairingDeps {
  readonly push: PushCoordinator | undefined;
  readonly hub: HubIdentity;
  /** Pairing attempts, counted per source address. */
  readonly pairLimiter: AddressLimiter;
  /** Join attempts, counted per source address. */
  readonly joinLimiter: EnrollDeps["limiter"];
  /** Published binaries and signatures served by the release download route. */
  readonly releases?: ReleaseStore | undefined;
  /** The release signing key, for the install script; absent for unsigned builds. */
  readonly releaseKey?: string | undefined;
  readonly fsDownloads: FsDownloadRegistry;
  readonly attachments: AttachmentAccessDeps & { readonly uploads: Uploads; readonly inputs?: ToolUploads | undefined };
  /** Pushes what changed (a new client's or node's device). */
  readonly effects: (effects: Effects) => Promise<void>;
  /** Closes a signed-out client's connections. */
  readonly closeClients: (clients: readonly string[], reason: ClosingReason) => Promise<void>;
}

const LINK_PATH = /^\/node\/link\/([A-Za-z0-9_-]{1,128})$/;
const UPLOAD_PATH = /^\/files\/uploads\/([A-Za-z0-9-]{1,64})$/;
const FILE_PATH = /^\/files\/([^/]+)$/;
const FS_DOWNLOAD_PATH = /^\/fs\/downloads\/([^/]+)$/;
const NODE_BLOB_PATH = /^\/node\/blobs\/([^/]+)$/;
const NODE_FILE_PATH = /^\/node\/files\/([^/]+)$/;

export class HubHttp {
  readonly #deps: HttpDeps;

  constructor(deps: HttpDeps) {
    this.#deps = deps;
  }

  /** One request from `address` (the peer's IP, for rate limits). */
  async handle(request: Request, address: string, suspendIdleTimeout?: () => void): Promise<Routed> {
    const url = new URL(request.url);
    const route = `${request.method} ${url.pathname}`;
    const response = (r: Response): Routed => ({ kind: "response", response: r });
    switch (route) {
      case "GET /healthz":
        return response(json({ status: "ok" }));
      case "GET /auth/info":
        return response(await this.#authInfo());
      case "POST /auth/pair":
        return response(await this.#pair(request, address));
      case "POST /auth/logout":
        return response(await this.#logout(request));
      case "POST /node/join":
        return response(await this.#join(request, address));
      case "PUT /node/files/uploads":
        return response(await this.#nodeUpload(request, url));
      case "POST /files/uploads":
        return response(await this.#upload(request));
      case "GET /install.sh":
        return response(this.#installScript(installScript, "text/x-shellscript"));
      case "GET /install.ps1":
        return response(this.#installScript(windowsInstallScript, "text/plain"));
      case "POST /presence":
        return response(await this.#presence(request));
      case "GET /notify":
        return response(await this.#notify(request));
      case "GET /abp":
        return this.#abp(request);
      case "GET /node":
        return this.#node(request);
      default:
        if (request.method === "GET" && url.pathname.startsWith("/releases/") && this.#deps.releases) {
          // A cold download waits for a bounded upstream pull and signature verification before sending any bytes.
          suspendIdleTimeout?.();
          return response(await this.#release(this.#deps.releases, url.pathname, request.headers.get("range")));
        }
        return this.#resource(request, url.pathname);
    }
  }

  async #resource(request: Request, path: string): Promise<Routed> {
    const { method } = request;
    if (method === "GET") {
      const link = LINK_PATH.exec(path)?.[1];
      if (link !== undefined) return this.#link(request, link);
      return { kind: "response", response: await this.#readResource(request, path) };
    }
    if (method === "HEAD" || method === "PATCH") {
      const upload = UPLOAD_PATH.exec(path)?.[1];
      if (upload !== undefined) return { kind: "response", response: await this.#uploadPart(request, upload) };
    }
    if (method === "PUT") {
      const download = NODE_BLOB_PATH.exec(path)?.[1];
      if (download !== undefined) return { kind: "response", response: await this.#nodeBlob(request, download) };
    }
    return { kind: "response", response: failure("not_found") };
  }

  async #release(store: ReleaseStore, path: string, range: string | null): Promise<Response> {
    try {
      const result = await serveRelease(store, path, range);
      return result.status === 404 ? failure("not_found") : result;
    } catch (error) {
      if (!(error instanceof ReleaseFailure)) throw error;
      return failure("release_check_failed", { reason: error.reason, message: "The hub could not download or verify this release. Check the release source and try again." });
    }
  }

  async #readResource(request: Request, path: string): Promise<Response> {
    const download = FS_DOWNLOAD_PATH.exec(path)?.[1];
    if (download !== undefined) return this.#clientBlob(request, download);
    const ref = FILE_PATH.exec(path)?.[1];
    if (ref !== undefined) return this.#file(request, ref);
    const nodeRef = NODE_FILE_PATH.exec(path)?.[1];
    return nodeRef === undefined ? failure("not_found") : this.#nodeFile(request, nodeRef);
  }

  async #authInfo(): Promise<Response> {
    const { db, hub, minClient } = this.#deps;
    const settings = await readSettings(db);
    const info = {
      hub_id: hub.id,
      domain_name: settings?.name.value.name ?? "",
      hub_version: hub.version,
      latest_client: this.#deps.releases?.clientRelease?.(hub.version),
      api: { min: COVE_API_VERSION, max: COVE_API_VERSION },
      min_client: { desktop: minClient.desktop, ios: minClient.ios },
      setup_done: settings !== undefined,
    };
    return json(AuthInfoSchema.parse(info));
  }

  async #pair(request: Request, address: string): Promise<Response> {
    const body = CLIENT_ROUTES["POST /auth/pair"].request.safeParse(await bodyOf(request));
    if (!body.success) return failure("invalid_params");
    const out = await pair(this.#deps, this.#deps.pairLimiter, { ...body.data, address });
    if (!out.ok) return failure(out.error, out.data);
    return this.#enrolled(CODE_USED_OPS["client/create_pairing"], out.value);
  }

  async #logout(request: Request): Promise<Response> {
    const who = await this.#client(request);
    if (!who.ok) return failure(who.error, who.data);
    const revoked = await signOut(this.#deps, who.value.client);
    await this.#deps.closeClients([who.value.client], "credential_revoked");
    if (revoked !== undefined) await this.#deps.effects({ devices: [revoked.device] });
    return new Response(null, { status: 204 });
  }

  async #join(request: Request, address: string): Promise<Response> {
    const body = NODE_ROUTES["POST /node/join"].request.safeParse(await bodyOf(request));
    if (!body.success) return failure("invalid_params");
    const { hub } = this.#deps;
    const out = await enrollNode({ ...this.#deps, limiter: this.#deps.joinLimiter, hub: { id: hub.id, ...hubAddresses(hub), fingerprint: hub.fingerprint } }, body.data, address);
    if (!out.ok) return failure(out.error, out.data);
    return this.#enrolled(CODE_USED_OPS["node/create_join"], out.value);
  }

  /** The transaction committed. Only the issuer sees the request ID, only the enrolling peer gets the credential. */
  async #enrolled(kind: CodeUsed["kind"], { issuer, ...result }: { device_id: string; issuer?: TokenIssuer }) {
    await this.#deps.effects({
      devices: [result.device_id],
      ...(issuer && { code_used: { client: issuer.client, params: { kind, request_id: issuer.request_id } } }),
    });
    return json(result);
  }

  async #upload(request: Request): Promise<Response> {
    const who = await this.#client(request);
    if (!who.ok) return failure(who.error, who.data);
    const body = CLIENT_ROUTES["POST /files/uploads"].request.safeParse(await bodyOf(request));
    if (!body.success) return failure("invalid_params");
    const opened = await this.#deps.attachments.uploads.create(body.data);
    return opened.ok ? json(opened.value, 201) : failure(opened.error, opened.data);
  }

  async #uploadPart(request: Request, id: string): Promise<Response> {
    const who = await this.#client(request);
    if (!who.ok) return failure(who.error, who.data);
    const { uploads } = this.#deps.attachments;
    if (request.method === "HEAD") {
      const offset = await uploads.offset(id);
      return offset.ok ? new Response(null, { headers: uploadOffset(offset.value) }) : failure(offset.error, offset.data);
    }
    const header = request.headers.get("upload-offset");
    if (header === null || !/^\d+$/.test(header) || !Number.isSafeInteger(Number(header))) return failure("invalid_params");
    const step = await uploads.append(id, Number(header), bodyChunks(request.body));
    if (!step.ok) return failure(step.error, step.data);
    return step.value.done ? json(step.value.file) : new Response(null, { status: 204, headers: uploadOffset(step.value.offset) });
  }

  async #file(request: Request, ref: string): Promise<Response> {
    const who = await this.#client(request);
    if (!who.ok) return failure(who.error, who.data);
    const { inputs } = this.#deps.attachments;
    const range = request.headers.get("range");
    const file = ref.startsWith("tool-") && inputs ? await inputs.download(ref, range) : await clientDownload(this.#deps.attachments, { ref, range });
    if (!file.ok) return failure(file.error, file.data);
    return (await fileResponse(file.value)) ?? failure("not_found");
  }

  async #nodeUpload(request: Request, url: URL): Promise<Response> {
    const auth = await authenticateNode(this.#deps.db, bearerSecret(request.headers.get("authorization")));
    if (auth.kind !== "node") return failure("invalid_credentials");
    const length = request.headers.get("content-length");
    if (!length || !/^\d+$/.test(length) || !Number.isSafeInteger(Number(length))) return failure("invalid_params");
    const { uploads } = this.#deps.attachments;
    const transfer = url.searchParams.get("transfer"),
      discard = url.searchParams.get("discard");
    if (transfer !== null || discard !== null) {
      const { inputs } = this.#deps.attachments;
      if (!inputs) return failure("invalid_params");
      if (discard !== null) {
        await inputs.cancel(auth.node.device, discard);
        return new Response(null, { status: 204 });
      }
      const max = await uploads.maxBytes();
      if (Number(length) > max) return failure("attachment_too_large", { max_bytes: max });
      const step = await inputs.upload(auth.node.device, transfer ?? "", url.searchParams.get("name") ?? "", Number(length), bodyChunks(request.body));
      return step.ok ? json(step.value) : failure(step.error, step.data);
    }
    const opened = await uploads.create({ name: url.searchParams.get("name") ?? "", mime: request.headers.get("content-type") ?? "", size: Number(length) });
    if (!opened.ok) return failure(opened.error, opened.data);
    const step = await uploads.append(opened.value.upload, 0, bodyChunks(request.body));
    if (!step.ok) return failure(step.error, step.data);
    return step.value.done ? json(step.value.file) : failure("invalid_params");
  }

  async #nodeFile(request: Request, ref: string): Promise<Response> {
    const auth = await authenticateNode(this.#deps.db, bearerSecret(request.headers.get("authorization")));
    if (auth.kind !== "node") return failure("invalid_credentials");
    const file = await nodeDownload(this.#deps.attachments, auth.node.device, { ref, range: request.headers.get("range") });
    if (!file.ok) return failure(file.error, file.data);
    return (await fileResponse(file.value)) ?? failure("not_found");
  }

  async #clientBlob(request: Request, id: string): Promise<Response> {
    const who = await this.#client(request);
    return who.ok ? handleClientFsDownloadGet(this.#deps.fsDownloads, who.value, id, request) : failure(who.error, who.data);
  }

  async #nodeBlob(request: Request, id: string): Promise<Response> {
    const auth = await authenticateNode(this.#deps.db, bearerSecret(request.headers.get("authorization")));
    return auth.kind === "node" ? handleNodeBlobPut(this.#deps.fsDownloads, auth.node, id, request) : failure("invalid_credentials");
  }

  #client(request: Request) {
    return authenticateClient(this.#deps.db, this.#deps.clock, bearerSecret(request.headers.get("authorization")));
  }

  #installScript(render: typeof installScript, type: string): Response {
    const { hub, releaseKey } = this.#deps;
    const script = render({ addrs: hub.addrs, fingerprint: hub.fingerprint, version: hub.version, releaseKey });
    return new Response(script, { headers: { "content-type": `${type}; charset=utf-8` } });
  }

  async #presence(request: Request): Promise<Response> {
    const who = await this.#client(request);
    if (!who.ok) return failure(who.error, who.data);
    const push = this.#deps.push;
    if (!push) return failure("module_disabled", { module: "push" });
    const p = CLIENT_ROUTES["POST /presence"].request.safeParse(await bodyOf(request));
    if (!p.success) return failure("invalid_params");
    const out = await push.reportDesktop(who.value.client, p.data.active);
    return out.ok ? new Response(null, { status: 204 }) : failure(out.error, out.data);
  }

  async #notify(request: Request): Promise<Response> {
    const who = await this.#client(request);
    if (!who.ok) return failure(who.error, who.data);
    if (!this.#deps.push) return failure("module_disabled", { module: "push" });
    const out = await this.#deps.push.open(who.value.client, request.signal);
    return out.ok ? out.value : failure(out.error, out.data);
  }

  async #abp(request: Request): Promise<Routed> {
    const who = await this.#client(request);
    if (!who.ok) return { kind: "response", response: failure(who.error, who.data) };
    if (!wantsUpgrade(request)) return { kind: "response", response: upgradeRequired() };
    const client = await getClient(this.#deps.db, who.value.client);
    return { kind: "upgrade", upgrade: { kind: "client", client: who.value, client_kind: client?.kind ?? "desktop" } };
  }

  async #node(request: Request): Promise<Routed> {
    const auth = await authenticateNode(this.#deps.db, bearerSecret(request.headers.get("authorization")));
    if (auth.kind === "invalid") return { kind: "response", response: failure("invalid_credentials") };
    if (!wantsUpgrade(request)) return { kind: "response", response: upgradeRequired() };
    return { kind: "upgrade", upgrade: auth.kind === "removed" ? { kind: "node_removed" } : { kind: "node", node: auth.node } };
  }

  async #link(request: Request, link: string): Promise<Routed> {
    const auth = await authenticateNode(this.#deps.db, bearerSecret(request.headers.get("authorization")));
    if (auth.kind !== "node") return { kind: "response", response: failure("invalid_credentials") };
    if (!wantsUpgrade(request)) return { kind: "response", response: upgradeRequired() };
    return { kind: "upgrade", upgrade: { kind: "link", node: auth.node, link } };
  }
}

function uploadOffset(offset: number) {
  return { "upload-offset": String(offset) };
}

function wantsUpgrade(request: Request): boolean {
  return request.headers.get("upgrade")?.toLowerCase() === "websocket";
}

async function bodyOf(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    return undefined;
  }
}

function json(body: object, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

/** `{ "error": { name, retryable, ...fields } }` with the name's HTTP status. */
export function failure(name: ErrorName, data?: JsonObject): Response {
  return json({ error: errorData(name, data) }, httpStatusOf(name));
}

function upgradeRequired(): Response {
  return new Response("WebSocket upgrade expected\n", { status: 426, headers: { upgrade: "websocket" } });
}
