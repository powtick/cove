// Hub release file storage, HTTP serving (`GET /releases/{version}/{os}-{arch}/cove`, `.sig` and `.sshsig`), Ed25519
// verification, and hub binary staging with atomic rollback (`bin/cove` / `bin/cove.prev`; docs/architecture/api.md
// §5.2, deployment.md “Install, upgrade and uninstall”).
import { chmod, copyFile, mkdir, open, readFile, rename, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";

import type { LatestClient } from "../../ops/index.js";
import { sha256Hex, verifyEd25519Signature } from "../../platform/crypto.js";
import { isMissingError } from "../../platform/fs.js";
import { isDesktopFile, parseReleaseUrlPath, RELEASE_BINARY, RELEASE_SIGNATURE, RELEASE_SSH_SIGNATURE, type ReleaseFile, type ReleaseTarget, releaseStorePath } from "../../shared/release.js";

/** Read-only release store interface backed by `<dataDir>/releases/` or an in-memory map in tests. */
export interface ReleaseStore {
  readonly clientRelease?: ((version: string) => LatestClient | undefined) | undefined;
  openDownload?(file: ReleaseFile, from?: number): Promise<ReadableStream<Uint8Array> | undefined>;
  /** Needed to go on with a broken download; undefined when the file is not here. */
  size?(file: ReleaseFile): Promise<number | undefined>;
  readFile(file: ReleaseFile): Promise<Uint8Array | undefined>;
}

/** Disk-backed release store under `<root>/<version>/<target>/{cove,cove.sig,cove.sshsig}`. */
export class FileReleaseStore implements ReleaseStore {
  readonly #root: string;

  constructor(
    root: string,
    readonly clientRelease?: (version: string) => LatestClient | undefined,
  ) {
    this.#root = root;
  }

  pathOf(file: ReleaseFile): string {
    return join(this.#root, releaseStorePath(file));
  }

  async openDownload(file: ReleaseFile, from = 0): Promise<ReadableStream<Uint8Array> | undefined> {
    const handle = await open(this.pathOf(file), "r").catch(() => undefined);
    return handle && Readable.toWeb(handle.createReadStream({ start: from }));
  }

  async size(file: ReleaseFile): Promise<number | undefined> {
    const found = await stat(this.pathOf(file)).catch(() => undefined);
    return found?.isFile() ? found.size : undefined;
  }

  async readFile(file: ReleaseFile): Promise<Uint8Array | undefined> {
    try {
      return await readFile(this.pathOf(file));
    } catch (error) {
      if (isMissingError(error) || (error instanceof Error && "code" in error && error.code === "EISDIR")) return undefined;
      throw error;
    }
  }

  /** Writes a release binary and its Ed25519 signatures into the store. */
  async writeRelease(version: string, target: ReleaseTarget, binary: Uint8Array, signature: Uint8Array, ssh?: Uint8Array): Promise<void> {
    const binPath = this.pathOf({ version, target, file: RELEASE_BINARY });
    const sigPath = this.pathOf({ version, target, file: RELEASE_SIGNATURE });
    await mkdir(dirname(binPath), { recursive: true });
    await writeFileSynced(binPath, binary, 0o644);
    await writeFileSynced(sigPath, signature, 0o644);
    if (ssh) await writeFileSynced(this.pathOf({ version, target, file: RELEASE_SSH_SIGNATURE }), ssh, 0o644);
  }
}

export type VerifiedRelease = { readonly ok: true; readonly binary: Uint8Array; readonly sha256: string } | { readonly ok: false; readonly error: "release_unavailable" | "signature_invalid" };

/** Reads a release binary and `.sig`, verifies the Ed25519 signature against `publicKeyPem`, and returns its SHA-256. */
export async function verifyStoredRelease(store: ReleaseStore, version: string, target: ReleaseTarget, publicKeyPem: string): Promise<VerifiedRelease> {
  const [binary, signature] = await Promise.all([store.readFile({ version, target, file: RELEASE_BINARY }), store.readFile({ version, target, file: RELEASE_SIGNATURE })]);
  if (binary === undefined || signature === undefined) return { ok: false, error: "release_unavailable" };
  if (!verifyEd25519Signature(binary, signature, publicKeyPem)) return { ok: false, error: "signature_invalid" };
  return { ok: true, binary, sha256: sha256Hex(binary) };
}

/** Where a client goes on after a broken download. Any other range is ignored, which HTTP allows. */
function resumeAt(range: string | null | undefined): number {
  return Number(/^bytes=(\d{1,15})-$/.exec(range ?? "")?.[1] ?? 0);
}

/**
 * Streams the verified store's public release files without buffering a copy per downloading node. `range` is the
 * request's header: a published file never changes, so the rest of it fits what a client already has.
 */
export async function serveRelease(store: ReleaseStore, pathname: string, range?: string | null): Promise<Response> {
  const file = parseReleaseUrlPath(pathname);
  if (file && (!isDesktopFile(file.file) || store.clientRelease?.(file.version)?.desktop)) {
    const from = resumeAt(range);
    const size = from > 0 ? await store.size?.(file) : undefined;
    if (size !== undefined) {
      if (from >= size) return new Response(null, { status: 416, headers: { "content-range": `bytes */${size}` } });
      const rest = await store.openDownload?.(file, from);
      if (rest) return new Response(rest, { status: 206, headers: { "content-type": "application/octet-stream", "content-range": `bytes ${from}-${size - 1}/${size}` } });
    }
    const body = store.openDownload ? await store.openDownload(file) : await store.readFile(file);
    if (body) return new Response(body instanceof Uint8Array ? Uint8Array.from(body) : body, { headers: { "content-type": "application/octet-stream" } });
  }
  return new Response(null, { status: 404 });
}

export interface HubUpgradeOptions {
  readonly version: string;
  readonly target: ReleaseTarget;
  readonly store: ReleaseStore;
  readonly publicKeyPem: string;
  readonly binPath: string;
  /** Startup probe for the staged/swapped binary; failing triggers immediate atomic rollback to `.prev`. */
  readonly probeBinary: (binPath: string, expectedVersion: string) => Promise<{ readonly ok: boolean; readonly error?: string }>;
  /** Called only after verification, atomic swap, and post-swap probe succeed. */
  readonly onRestart?: () => Promise<void>;
}

export type HubUpgradeResult = { readonly ok: true; readonly sha256: string } | { readonly ok: false; readonly error: string };

/**
 * Stages a hub self-upgrade into `bin/cove` (with `bin/cove.prev` backup):
 * 1. Verifies Ed25519 signature before touching the running binary;
 * 2. Writes `bin/cove.new` (0755) and runs preflight probe;
 * 3. Backs up current `bin/cove` to `bin/cove.prev` and atomically swaps `.new` into `bin/cove`;
 * 4. Runs post-swap probe — on failure, atomically rolls back `.prev` to `bin/cove`!
 */
export async function stageHubUpgrade(options: HubUpgradeOptions): Promise<HubUpgradeResult> {
  const verified = await verifyStoredRelease(options.store, options.version, options.target, options.publicKeyPem);
  if (!verified.ok) return verified;

  const stagedPath = `${options.binPath}.new`;
  const prevPath = `${options.binPath}.prev`;
  await mkdir(dirname(options.binPath), { recursive: true });
  await writeFileSynced(stagedPath, verified.binary, 0o755);

  const preflight = await options.probeBinary(stagedPath, options.version);
  if (!preflight.ok) {
    await rm(stagedPath, { force: true }).catch(() => undefined);
    return { ok: false, error: preflight.error ?? "rollback_start_failed" };
  }

  const hadExisting = await stat(options.binPath)
    .then((s) => s.isFile())
    .catch(() => false);
  if (hadExisting) {
    await copyFile(options.binPath, prevPath);
    await chmod(prevPath, 0o755);
  }
  await rename(stagedPath, options.binPath);

  const postSwap = await options.probeBinary(options.binPath, options.version);
  if (!postSwap.ok) {
    await rollbackHubBinary(options.binPath, prevPath, hadExisting);
    return { ok: false, error: postSwap.error ?? "rollback_start_failed" };
  }

  if (options.onRestart !== undefined) {
    try {
      await options.onRestart();
    } catch {
      await rollbackHubBinary(options.binPath, prevPath, hadExisting);
      return { ok: false, error: "rollback_start_failed" };
    }
  }
  return { ok: true, sha256: verified.sha256 };
}

/** Restores `bin/cove.prev` back over `bin/cove` (or removes `bin/cove` if no prior binary existed). */
export async function rollbackHubBinary(binPath: string, prevPath: string = `${binPath}.prev`, hadExisting: boolean = true): Promise<void> {
  if (hadExisting) {
    await rename(prevPath, binPath).catch(() => undefined);
  } else {
    await rm(binPath, { force: true }).catch(() => undefined);
  }
}

async function writeFileSynced(path: string, bytes: Uint8Array, mode: number): Promise<void> {
  const fh = await open(path, "w", mode);
  try {
    await fh.writeFile(bytes);
    await fh.sync();
  } finally {
    await fh.close();
  }
  await chmod(path, mode);
}
