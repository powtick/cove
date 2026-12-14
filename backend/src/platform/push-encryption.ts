import { createCipheriv, createPrivateKey, createPublicKey, diffieHellman, hkdfSync } from "node:crypto";
import type { PushBody, PushLocation, PushMessage } from "../shared/schemas/push.js";
import { AES_256_KEY_BYTES, sha256Hex } from "./crypto.js";

// RFC 8410 DER headers for X25519 raw 32-byte strings.
const PKCS8 = Buffer.from("302e020100300506032b656e04220420", "hex");
const SPKI = Buffer.from("302a300506032b656e032100", "hex");
const INFO = "cove.push.v1";
const X25519_BYTES = 32;

export function pushId({ domain, session, request, occurrence }: PushLocation): string {
  return sha256Hex(JSON.stringify([domain, session, request, occurrence]));
}

function privateKey(bytes: Uint8Array) {
  return createPrivateKey({ key: Buffer.concat([PKCS8, bytes]), type: "pkcs8", format: "der" });
}

function publicKey(bytes: Uint8Array) {
  return createPublicKey({ key: Buffer.concat([SPKI, bytes]), type: "spki", format: "der" });
}

/** Deriving once at registration also rejects low-order public keys that cannot yield a shared secret. */
export function validPushKey(raw: Uint8Array): boolean {
  if (raw.length !== X25519_BYTES) return false;
  try {
    diffieHellman({ privateKey: privateKey(Buffer.alloc(X25519_BYTES, 1)), publicKey: publicKey(raw) });
    return true;
  } catch {
    return false;
  }
}

export function sealPush(message: PushMessage, body: PushBody, recipient: Uint8Array, random: (size: number) => Uint8Array): NonNullable<PushMessage["sealed"]> {
  const ephemeral = privateKey(random(X25519_BYTES));
  const shared = diffieHellman({ privateKey: ephemeral, publicKey: publicKey(recipient) });
  const salt = Buffer.from(random(32));
  const nonce = Buffer.from(random(12));
  const key = hkdfSync("sha256", shared, salt, INFO, AES_256_KEY_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(Buffer.from(JSON.stringify([message.id, message.kind, message.action, message.key_id, message.previous_id ?? null])));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(body), "utf8"), cipher.final(), cipher.getAuthTag()]);
  return {
    ephemeral_key: createPublicKey(ephemeral).export({ format: "der", type: "spki" }).subarray(-X25519_BYTES).toString("base64"),
    salt: salt.toString("base64"),
    nonce: nonce.toString("base64"),
    ciphertext: ciphertext.toString("base64"),
  };
}
