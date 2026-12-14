// Credentials and one-time tokens: 256 random bits with a kind prefix; only the SHA-256 is stored, so a stolen database
// holds nothing that signs in. The random bytes come from the caller (pure code takes no randomness).
import { createHash } from "node:crypto";

import { SECRET_BYTES } from "../../shared/constants.js";

/** Only local Docker setup issues the host's join code. The stored hash covers the scope prefix too. */
export const SECRET_PREFIX = { client: "cvc_", node: "cvn_", one_time: "cvt_", docker_join: "cvht_", docker_node: "cvhn_" } as const;
export type SecretKind = keyof typeof SECRET_PREFIX;

/** A secret of `kind` from `SECRET_BYTES` random bytes. */
export function makeSecret(kind: SecretKind, random: Uint8Array): string {
  if (random.length !== SECRET_BYTES) throw new Error(`a secret takes ${SECRET_BYTES} random bytes`);
  return SECRET_PREFIX[kind] + Buffer.from(random).toString("base64url");
}

const KINDS: readonly SecretKind[] = ["client", "node", "one_time", "docker_join", "docker_node"];

/** The kind a presented secret claims by its prefix, if any. */
export function secretKind(secret: string): SecretKind | undefined {
  return KINDS.find((kind) => secret.startsWith(SECRET_PREFIX[kind]));
}

/** What is stored and looked up: SHA-256 of the whole secret, prefix included. */
export function hashSecret(secret: string): Uint8Array {
  return new Uint8Array(createHash("sha256").update(secret, "utf8").digest());
}
