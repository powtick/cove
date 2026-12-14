// Self-signed TLS certificate generation and SPKI SHA-256 fingerprint for the development mock hub.
// Uses system `openssl` with an argument array (no shell interpolation), mirroring `cove hub setup`.
import { createHash, X509Certificate } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface TlsMaterial {
  readonly certPem: string;
  readonly keyPem: string;
  /** SHA-256 of the SubjectPublicKeyInfo (SPKI) DER bytes, standard base64 (the connect link's `fp`). */
  readonly fingerprint: string;
  /** Base64 SHA-256 of SPKI DER bytes, for `curl --pinnedpubkey 'sha256//<base64>'`. */
  readonly pinnedPubKey: string;
  /** Removes ephemeral temp directory when no persistent `certDir` was given. */
  cleanup(): void;
}

/** Computes SPKI SHA-256 fingerprints from a PEM certificate. */
export function spkiFingerprints(certPem: string): { fingerprint: string; pinnedPubKey: string } {
  const spki = new X509Certificate(certPem).publicKey.export({ type: "spki", format: "der" });
  const digest = createHash("sha256").update(spki).digest();
  return {
    fingerprint: digest.toString("base64"),
    pinnedPubKey: `sha256//${digest.toString("base64")}`,
  };
}

/**
 * Loads an existing cert/key pair from `certDir`, or generates a new self-signed EC P-256 certificate
 * valid for `127.0.0.1` and `localhost` (plus optional extra SAN entries).
 */
export function ensureSelfSignedTls(options: { readonly certDir?: string; readonly extraHosts?: readonly string[] } = {}): TlsMaterial {
  const ephemeral = options.certDir === undefined;
  const dir = options.certDir ?? mkdtempSync(join(tmpdir(), "cove-mock-tls-"));
  if (!ephemeral) mkdirSync(dir, { recursive: true });

  const certPath = join(dir, "hub.crt");
  const keyPath = join(dir, "hub.key");

  if (!existsSync(certPath) || !existsSync(keyPath)) {
    const sans = new Set(["IP:127.0.0.1", "IP:::1", "DNS:localhost"]);
    for (const host of options.extraHosts ?? []) {
      const trimmed = host.trim();
      if (!trimmed) continue;
      if (/^\d+\.\d+\.\d+\.\d+$/.test(trimmed) || trimmed.includes(":")) sans.add(`IP:${trimmed}`);
      else sans.add(`DNS:${trimmed}`);
    }
    const proc = Bun.spawnSync(
      [
        "openssl",
        "req",
        "-x509",
        "-newkey",
        "ec",
        "-pkeyopt",
        "ec_paramgen_curve:prime256v1",
        "-nodes",
        "-keyout",
        keyPath,
        "-out",
        certPath,
        "-days",
        "30",
        "-subj",
        "/CN=cove-mock-hub",
        "-addext",
        `subjectAltName=${[...sans].join(",")}`,
      ],
      { stdout: "pipe", stderr: "pipe" },
    );
    if (proc.exitCode !== 0) {
      if (ephemeral) rmSync(dir, { recursive: true, force: true });
      throw new Error(`openssl failed (${proc.exitCode}): ${new TextDecoder().decode(proc.stderr).trim()}`);
    }
  }

  const certPem = readFileSync(certPath, "utf8");
  const keyPem = readFileSync(keyPath, "utf8");
  const { fingerprint, pinnedPubKey } = spkiFingerprints(certPem);
  return {
    certPem,
    keyPem,
    fingerprint,
    pinnedPubKey,
    cleanup() {
      if (ephemeral) rmSync(dir, { recursive: true, force: true });
    },
  };
}
