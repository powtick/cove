// `one_time_tokens` (docs/architecture/tables.md): a pairing code for a new client, or a node join code. A token
// is used with one guarded update, so two requests with the same token cannot both succeed.
import type { SqlRunner } from "../../../platform/db.js";
import { first, iso, text, textOrNull } from "./row.js";

export type TokenKind = "pairing" | "node_join";

export interface TokenIssuer {
  readonly client: string;
  readonly request_id: string;
}

interface TokenRow {
  readonly id: string;
  readonly state: "pending" | "used";
  readonly expires_at: string;
  readonly issuer?: TokenIssuer;
}

export async function insertToken(
  tx: SqlRunner,
  t: { readonly id: string; readonly kind: TokenKind; readonly secret_hash: Uint8Array; readonly expires_at: Date },
  now: Date,
  issuer?: TokenIssuer,
): Promise<void> {
  await tx.query("insert into one_time_tokens (id, kind, secret_hash, state, expires_at, created_at, updated_at, issued_by, request_id) values ($1, $2, $3, 'pending', $4, $5, $5, $6, $7)", [
    t.id,
    t.kind,
    t.secret_hash,
    t.expires_at.toISOString(),
    now.toISOString(),
    issuer?.client ?? null,
    issuer?.request_id ?? null,
  ]);
}

export async function findToken(tx: SqlRunner, kind: TokenKind, secretHash: Uint8Array): Promise<TokenRow | undefined> {
  const row = first((await tx.query("select id, state, expires_at, issued_by, request_id from one_time_tokens where kind = $2 and secret_hash = $1 for update", [secretHash, kind])).rows);
  if (row === undefined) return undefined;
  const client = textOrNull(row, "issued_by");
  return {
    id: text(row, "id"),
    state: text(row, "state") === "used" ? "used" : "pending",
    expires_at: iso(row, "expires_at"),
    ...(client !== null && { issuer: { client, request_id: text(row, "request_id") } }),
  };
}

/** Whether the code issued for this request was redeemed, or undefined if no unexpired code exists. */
export async function codeUsed(db: SqlRunner, issuer: TokenIssuer, now: Date): Promise<boolean | undefined> {
  const row = first((await db.query("select state from one_time_tokens where issued_by = $1 and request_id = $2 and expires_at > $3", [issuer.client, issuer.request_id, now.toISOString()])).rows);
  if (row === undefined) return undefined;
  return text(row, "state") === "used";
}

/** Marks the token used; false when it was used or expired meanwhile. */
export async function useToken(tx: SqlRunner, id: string, credentialId: string, now: Date): Promise<boolean> {
  const at = now.toISOString();
  const updated = await tx.query("update one_time_tokens set state = 'used', used_at = $3, credential_id = $2, updated_at = $3 where id = $1 and state = 'pending' and expires_at > $3", [
    id,
    credentialId,
    at,
  ]);
  return updated.count === 1;
}
