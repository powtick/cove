// Who a bearer credential is (`/abp`, `/notify`, `POST /auth/logout`; docs/architecture/api.md §5.1): a client
// credential that is not revoked. The gateway calls this on every new connection; a revoked credential never
// connects again.
import type { SqlRunner } from "../../platform/db.js";
import type { Clock } from "../../shared/clock.js";
import { CREDENTIAL_TOUCH_MS } from "../../shared/constants.js";
import { presentedCredential, touchCredential } from "../db/repos/credentials.js";
import { type Outcome, ok, refuse } from "../outcome.js";
import { hashSecret, secretKind } from "./secrets.js";

export interface ClientIdentity {
  readonly client: string;
  readonly device: string;
  readonly credential: string;
}

/** The secret of an `Authorization: Bearer …` header, if it has one. */
export function bearerSecret(header: string | null | undefined): string | undefined {
  const match = /^Bearer ([A-Za-z0-9_-]{4,200})$/.exec(header?.trim() ?? "");
  return match?.[1];
}

/** `invalid_credentials` (unknown), or `credential_revoked` (revoked, or its client signed out elsewhere). */
export async function authenticateClient(db: SqlRunner, clock: Clock, secret: string | undefined): Promise<Outcome<ClientIdentity>> {
  if (secret === undefined || secretKind(secret) !== "client") return refuse("invalid_credentials");
  const found = await presentedCredential(db, hashSecret(secret));
  if (found === undefined || found.kind !== "client" || found.client_id === null || found.client_device_id === null) return refuse("invalid_credentials");
  if (found.revoked_at !== null || found.client_revoked_at !== null) return refuse("credential_revoked");
  await touchCredential(db, found.id, clock.now(), CREDENTIAL_TOUCH_MS);
  return ok({ client: found.client_id, device: found.client_device_id, credential: found.id });
}
