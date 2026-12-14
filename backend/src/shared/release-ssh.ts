// OpenSSH PROTOCOL.sshsig v1 and RFC 8709. The second signature uses the
// same Ed25519 key as cove.sig. ssh-keygen checks the file on stock macOS.
export const SSH_SIGNATURE_LIMIT = 512;
export const SSH_NAMESPACE = "cove-release";
const ALGORITHM = "ssh-ed25519";
const MAGIC = Buffer.from("SSHSIG");
const KEY_BYTES = 32;

function uint32(n: number) {
  const encoded = Buffer.alloc(4);
  encoded.writeUInt32BE(n);
  return encoded;
}

function field(value: string | Uint8Array) {
  const bytes = Buffer.from(value);
  return Buffer.concat([uint32(bytes.length), bytes]);
}

const fields = Buffer.concat([field(SSH_NAMESPACE), field(""), field("sha256")]);

export function sshReleaseMessage(sha256: Uint8Array) {
  return Buffer.concat([MAGIC, fields, field(sha256)]);
}

export function sshReleaseKey(spki: string) {
  const der = Buffer.from(spki, "base64");
  // RFC 8410 SubjectPublicKeyInfo for an Ed25519 public key, without parameters.
  if (der.length !== 44 || der.subarray(0, -KEY_BYTES).toString("hex") !== "302a300506032b6570032100") throw new Error("Invalid Ed25519 release key.");
  return Buffer.concat([field(ALGORITHM), field(der.subarray(-KEY_BYTES))]);
}

export function sshReleaseSignature(spki: string, signature: Uint8Array) {
  const signed = Buffer.concat([field(ALGORITHM), field(signature)]);
  const blob = Buffer.concat([MAGIC, uint32(1), field(sshReleaseKey(spki)), fields, field(signed)]);
  const body = blob.toString("base64").replace(/.{70}(?=.)/g, "$&\n");
  return `-----BEGIN SSH SIGNATURE-----\n${body}\n-----END SSH SIGNATURE-----\n`;
}
