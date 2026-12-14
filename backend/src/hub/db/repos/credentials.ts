// `credentials` (docs/architecture/tables.md): only the SHA-256 of each secret (`hub/auth/secrets.ts`).
import type { SqlRow, SqlRunner } from "../../../platform/db.js";
import { first, iso, isoOrNull, text, textOrNull } from "./row.js";

export interface CredentialRow {
  readonly id: string;
  readonly kind: "client" | "node";
  readonly client_id: string | null;
  readonly node_device_id: string | null;
  readonly last_used_at: string | null;
  readonly created_at: string;
}

function kindOf(value: string): CredentialRow["kind"] {
  return value === "node" ? "node" : "client";
}

function credential(row: SqlRow): CredentialRow {
  return {
    id: text(row, "id"),
    kind: kindOf(text(row, "kind")),
    client_id: textOrNull(row, "client_id"),
    node_device_id: textOrNull(row, "node_device_id"),
    last_used_at: isoOrNull(row, "last_used_at"),
    created_at: iso(row, "created_at"),
  };
}

export type NewCredential =
  | { readonly kind: "client"; readonly id: string; readonly token_hash: Uint8Array; readonly client_id: string }
  | { readonly kind: "node"; readonly id: string; readonly token_hash: Uint8Array; readonly node_device_id: string };

export async function insertCredential(tx: SqlRunner, c: NewCredential, now: Date): Promise<void> {
  const at = now.toISOString();
  if (c.kind === "client") {
    await tx.query("insert into credentials (id, kind, token_hash, client_id, created_at, updated_at) values ($1, 'client', $2, $3, $4, $4)", [c.id, c.token_hash, c.client_id, at]);
  } else {
    await tx.query("insert into credentials (id, kind, token_hash, node_device_id, created_at, updated_at) values ($1, 'node', $2, $3, $4, $4)", [c.id, c.token_hash, c.node_device_id, at]);
  }
}

/**
 * The credential a presented secret hashes to, if it is in use: not revoked. The lookup is by the unique hash, so
 * no secret is compared in a way that leaks timing.
 */
export async function findCredential(db: SqlRunner, tokenHash: Uint8Array): Promise<CredentialRow | undefined> {
  const row = first((await db.query("select id, kind, client_id, node_device_id, last_used_at, created_at from credentials where token_hash = $1 and revoked_at is null", [tokenHash])).rows);
  return row === undefined ? undefined : credential(row);
}

/** The credential a secret hashes to, revoked too, with the state of its client. */
export interface PresentedCredential extends CredentialRow {
  readonly revoked_at: string | null;
  /** When the client was revoked, for `client` credentials. */
  readonly client_revoked_at: string | null;
  /** The client's device, for `client` credentials. */
  readonly client_device_id: string | null;
}

export async function presentedCredential(db: SqlRunner, tokenHash: Uint8Array): Promise<PresentedCredential | undefined> {
  const row = first(
    (
      await db.query(
        `select c.id, c.kind, c.client_id, c.node_device_id, c.last_used_at, c.created_at, c.revoked_at,
                cl.device_id as client_device_id, cl.revoked_at as client_revoked_at
         from credentials c left join clients cl on cl.id = c.client_id
         where c.token_hash = $1`,
        [tokenHash],
      )
    ).rows,
  );
  if (row === undefined) return undefined;
  return {
    ...credential(row),
    revoked_at: isoOrNull(row, "revoked_at"),
    client_revoked_at: isoOrNull(row, "client_revoked_at"),
    client_device_id: textOrNull(row, "client_device_id"),
  };
}

/** Revokes every credential of a client; returns how many. */
export async function revokeClientCredentials(tx: SqlRunner, clientId: string, now: Date): Promise<number> {
  const at = now.toISOString();
  return (await tx.query("update credentials set revoked_at = $2, updated_at = $2 where client_id = $1 and revoked_at is null", [clientId, at])).count;
}

/** Revokes every credential of a node; returns how many. */
export async function revokeNodeCredentials(tx: SqlRunner, deviceId: string, now: Date): Promise<number> {
  const at = now.toISOString();
  return (await tx.query("update credentials set revoked_at = $2, updated_at = $2 where node_device_id = $1 and revoked_at is null", [deviceId, at])).count;
}

/** Writes `last_used_at` at most once per `everyMs`. */
export async function touchCredential(db: SqlRunner, id: string, now: Date, everyMs: number): Promise<void> {
  const at = now.toISOString();
  const before = new Date(now.getTime() - everyMs).toISOString();
  await db.query("update credentials set last_used_at = $2 where id = $1 and (last_used_at is null or last_used_at <= $3)", [id, at, before]);
}
