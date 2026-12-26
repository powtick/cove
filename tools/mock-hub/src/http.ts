// HTTPS endpoints of the mock hub (docs/architecture/api.md §5): `/healthz`, `/auth/*`, `/presence`, `/files/*`, `/fs/downloads/*`.
import { createHash } from "node:crypto";
import { CLIENT_ROUTES, CODE_BACKOFF_BASE_MS, CODE_BACKOFF_MAX_MS, CODE_FAILURE_WINDOW_MS, CODE_FREE_FAILURES_PER_ADDRESS, type Device, NODE_ROUTES, UploadDoneSchema } from "@cove/backend/ops";
import type * as z from "zod";

import { assertValid, compareSemver, MockError, toHttpError } from "./protocol.js";
import { type HubListeners, type MockCredential, type MockState, nextId, nowIso } from "./state.js";

type PairRequest = z.infer<(typeof CLIENT_ROUTES)["POST /auth/pair"]["request"]>;

function jsonResponse(status: number, body: unknown, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...extraHeaders },
  });
}

function errorResponse(error: MockError): Response {
  const { status, body } = toHttpError(error);
  return jsonResponse(status, body);
}

/** Extracts and validates `Authorization: Bearer <token>`, returning the credential or throwing a `MockError`. */
export function authenticateRequest(state: MockState, request: Request): MockCredential {
  const auth = request.headers.get("authorization");
  if (!auth?.startsWith("Bearer ")) {
    throw new MockError("invalid_credentials", "missing Bearer token");
  }
  const token = auth.slice("Bearer ".length).trim();
  const cred = state.credentials.get(token);
  if (!cred) throw new MockError("invalid_credentials", "invalid credential");
  if (cred.revoked) throw new MockError("credential_revoked", "credential has been revoked");
  return cred;
}

function uniqueDeviceName(state: MockState, desired: string): string {
  const existing = new Set([...state.devices.values()].map((d) => d.name.toLowerCase()));
  if (!existing.has(desired.toLowerCase())) return desired;
  for (let i = 2; i < 1000; i++) {
    const candidate = `${desired} (${i})`;
    if (!existing.has(candidate.toLowerCase())) return candidate;
  }
  return `${desired} (${state.nextSeq + 1})`;
}

/** Sniffs image bytes by magic header (PNG, JPEG, GIF, WebP). */
function sniffFileKind(bytes: Uint8Array, mime: string): "image" | "file" {
  const isPng = bytes.length >= 4 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  const isJpeg = bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  const isGif = bytes.length >= 4 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38;
  const isWebp =
    bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50;
  if (isPng || isJpeg || isGif || isWebp) return "image";
  return mime.startsWith("image/") && bytes.length === 0 ? "image" : "file";
}

function concatChunks(chunks: readonly Uint8Array[], total: number): Uint8Array {
  const out = new Uint8Array(total);
  let pos = 0;
  for (const chunk of chunks) {
    out.set(chunk, pos);
    pos += chunk.length;
  }
  return out;
}

function serveBytesWithRange(bytes: Uint8Array, mime: string, rangeHeader: string | null): Response {
  if (rangeHeader?.startsWith("bytes=")) {
    const [startStr, endStr] = rangeHeader.slice("bytes=".length).split("-");
    const start = startStr ? Number.parseInt(startStr, 10) : 0;
    const end = endStr ? Math.min(Number.parseInt(endStr, 10), bytes.length - 1) : bytes.length - 1;
    if (Number.isNaN(start) || Number.isNaN(end) || start < 0 || start > end || start >= bytes.length) {
      return new Response(null, { status: 416, headers: { "content-range": `bytes */${bytes.length}` } });
    }
    const slice = bytes.subarray(start, end + 1);
    return new Response(slice, {
      status: 206,
      headers: {
        "content-type": mime,
        "content-length": String(slice.length),
        "content-range": `bytes ${start}-${end}/${bytes.length}`,
        "accept-ranges": "bytes",
      },
    });
  }
  return new Response(bytes, {
    status: 200,
    headers: { "content-type": mime, "content-length": String(bytes.length), "accept-ranges": "bytes" },
  });
}

