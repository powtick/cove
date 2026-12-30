// HTTP entry points (docs/architecture/api.md §5). All HTTPS with a self-signed certificate pinned by fingerprint;
// credentials only in `Authorization: Bearer …`. Errors are `{ "error": { name, retryable, ...fields } }`.
import { openEnum } from "@agent-bridge/protocol";
import * as z from "zod";

import { RELEASE_MAX_BYTES } from "../shared/constants.js";
import { DESKTOP_SIGNATURE, DESKTOP_TARGET, DESKTOP_ZIP, isNumericVersion } from "../shared/release-path.js";
import { PlatformSchema } from "../shared/schemas/device.js";
import { NodeFactsSchema } from "../shared/schemas/node.js";
import type { Milestone } from "./define.js";
import { CoveErrorDataSchema, type ErrorName } from "./errors.js";
import { DesktopPresenceSchema } from "./push.js";
import { ClientKindSchema, Fingerprint, Id } from "./types/index.js";

export const HttpErrorBodySchema = z.object({ error: CoveErrorDataSchema });

export const CoveClientInfoSchema = z
  .object({
    kind: ClientKindSchema,
    app_version: z.string(),
    device_name: z.string(),
    platform: PlatformSchema,
    os_version: z.string(),
    model: z.string().optional(),
    hardware_id: z.string().optional().describe("Sent by the desktop when it can read one; iOS does not."),
    client_id: Id.optional().describe("Sent when this client pairs again, so it keeps its client row and device."),
  })
  .describe("The client pairing (`ClientInfo` in the docs).");

export const LatestClientSchema = z.object({
  desktop: z
    .object({
      version: z.string().refine(isNumericVersion),
      target: z.literal(DESKTOP_TARGET),
      size: z.int().positive().max(RELEASE_MAX_BYTES),
      sha256: z.string().regex(/^[0-9a-f]{64}$/),
    })
    .optional(),
  ios: z.object({ version: z.string() }).optional(),
});
export type LatestClient = z.infer<typeof LatestClientSchema>;

export const AuthInfoSchema = z.object({
  hub_id: Id,
  domain_name: z.string(),
  hub_version: z.string(),
  api: z.object({ min: z.int().min(1), max: z.int().min(1) }),
  min_client: z.object({ desktop: z.string(), ios: z.string() }),
  latest_client: LatestClientSchema.optional(),
  setup_done: z.boolean(),
});

export const UploadDoneSchema = z.object({ ref: Id, kind: openEnum(["image", "file"], "What the hub found the bytes to be."), mime: z.string(), size: z.int().nonnegative(), name: z.string() });

export interface HttpRoute {
  readonly method: "GET" | "POST" | "PATCH" | "HEAD" | "PUT";
  readonly path: string;
  /** `none`; `bearer`: a client credential; `node`: a node credential; `body`: a one-time token in the body. */
  readonly auth: "none" | "bearer" | "node" | "body";
  /** JSON body; absent: none, or bytes. */
  readonly request?: z.ZodType;
  /** JSON response; absent: no body, bytes, a script, or a WebSocket upgrade. */
  readonly response?: z.ZodType;
  readonly errors: readonly ErrorName[];
  readonly milestone: Milestone;
  readonly provisional?: boolean;
}

const DESKTOP_RELEASE = `/releases/{version}/${DESKTOP_TARGET}` as const;
const DESKTOP_UPDATE_PATH = `${DESKTOP_RELEASE}/${DESKTOP_ZIP}` as const;
const DESKTOP_SIGNATURE_PATH = `${DESKTOP_RELEASE}/${DESKTOP_SIGNATURE}` as const;

