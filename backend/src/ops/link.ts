// Connect links (docs/architecture/api.md §2): what the QR code of `cove hub setup`, `cove hub pair` and
// `client/create_pairing` carries. `cove://connect?v=1&hub=<hub_id>&fp=<fingerprint>&addr=<host:port>&addr=…&code=<pairing code>`;
// the code is one-time and the link never holds a credential. Unknown parameters are ignored, so later versions
// can add some without raising `v`.
import * as z from "zod";

import { Fingerprint, HUB_ADDRESSES_DESCRIPTION, Id } from "./types/index.js";

export const CONNECT_LINK_SCHEME = "cove";
export const CONNECT_LINK_PREFIX = `${CONNECT_LINK_SCHEME}://connect?`;
/** Raised only when an old app could no longer read the link correctly. */
export const CONNECT_LINK_VERSION = 1;

export const ConnectTargetSchema = z
  .object({
    hub_id: Id,
    addrs: z.array(z.string().min(1)).min(1).describe(HUB_ADDRESSES_DESCRIPTION),
    relay_addr: z.string().optional(),
    fingerprint: Fingerprint,
    code: z.string().min(1).optional().describe("The one-time pairing code; absent in a link that only locates the hub (`cove hub status`)."),
  })
  .describe("Where a connect link points: enough to reach the hub and pin its key, and the one-time code to pair; nothing that signs in.");
export type ConnectTarget = z.infer<typeof ConnectTargetSchema>;

export type ParsedConnectLink =
  | { readonly ok: true; readonly target: ConnectTarget }
  /** `newer`: made by a newer hub (the app needs an update); `invalid`: not a connect link, or a damaged one. */
  | { readonly ok: false; readonly reason: "newer" | "invalid" };

export function connectLink(target: ConnectTarget): string {
  const query = new URLSearchParams({ v: String(CONNECT_LINK_VERSION), hub: target.hub_id, fp: target.fingerprint });
  for (const addr of target.addrs) query.append("addr", addr);
  if (target.relay_addr) query.set("relay_addr", target.relay_addr);
  if (target.code !== undefined) query.set("code", target.code);
  return CONNECT_LINK_PREFIX + query.toString();
}

export function parseConnectLink(link: string): ParsedConnectLink {
  const text = link.trim();
  if (text.slice(0, CONNECT_LINK_PREFIX.length).toLowerCase() !== CONNECT_LINK_PREFIX) return { ok: false, reason: "invalid" };
  const query = new URLSearchParams(text.slice(CONNECT_LINK_PREFIX.length));
  const version = Number(query.get("v"));
  if (!Number.isInteger(version) || version < 1) return { ok: false, reason: "invalid" };
  if (version > CONNECT_LINK_VERSION) return { ok: false, reason: "newer" };
  const code = query.get("code");
  const parsed = ConnectTargetSchema.safeParse({
    hub_id: query.get("hub"),
    addrs: query.getAll("addr"),
    ...(query.has("relay_addr") && { relay_addr: query.get("relay_addr") }),
    fingerprint: query.get("fp"),
    ...(code === null ? {} : { code }),
  });
  return parsed.success ? { ok: true, target: parsed.data } : { ok: false, reason: "invalid" };
}
