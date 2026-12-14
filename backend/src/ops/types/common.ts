// Building blocks every operation uses: ids, request ids, pages (docs/architecture/api.md §1.3, §1.4).
import { CursorSchema } from "@agent-bridge/protocol";
import * as z from "zod";

import { PAGE_MAX_LIMIT } from "../../shared/constants.js";

/** An object id (UUIDv7 for Cove's own objects; ABP session ids as ABP gives them). */
export const Id = z.string().min(1);

/** The hub's pin: SHA-256 of its certificate's public key (DER SPKI), standard base64 — what `curl --pinnedpubkey 'sha256//…'` takes. */
export const Fingerprint = z
  .string()
  .regex(/^[A-Za-z0-9+/]{43}=$/)
  .describe("SHA-256 of the hub certificate's public key (SPKI), standard base64; clients and nodes pin it.");

/** A request id the client makes (UUIDv7): the same id with the same params returns the first result. */
export const RequestId = z.string().min(1).describe("Client-made UUIDv7. Repeating it with the same params returns the first result; with other params, `idempotency_mismatch`.");

/** An object version for optimistic locking; a stale one gets `conflict` with the current object. */
export const Version = z.int().min(1).describe("The object's version as last read; a different one gets `conflict`.");

/** `{ after?, limit? }` of every `_cove` list. */
export const pageParams = {
  after: z.string().optional().describe("`next` of the previous page."),
  limit: z.int().min(1).max(PAGE_MAX_LIMIT).optional().describe("Default 50, at most 200."),
};

/** `{ items, next? }` of every `_cove` list. */
export function page<T extends z.ZodType>(item: T) {
  return z.object({ items: z.array(item), next: z.string().optional().describe("Opaque; absent on the last page.") });
}

/** A list a client subscribes to after reading it: `cursor` is where the subscription starts (`_cove/watch`). */
export function watchedPage<T extends z.ZodType>(item: T) {
  return page(item).extend({ cursor: CursorSchema });
}

/** No parameters, or no result. */
export const Empty = z.object({});
