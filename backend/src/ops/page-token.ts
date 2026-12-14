// The opaque `next` of a `_cove` list (docs/architecture/api.md §1.3): where the page ended, as base64url JSON.
// An unreadable token yields `invalid_params`.

import { base64Decode, base64Encode, utf8Decode, utf8Encode } from "@agent-bridge/protocol";

/** The sort key the page ended at, as a token. */
export function pageToken(parts: readonly string[]): string {
  return base64Encode(utf8Encode(JSON.stringify(parts)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

/** Queries ordered by id fetch one extra row to decide whether to issue a cursor. */
export function pageById<T extends { id: string }>(rows: readonly T[], limit: number) {
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  return rows.length > limit && last !== undefined ? { items, next: pageToken([last.id]) } : { items };
}

/** The sort key of a token with `count` parts; `null` when it is not one this hub made. */
export function readPageToken(token: string, count: number): string[] | null {
  let parsed: unknown;
  try {
    const bytes = base64Decode(token.replaceAll("-", "+").replaceAll("_", "/"));
    if (!bytes) return null;
    parsed = JSON.parse(utf8Decode(bytes));
  } catch {
    return null;
  }
  if (!Array.isArray(parsed) || parsed.length !== count) return null;
  const parts = parsed.filter((part): part is string => typeof part === "string");
  return parts.length === count ? parts : null;
}
