// Cryptographic helpers for tokens, SHA-256 hashing, constant-time equality, and TLS certificate fingerprints.
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  hkdfSync,
  randomBytes as nodeRandomBytes,
  sign as signSignature,
  timingSafeEqual,
  verify as verifySignature,
  X509Certificate,
} from "node:crypto";

/** Computes lowercase hex SHA-256 of UTF-8 text. */
export function sha256Hex(input: string | Uint8Array): string {
  return createHash("sha256").update(input).digest("hex");
}

/** Returns `size` cryptographically strong random bytes. */
export function randomBytes(size: number): Uint8Array {
  return new Uint8Array(nodeRandomBytes(size));
}

/** A new time-ordered id (UUIDv7): rows, connections, the hub itself. */
export function newId(): string {
  return Bun.randomUUIDv7();
}

/** Generates a URL-safe base64 token with `bytes` bytes of entropy. */
export function randomToken(bytes: number): string {
  return nodeRandomBytes(bytes).toString("base64url");
}

/** Constant-time string comparison (UTF-8). Empty strings never match. */
export function constantTimeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length === 0 || bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

/** Computes the standard base64 SHA-256 of the certificate's DER-encoded SubjectPublicKeyInfo (SPKI), matching `ops/link.ts`. */
export function spkiFingerprint(rawDer: Uint8Array): string {
  const cert = new X509Certificate(rawDer);
  const spkiDer = cert.publicKey.export({ type: "spki", format: "der" });
  return createHash("sha256").update(spkiDer).digest("base64");
}

/** Normalizes a pinned SPKI base64 fingerprint (stripping an optional `sha256//` prefix). */
export function normalizeFingerprint(fingerprint: string): string {
  const trimmed = fingerprint.trim();
  return trimmed.startsWith("sha256//") ? trimmed.slice("sha256//".length) : trimmed;
}

/** Verifies a peer leaf certificate DER against an expected SPKI SHA-256 base64 fingerprint. */
export function matchesSpkiFingerprint(rawDer: Uint8Array, expectedFingerprint: string): boolean {
  const actual = spkiFingerprint(rawDer);
  return constantTimeEqual(actual, normalizeFingerprint(expectedFingerprint));
}

export const ED25519_SIG_BYTES = 64;

/** Decodes a `.sig` payload into raw 64-byte Ed25519 signature bytes (accepting raw 64 bytes, 128-char hex, or base64). */
export function decodeEd25519Signature(raw: Uint8Array): Uint8Array | undefined {
  if (raw.byteLength === ED25519_SIG_BYTES) return raw;
  const text = Buffer.from(raw).toString("utf8").trim();
  if (/^[0-9a-fA-F]{128}$/.test(text)) {
    return new Uint8Array(Buffer.from(text, "hex"));
  }
  const b64 = Buffer.from(text, "base64");
  if (b64.byteLength === ED25519_SIG_BYTES && b64.toString("base64").replace(/=+$/, "") === text.replace(/=+$/, "")) {
    return new Uint8Array(b64);
  }
  return undefined;
}

/** Verifies an Ed25519 detached signature over `payload` using a PEM-encoded SPKI public key. */
export function verifyEd25519Signature(payload: Uint8Array, signatureBytes: Uint8Array, publicKeyPem: string): boolean {
  const sig = decodeEd25519Signature(signatureBytes);
  if (sig === undefined) return false;
  try {
    const key = createPublicKey(publicKeyPem);
    return verifySignature(null, payload, key, sig);
  } catch {
    return false;
  }
}

/** Signs `payload` with a PEM-encoded PKCS#8 Ed25519 private key, returning raw 64-byte signature bytes. */
export function signEd25519(payload: Uint8Array, privateKeyPem: string): Uint8Array {
  const key = createPrivateKey(privateKeyPem);
  return new Uint8Array(signSignature(null, payload, key));
}

/** Generates a fresh Ed25519 key pair in SPKI / PKCS#8 PEM format (for release signing and tests). */
export function generateEd25519KeyPair(): { readonly publicKeyPem: string; readonly privateKeyPem: string } {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return {
    publicKeyPem: publicKey.export({ type: "spki", format: "pem" }).toString(),
    privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  };
}

export const AES_256_KEY_BYTES = 32;
const GCM_NONCE_BYTES = 12;
const GCM_TAG_BYTES = 16;

export interface SealedSecret {
  readonly ciphertext: Uint8Array;
  readonly nonce: Uint8Array;
}

/** Authenticated encryption at rest. The record id binds the ciphertext to its own row. */
export class SecretBox {
  readonly #key: Uint8Array;
  readonly #requestKey: ArrayBuffer;
  readonly #random: (size: number) => Uint8Array;

  constructor(key: Uint8Array, random: (size: number) => Uint8Array) {
    if (key.length !== AES_256_KEY_BYTES) throw new Error("invalid master key length");
    this.#key = Uint8Array.from(key);
    this.#requestKey = hkdfSync("sha256", key, "", "cove:secrets:request-fingerprint:v1", AES_256_KEY_BYTES);
    this.#random = random;
  }

  seal(id: string, plain: string): SealedSecret {
    const nonce = this.#random(GCM_NONCE_BYTES);
    const cipher = createCipheriv("aes-256-gcm", this.#key, nonce, { authTagLength: GCM_TAG_BYTES });
    cipher.setAAD(Buffer.from(id));
    const ciphertext = Buffer.concat([cipher.update(plain, "utf8"), cipher.final(), cipher.getAuthTag()]);
    return { ciphertext, nonce };
  }

  open(id: string, sealed: SealedSecret): string | undefined {
    const { ciphertext, nonce } = sealed;
    if (nonce.length !== GCM_NONCE_BYTES || ciphertext.length < GCM_TAG_BYTES) return undefined;
    const tagAt = ciphertext.length - GCM_TAG_BYTES;
    try {
      const decipher = createDecipheriv("aes-256-gcm", this.#key, nonce, { authTagLength: GCM_TAG_BYTES });
      decipher.setAAD(Buffer.from(id));
      decipher.setAuthTag(ciphertext.subarray(tagAt));
      return Buffer.concat([decipher.update(ciphertext.subarray(0, tagAt)), decipher.final()]).toString("utf8");
    } catch {
      return undefined;
    }
  }

  /** A separate, derived key prevents the request ledger being a test for guesses of a submitted secret. */
  requestFingerprint(purpose: string, canonical: string): Uint8Array {
    return createHmac("sha256", this.#requestKey).update(purpose).update("\0").update(canonical).digest();
  }
}