/** Routes for clients (§5.1), by `METHOD path`. */
export const CLIENT_ROUTES = {
  "GET /auth/info": { method: "GET", path: "/auth/info", auth: "none", response: AuthInfoSchema, errors: ["rate_limited"], milestone: "M1" },
  [`GET ${DESKTOP_UPDATE_PATH}`]: { method: "GET", path: DESKTOP_UPDATE_PATH, auth: "none", errors: ["not_found"], milestone: "M1" },
  [`GET ${DESKTOP_SIGNATURE_PATH}`]: { method: "GET", path: DESKTOP_SIGNATURE_PATH, auth: "none", errors: ["not_found"], milestone: "M1" },
  "POST /auth/pair": {
    method: "POST",
    path: "/auth/pair",
    auth: "none",
    request: z.object({ code: z.string().describe("The one-time pairing code from the link."), client: CoveClientInfoSchema }),
    response: z.object({ credential: z.string(), client_id: Id, device_id: Id }).describe("The client's long-lived credential; the code is used up."),
    errors: ["code_invalid", "code_expired", "setup_not_done", "rate_limited", "client_outdated"],
    milestone: "M1",
  },
  "POST /auth/logout": { method: "POST", path: "/auth/logout", auth: "bearer", errors: [], milestone: "M1" },
  // Authenticated before the upgrade: a bad credential gets 401 and the error body with or without `Upgrade`, so a client
  // whose WebSocket handshake cannot read the body asks again with a plain GET; a good one without `Upgrade` gets 426.
  "GET /abp": { method: "GET", path: "/abp", auth: "bearer", errors: ["invalid_credentials", "credential_revoked"], milestone: "M1" },
  "GET /notify": { method: "GET", path: "/notify", auth: "bearer", errors: ["invalid_credentials", "credential_revoked", "module_disabled", "forbidden"], milestone: "M2" },
  "POST /presence": {
    method: "POST",
    path: "/presence",
    auth: "bearer",
    request: DesktopPresenceSchema,
    errors: ["invalid_credentials", "credential_revoked", "module_disabled", "forbidden", "invalid_params"],
    milestone: "M2",
  },
  "POST /files/uploads": {
    method: "POST",
    path: "/files/uploads",
    auth: "bearer",
    request: z.object({ name: z.string(), mime: z.string(), size: z.int().nonnegative() }),
    response: z.object({ upload: Id, offset: z.literal(0), max_bytes: z.int().nonnegative() }),
    errors: ["attachment_too_large"],
    milestone: "M1",
  },
  "PATCH /files/uploads/{upload}": {
    method: "PATCH",
    path: "/files/uploads/{upload}",
    auth: "bearer",
    response: UploadDoneSchema.describe("Only after the last chunk; earlier chunks get 204 with `Upload-Offset`."),
    errors: ["offset_mismatch", "attachment_too_large"],
    milestone: "M1",
  },
  "HEAD /files/uploads/{upload}": { method: "HEAD", path: "/files/uploads/{upload}", auth: "bearer", errors: [], milestone: "M1" },
  "GET /files/{ref}": { method: "GET", path: "/files/{ref}", auth: "bearer", errors: [], milestone: "M1" },
  "GET /fs/downloads/{download}": { method: "GET", path: "/fs/downloads/{download}", auth: "bearer", errors: ["not_found", "forbidden", "expired", "host_unreachable"], milestone: "M6" },
} as const satisfies Record<string, HttpRoute>;

/** Routes for nodes (§5.2). Each release binary has raw and OpenSSH Ed25519 signatures (append `.sig` or `.sshsig`). */
export const NODE_ROUTES = {
  "GET /install.ps1": { method: "GET", path: "/install.ps1", auth: "none", errors: [], milestone: "M1" },
  "GET /install.sh": { method: "GET", path: "/install.sh", auth: "none", errors: [], milestone: "M1" },
  "GET /releases/{version}/{os}-{arch}/cove": { method: "GET", path: "/releases/{version}/{os}-{arch}/cove", auth: "none", errors: ["not_found", "release_check_failed"], milestone: "M1" },
  "POST /node/join": {
    method: "POST",
    path: "/node/join",
    auth: "body",
    request: NodeFactsSchema.extend({ token: z.string().describe("The one-time join token.") }),
    response: z.object({
      credential: z.string(),
      device_id: Id.describe("Kept when the same device joins again after removal."),
      host_id: Id,
      hub: z.object({ id: Id, addrs: z.array(z.string()), lan_first: z.boolean().optional(), fingerprint: Fingerprint }),
    }),
    errors: ["token_expired", "token_used", "rate_limited"],
    milestone: "M1",
  },
  "GET /node": { method: "GET", path: "/node", auth: "node", errors: [], milestone: "M1" },
  "GET /node/link/{link}": { method: "GET", path: "/node/link/{link}", auth: "node", errors: [], milestone: "M1" },
  "PUT /node/files/uploads": {
    method: "PUT",
    path: "/node/files/uploads",
    auth: "node",
    response: UploadDoneSchema,
    errors: ["invalid_credentials", "invalid_params", "attachment_too_large"],
    milestone: "M3",
  },
  "GET /node/files/{ref}": { method: "GET", path: "/node/files/{ref}", auth: "node", errors: [], milestone: "M1" },
  "PUT /node/blobs/{download}": {
    method: "PUT",
    path: "/node/blobs/{download}",
    auth: "node",
    errors: ["invalid_credentials", "forbidden", "not_found", "expired", "host_unreachable", "conflict", "attachment_too_large"],
    milestone: "M6",
  },
  "GET /healthz": { method: "GET", path: "/healthz", auth: "none", response: z.object({ status: z.literal("ok") }), errors: [], milestone: "M1" },
} as const satisfies Record<string, HttpRoute>;
