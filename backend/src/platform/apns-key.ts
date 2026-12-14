import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { writeFileAtomic } from "../shared/json-file.js";

export const APNS_KEY_FILE = "key.p8";

async function signingKey(pem: string): Promise<CryptoKey> {
  const match = /^-----BEGIN PRIVATE KEY-----\s+([\s\w+/=]+)\s+-----END PRIVATE KEY-----$/.exec(pem.trim());
  if (!match?.[1]) throw new Error("apns_invalid_key");
  const der = Uint8Array.from(Buffer.from(match[1], "base64"));
  return crypto.subtle.importKey("pkcs8", der, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
}

export async function importApnsKey(directory: string, file: string): Promise<boolean> {
  try {
    const pem = await readFile(file, "utf8");
    await signingKey(pem);
    await writeFileAtomic(join(directory, APNS_KEY_FILE), pem);
    return true;
  } catch {
    return false;
  }
}

export async function loadApnsKey(directory: string): Promise<CryptoKey> {
  try {
    return await signingKey(await readFile(join(directory, APNS_KEY_FILE), "utf8"));
  } catch {
    throw new Error("apns_invalid_key");
  }
}
