import { describe, expect, test } from "bun:test";

import { bundleHeader, deriveKey, openKeyBundle, passphraseRecoveryKey, randomRecoveryKey, sealKeyBundle } from "../../../src/hub/backup/key-bundle.js";

const entries = { "master.key": new Uint8Array([1, 2, 3]), "tls/key.pem": new TextEncoder().encode("-----BEGIN PRIVATE KEY-----") };
const iv = new Uint8Array(12).fill(9);
const CHEAP = { n: 1024, r: 8, p: 1 };

describe("key bundle", () => {
  test("a random recovery key opens what it sealed, another key does not", () => {
    const recovery = randomRecoveryKey(new Uint8Array(32).fill(7));
    const sealed = sealKeyBundle(entries, recovery, iv);
    expect(bundleHeader(sealed)).toEqual({ method: "random" });
    expect(openKeyBundle(sealed, recovery.key)).toEqual(entries);
    expect(openKeyBundle(sealed, new Uint8Array(32).fill(8))).toBeUndefined();
  });

  test("a passphrase: the header carries the scrypt parameters, so the passphrase alone opens it", () => {
    const recovery = passphraseRecoveryKey("correct horse battery staple", new Uint8Array(16).fill(3), CHEAP);
    const sealed = sealKeyBundle(entries, recovery, iv);
    const header = bundleHeader(sealed);
    if (header.method !== "passphrase") throw new Error("expected a passphrase header");
    expect(header.kdf).toMatchObject({ name: "scrypt", n: 1024 });
    expect(openKeyBundle(sealed, deriveKey("correct horse battery staple", header))).toEqual(entries);
    expect(openKeyBundle(sealed, deriveKey("wrong horse battery staple", header))).toBeUndefined();
  });

  test("a changed header does not open, even with the right key", () => {
    const recovery = passphraseRecoveryKey("correct horse battery staple", new Uint8Array(16).fill(3), CHEAP);
    const text = new TextDecoder().decode(sealKeyBundle(entries, recovery, iv));
    const tampered = new TextEncoder().encode(text.replace('"n":1024', '"n":2048'));
    expect(openKeyBundle(tampered, recovery.key)).toBeUndefined();
  });
});