async function parseJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new MockError("invalid_params", "invalid JSON request body");
  }
}

/** Checks the pairing client's app version against the hub's minimum; throws `client_outdated`. */
function requireSupportedClient(state: MockState, kind: string, appVersion: string): void {
  const minVer = kind === "ios" ? state.minClient.ios : state.minClient.desktop;
  if (compareSemver(appVersion, minVer) < 0) {
    throw new MockError("client_outdated", `client ${appVersion} below minimum ${minVer}`, { min_version: minVer });
  }
}

/**
 * `POST /auth/pair`: a one-time code becomes a long-lived client credential. A `client_id` from an earlier pairing
 * keeps its client row and device; without one, a `hardware_id` picks the device; otherwise a device is made.
 */
function pairWaitSeconds(state: MockState, address: string, nowMs: number): number | null {
  const entry = state.pairFailures.get(address);
  if (!entry) return null;
  if (nowMs >= Math.max(entry.last_failure_ms, entry.blocked_until_ms) + CODE_FAILURE_WINDOW_MS) {
    state.pairFailures.delete(address);
    return null;
  }
  return entry.blocked_until_ms > nowMs ? Math.ceil((entry.blocked_until_ms - nowMs) / 1000) : null;
}

function countPairFailure(state: MockState, address: string, nowMs: number): void {
  const old = state.pairFailures.get(address);
  const entry = old === undefined || nowMs >= Math.max(old.last_failure_ms, old.blocked_until_ms) + CODE_FAILURE_WINDOW_MS ? { failures: 0, last_failure_ms: nowMs, blocked_until_ms: 0 } : old;
  entry.failures += 1;
  entry.last_failure_ms = nowMs;
  const over = entry.failures - CODE_FREE_FAILURES_PER_ADDRESS;
  if (over > 0) entry.blocked_until_ms = nowMs + Math.min(CODE_BACKOFF_BASE_MS * 2 ** (over - 1), CODE_BACKOFF_MAX_MS);
  state.pairFailures.set(address, entry);
}

function handlePair(state: MockState, parsed: PairRequest, address: string): Response {
  const { code, client } = parsed;
  requireSupportedClient(state, client.kind, client.app_version);
  const nowMs = state.now();
  const wait = pairWaitSeconds(state, address, nowMs);
  if (wait !== null) throw new MockError("rate_limited", "too many failed pairing attempts", { retry_after_s: wait });

  const pairing = state.pairingCodes.get(code);
  if (!pairing || pairing.used) {
    countPairFailure(state, address, nowMs);
    throw new MockError("code_invalid", "unknown or already used pairing code");
  }
  if (pairing.expiresAtMs <= nowMs) throw new MockError("code_expired", "pairing code expired");

  const now = nowIso(state);
  let device: Device | undefined;
  let clientId = client.client_id;

  // An earlier pairing with this client id keeps its client row and device.
  if (clientId !== undefined) {
    for (const d of state.devices.values()) {
      if (d.clients.some((c) => c.id === clientId)) {
        device = d;
        break;
      }
    }
  }

  if (!device && client.hardware_id !== undefined) {
    const mappedId = state.deviceHardwareIds.get(client.hardware_id);
    if (mappedId) device = state.devices.get(mappedId);
  }

  if (clientId === undefined) clientId = nextId(state, "0190a8c0");

  if (!device) {
    const deviceId = nextId(state, "0190a8d0");
    device = {
      id: deviceId,
      name: uniqueDeviceName(state, client.device_name.trim() || "Device"),
      platform: client.platform,
      os_version: client.os_version,
      ...(client.model ? { model: client.model } : {}),
      is_hub: false,
      clients: [],
      online: true,
      last_seen_at: now,
      local: true,
      version: 1,
    };
    state.devices.set(device.id, device);
    if (client.hardware_id !== undefined) state.deviceHardwareIds.set(client.hardware_id, device.id);
  } else {
    device.platform = client.platform;
    device.os_version = client.os_version;
    if (client.model !== undefined) device.model = client.model;
    else delete device.model;
    device.online = true;
    device.last_seen_at = now;
    device.version += 1;
  }

  const existingClient = device.clients.find((c) => c.id === clientId);
  if (existingClient) {
    existingClient.kind = client.kind;
    existingClient.app_version = client.app_version;
    existingClient.last_seen_at = now;
    existingClient.online = true;
  } else {
    device.clients.push({
      id: clientId,
      kind: client.kind,
      app_version: client.app_version,
      paired_at: now,
      last_seen_at: now,
      online: true,
      current: false,
    });
    device.version += 1;
  }

  // Pairing again replaces the client's old credentials.
  for (const cred of state.credentials.values()) {
    if (cred.clientId === clientId) cred.revoked = true;
  }

  const token = `cove-mock-${nextId(state, "tk")}`;
  state.credentials.set(token, { token, clientId, deviceId: device.id, revoked: false });
  pairing.used = true;
  state.pairFailures.delete(address);
  state.persistAuth?.();

  const body = assertValid("POST /auth/pair", CLIENT_ROUTES["POST /auth/pair"].response, {
    credential: token,
    client_id: clientId,
    device_id: device.id,
  });
  return jsonResponse(200, body);
}

