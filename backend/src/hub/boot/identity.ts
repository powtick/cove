// The hub's identity in its data directory, made on the first start and read on every start after: its id, its
// key and self-signed certificate (`openssl`, run with an argument list), and the master key. The key never changes
// afterwards: clients and nodes pinned its public key (docs/architecture/deployment.md “Networking and TLS”).
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";

import { AES_256_KEY_BYTES } from "../../platform/crypto.js";
import type { CommandRunner } from "../../platform/process.js";
import { writeFileAtomic } from "../../shared/json-file.js";
import type { RecoveryKeyFile } from "../admin/setup.js";
import type { HubPaths } from "./layout.js";

/** A self-signed certificate does not need to expire: trust comes from the pinned key, not from a CA. */
const CERT_DAYS = "36500";
const SECRET_MODE = 0o600;
const DIR_MODE = 0o700;

export interface HubIdentityFiles {
  readonly id: string;
  /** PEM text. */
  readonly cert: string;
  readonly key: string;
  readonly masterKey: Uint8Array;
}

export interface IdentityDeps {
  readonly runner: CommandRunner;
  readonly newId: () => string;
  readonly randomBytes: (count: number) => Uint8Array;
  readonly openssl?: string;
}

export class IdentityError extends Error {}

/** Reads the identity, making what is missing first. */
export async function ensureIdentity(paths: HubPaths, deps: IdentityDeps): Promise<HubIdentityFiles> {
  await mkdir(paths.root, { recursive: true, mode: DIR_MODE });
  const id = (await readText(paths.hubId))?.trim() ?? (await writeNew(paths.hubId, `${deps.newId()}\n`, 0o644)).trim();
  const masterKey = (await readBytes(paths.masterKey)) ?? (await writeNew(paths.masterKey, deps.randomBytes(AES_256_KEY_BYTES), SECRET_MODE));
  if (masterKey.length !== AES_256_KEY_BYTES) throw new IdentityError("invalid master.key length");
  const madeKey = (await readText(paths.key)) === undefined;
  if (madeKey) await makeKey(paths, deps);
  // A certificate is made from the key: a lost one comes back with the same public key, so the same fingerprint.
  if (madeKey || (await readText(paths.cert)) === undefined) await makeCertificate(paths, deps);
  const cert = await readText(paths.cert);
  const key = await readText(paths.key);
  if (cert === undefined || key === undefined) throw new IdentityError(`${paths.cert} or ${paths.key} vanished after it was made`);
  return { id, cert, key, masterKey };
}

/** Recovery material is private and is put in place whole, just like the other identity files. */
export function recoveryKeyFile(path: string): RecoveryKeyFile {
  return {
    read: () => readBytes(path),
    write: (bytes) => writeFileAtomic(path, bytes),
  };
}

/** Runs `openssl` (LibreSSL on macOS and OpenSSL 3 both take these arguments). */
async function openssl(deps: IdentityDeps, args: readonly string[]): Promise<void> {
  const result = await deps.runner.exec(deps.openssl ?? "openssl", args);
  if (result.notFound === true) throw new IdentityError("openssl was not found; the hub needs it once to make its certificate");
  if (result.exitCode !== 0) throw new IdentityError(`openssl ${args[0]} failed: ${result.stderr.trim()}`);
}

/** An EC P-256 key, put in place whole. */
async function makeKey(paths: HubPaths, deps: IdentityDeps): Promise<void> {
  const tmp = `${paths.key}.new`;
  await openssl(deps, ["ecparam", "-name", "prime256v1", "-genkey", "-noout", "-out", tmp]);
  await chmod(tmp, SECRET_MODE);
  await rename(tmp, paths.key);
}

async function makeCertificate(paths: HubPaths, deps: IdentityDeps): Promise<void> {
  const tmp = `${paths.cert}.new`;
  await openssl(deps, ["req", "-new", "-x509", "-key", paths.key, "-out", tmp, "-days", CERT_DAYS, "-subj", "/CN=cove-hub", "-sha256"]);
  await rename(tmp, paths.cert);
}

async function readText(path: string): Promise<string | undefined> {
  return (await readBytes(path))?.toString("utf8");
}

async function readBytes(path: string): Promise<Buffer | undefined> {
  try {
    return await readFile(path);
  } catch (error) {
    if (typeof error === "object" && error !== null && Reflect.get(error, "code") === "ENOENT") return undefined;
    throw error;
  }
}

/** Writes a file that must not be there yet (`wx`): two hubs starting on one directory do not both make it. */
async function writeNew<T extends string | Uint8Array>(path: string, content: T, mode: number): Promise<T> {
  await writeFile(path, content, { mode, flag: "wx" });
  return content;
}
