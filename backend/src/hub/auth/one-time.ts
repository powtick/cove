// One-time codes (`one_time_tokens`, docs/architecture/tables.md): a pairing code for a new client or a node join
// code. Only the hash is stored; the caller gets the secret once.

import type { SqlRunner } from "../../platform/db.js";
import { SECRET_BYTES } from "../../shared/constants.js";
import { insertToken, type TokenIssuer, type TokenKind } from "../db/repos/tokens.js";
import { hashSecret, makeSecret } from "./secrets.js";

interface IssueDeps {
  readonly newId: () => string;
  readonly randomBytes: (count: number) => Uint8Array;
  readonly issuer?: TokenIssuer | undefined;
}

/** Inserts a new code of `kind`, valid for `ttlMs`, and returns it with when it dies. */
export async function issueCode(tx: SqlRunner, deps: IssueDeps, kind: TokenKind | "docker_join", ttlMs: number, now: Date): Promise<{ readonly code: string; readonly expires_at: Date }> {
  const code = makeSecret(kind === "docker_join" ? "docker_join" : "one_time", deps.randomBytes(SECRET_BYTES));
  const expiresAt = new Date(now.getTime() + ttlMs);
  await insertToken(tx, { id: deps.newId(), kind: kind === "docker_join" ? "node_join" : kind, secret_hash: hashSecret(code), expires_at: expiresAt }, now, deps.issuer);
  return { code, expires_at: expiresAt };
}
