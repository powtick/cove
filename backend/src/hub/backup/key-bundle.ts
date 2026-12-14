// The key bundle of a backup (docs/architecture/storage.md “Recovery keys”): the hub's secrets (certificate private key,
// APNs key, database password, `master.key`) sealed with AES-256-GCM under the recovery key. The header is not
// encrypted: it says how the recovery key was made, and for a passphrase the scrypt parameters and salt, so a bundle
// made with older parameters still opens.
import { createCipheriv, createDecipheriv, scryptSync } from "node:crypto";

import * as z from "zod";

import { RECOVERY_SCRYPT } from "../../shared/constants.js";

const KEY_BYTES = 32;
const IV_BYTES = 12;
const SALT_BYTES = 16;

export const RecoveryHeaderSchema = z.discriminatedUnion("method", [
  z.object({ method: z.literal("random") }),
  z.object({ method: z.literal("passphrase"), kdf: z.object({ name: z.literal("scrypt"), n: z.int(), r: z.int(), p: z.int(), salt: z.string() }) }),
]);
export type RecoveryHeader = z.infer<typeof RecoveryHeaderSchema>;

/** The recovery key as the hub keeps it in its data directory: the key itself and how it was made. */
export interface RecoveryKey {
  readonly key: Uint8Array;
  readonly header: RecoveryHeader;
}

const BundleSchema = z.object({ format: z.literal(1), header: RecoveryHeaderSchema, iv: z.string(), tag: z.string(), data: z.string() });

const RecoveryFileSchema = z.object({ format: z.literal(1), header: RecoveryHeaderSchema, key: z.string() });

/** The recovery key as the file in the data directory holds it (mode 600). */
export function encodeRecoveryKey(recovery: RecoveryKey): Uint8Array {
  const file = { format: 1, header: recovery.header, key: Buffer.from(recovery.key).toString("base64") };
  return new TextEncoder().encode(`${JSON.stringify(file)}\n`);
}

/** Reads the recovery key file; throws on a file that is not one. */
export function decodeRecoveryKey(bytes: Uint8Array): RecoveryKey {
  const file = RecoveryFileSchema.parse(JSON.parse(new TextDecoder().decode(bytes)));
  const key = new Uint8Array(Buffer.from(file.key, "base64"));
  if (key.length !== KEY_BYTES) throw new Error(`a recovery key is ${KEY_BYTES} bytes`);
  return { key, header: file.header };
}

/** A random recovery key; `cove hub setup` shows it once (base64url). */
export function randomRecoveryKey(random: Uint8Array): RecoveryKey {
  if (random.length !== KEY_BYTES) throw new Error(`a recovery key takes ${KEY_BYTES} random bytes`);
  return { key: random, header: { method: "random" } };
}

/** A recovery key from a passphrase; only the derived key and the KDF parameters are kept, never the passphrase. */
export function passphraseRecoveryKey(passphrase: string, salt: Uint8Array, params: { n: number; r: number; p: number } = RECOVERY_SCRYPT): RecoveryKey {
  if (salt.length !== SALT_BYTES) throw new Error(`a salt takes ${SALT_BYTES} bytes`);
  const header: RecoveryHeader = { method: "passphrase", kdf: { name: "scrypt", ...params, salt: Buffer.from(salt).toString("base64") } };
  return { key: deriveKey(passphrase, header), header };
}

/** The key a passphrase gives under a bundle's header (restoring with only the backup left). */
export function deriveKey(passphrase: string, header: Extract<RecoveryHeader, { method: "passphrase" }>): Uint8Array {
  const { n, r, p, salt } = header.kdf;
  return new Uint8Array(scryptSync(passphrase.normalize("NFC"), Buffer.from(salt, "base64"), KEY_BYTES, { N: n, r, p, maxmem: 256 * n * r }));
}

/** Seals `entries` (file name → bytes) under the recovery key. `iv` is 12 random bytes. */
export function sealKeyBundle(entries: Readonly<Record<string, Uint8Array>>, recovery: RecoveryKey, iv: Uint8Array): Uint8Array {
  if (iv.length !== IV_BYTES) throw new Error(`an IV takes ${IV_BYTES} bytes`);
  const plain = JSON.stringify(Object.fromEntries(Object.entries(entries).map(([name, bytes]) => [name, Buffer.from(bytes).toString("base64")])));
  const cipher = createCipheriv("aes-256-gcm", recovery.key, iv);
  const header = JSON.stringify(recovery.header);
  cipher.setAAD(Buffer.from(header, "utf8"));
  const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const bundle = { format: 1, header: recovery.header, iv: Buffer.from(iv).toString("base64"), tag: cipher.getAuthTag().toString("base64"), data: data.toString("base64") };
  return new TextEncoder().encode(JSON.stringify(bundle));
}

/** The header of a bundle, to know whether to ask for the random key or a passphrase. */
export function bundleHeader(bytes: Uint8Array): RecoveryHeader {
  return BundleSchema.parse(JSON.parse(new TextDecoder().decode(bytes))).header;
}

/** Opens a bundle; `undefined` when the key is wrong or the bundle was changed. */
export function openKeyBundle(bytes: Uint8Array, key: Uint8Array): Record<string, Uint8Array> | undefined {
  const bundle = BundleSchema.parse(JSON.parse(new TextDecoder().decode(bytes)));
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(bundle.iv, "base64"));
    decipher.setAAD(Buffer.from(JSON.stringify(bundle.header), "utf8"));
    decipher.setAuthTag(Buffer.from(bundle.tag, "base64"));
    const plain = Buffer.concat([decipher.update(Buffer.from(bundle.data, "base64")), decipher.final()]).toString("utf8");
    const parsed = z.record(z.string(), z.string()).parse(JSON.parse(plain));
    return Object.fromEntries(Object.entries(parsed).map(([name, b64]) => [name, new Uint8Array(Buffer.from(b64, "base64"))]));
  } catch {
    return undefined;
  }
}