/** Handles all non-WebSocket, non-SSE HTTP requests against the mock hub. */
export async function handleHttpRequest(state: MockState, listeners: HubListeners, request: Request, address = "local"): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();

  try {
    if (method === "GET" && path === "/healthz") {
      const body = assertValid("GET /healthz", NODE_ROUTES["GET /healthz"].response, { status: "ok" });
      return jsonResponse(200, body);
    }

    if (method === "GET" && path === "/auth/info") {
      const body = assertValid("GET /auth/info", CLIENT_ROUTES["GET /auth/info"].response, {
        hub_id: state.domain.hub_id,
        domain_name: state.domain.name,
        hub_version: state.domain.hub_version,
        api: state.apiRange,
        min_client: state.minClient,
        latest_client: state.latestClient,
        setup_done: state.setupDone,
      });
      return jsonResponse(200, body);
    }

    if (method === "POST" && path === "/auth/pair") {
      const raw = await parseJsonBody(request);
      const parsed = CLIENT_ROUTES["POST /auth/pair"].request.safeParse(raw);
      if (!parsed.success) throw new MockError("invalid_params", parsed.error.message);
      return handlePair(state, parsed.data, address);
    }

    if (method === "POST" && path === "/auth/logout") {
      const cred = authenticateRequest(state, request);
      cred.revoked = true;
      state.persistAuth?.();
      listeners.onCloseClientConnections(cred.clientId, "credential_revoked");
      return new Response(null, { status: 204 });
    }

    if (method === "POST" && path === "/presence") {
      const cred = authenticateRequest(state, request);
      if (!state.modules.includes("push")) throw new MockError("module_disabled", "the push module is off", { module: "push" });
      const parsed = CLIENT_ROUTES["POST /presence"].request.safeParse(await parseJsonBody(request));
      if (!parsed.success) throw new MockError("invalid_params", parsed.error.message);
      // Only desktops can open a stream. The mock has no APNs escalation and an activity report never marks a session seen.
      if (!listeners.hasNotifyStream(cred.clientId)) throw new MockError("forbidden", "no notification stream for this client");
      return new Response(null, { status: 204 });
    }

    if (method === "POST" && path === "/files/uploads") {
      authenticateRequest(state, request);
      const raw = await parseJsonBody(request);
      const parsed = CLIENT_ROUTES["POST /files/uploads"].request.safeParse(raw);
      if (!parsed.success) throw new MockError("invalid_params", parsed.error.message);
      const maxBytes = state.domain.settings.connection.value.attachment_max_bytes;
      if (parsed.data.size > maxBytes) {
        throw new MockError("attachment_too_large", "file exceeds domain attachment limit", { max_bytes: maxBytes });
      }
      const uploadId = nextId(state, "0190a8e0");
      state.uploads.set(uploadId, {
        id: uploadId,
        name: parsed.data.name,
        mime: parsed.data.mime,
        expectedSize: parsed.data.size,
        chunks: [],
        offset: 0,
        done: false,
      });
      const body = assertValid("POST /files/uploads", CLIENT_ROUTES["POST /files/uploads"].response, {
        upload: uploadId,
        offset: 0,
        max_bytes: maxBytes,
      });
      return jsonResponse(201, body);
    }

    const uploadMatch = /^\/files\/uploads\/([^/]+)$/.exec(path);
    if (uploadMatch) {
      authenticateRequest(state, request);
      const upload = state.uploads.get(uploadMatch[1]!);
      if (!upload) throw new MockError("not_found", "upload not found");

      if (method === "HEAD") {
        return new Response(null, { status: 204, headers: { "upload-offset": String(upload.offset) } });
      }

      if (method === "PATCH") {
        const offsetHeader = request.headers.get("upload-offset");
        const givenOffset = offsetHeader === null ? NaN : Number.parseInt(offsetHeader, 10);
        if (Number.isNaN(givenOffset) || givenOffset !== upload.offset) {
          throw new MockError("offset_mismatch", "upload offset mismatch", { offset: upload.offset });
        }
        const chunk = new Uint8Array(await request.arrayBuffer());
        const maxBytes = state.domain.settings.connection.value.attachment_max_bytes;
        if (upload.offset + chunk.length > maxBytes || upload.offset + chunk.length > upload.expectedSize) {
          throw new MockError("attachment_too_large", "upload exceeded declared or max size", { max_bytes: maxBytes });
        }
        if (chunk.length > 0) {
          upload.chunks.push(chunk);
          upload.offset += chunk.length;
        }
        if (upload.offset < upload.expectedSize) {
          return new Response(null, { status: 204, headers: { "upload-offset": String(upload.offset) } });
        }
        const all = concatChunks(upload.chunks, upload.offset);
        // A ref is the hash of the content, as on a real hub: a domain logo is accepted by its form.
        const ref = createHash("sha256").update(all).digest("hex");
        const kind = sniffFileKind(all, upload.mime);
        upload.done = true;
        upload.ref = ref;
        state.files.set(ref, { ref, name: upload.name, mime: upload.mime, kind, bytes: all });
        const body = assertValid("PATCH /files/uploads", UploadDoneSchema, {
          ref,
          kind,
          mime: upload.mime,
          size: all.length,
          name: upload.name,
        });
        return jsonResponse(200, body, { "upload-offset": String(upload.offset) });
      }
    }

    const fileMatch = /^\/files\/([^/]+)$/.exec(path);
    if (fileMatch && method === "GET") {
      authenticateRequest(state, request);
      const file = state.files.get(fileMatch[1]!);
      if (!file) throw new MockError("not_found", "file not found");
      return serveBytesWithRange(file.bytes, file.mime, request.headers.get("range"));
    }

    const dlMatch = /^\/fs\/downloads\/([^/]+)$/.exec(path);
    if (dlMatch && method === "GET") {
      authenticateRequest(state, request);
      const dl = state.downloads.get(dlMatch[1]!);
      if (!dl) throw new MockError("not_found", "download not found");
      if (dl.expiresAtMs < state.now()) throw new MockError("expired", "download link expired");
      return serveBytesWithRange(dl.bytes, dl.mime, request.headers.get("range"));
    }

    return errorResponse(new MockError("not_found", `${method} ${path} not found`));
  } catch (err) {
    if (err instanceof MockError) return errorResponse(err);
    return errorResponse(new MockError("internal", err instanceof Error ? err.message : String(err)));
  }
}
