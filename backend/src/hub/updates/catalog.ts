// Local imports and automatic downloads share this catalog. Publish only complete, verified platform directories.
import { mkdir, mkdtemp, readdir, rename, rm } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { ED25519_SIG_BYTES, sha256Hex, verifyEd25519Signature } from "../../platform/crypto.js";
import { isMissingError } from "../../platform/fs.js";
import { RELEASE_CACHE_KEEP } from "../../shared/constants.js";
import { isReleaseVersion, RELEASE_BINARY, RELEASE_SIGNATURE, RELEASE_SSH_SIGNATURE, RELEASE_TARGETS, type ReleaseTarget } from "../../shared/release.js";
import { SSH_SIGNATURE_LIMIT, sshReleaseMessage, sshReleaseSignature } from "../../shared/release-ssh.js";
import { compareVersions, olderThan } from "../../shared/version.js";
import { FileReleaseStore, type ReleaseStore } from "./releases.js";

// The release format has one canonical armor and the last field is the
// 64-byte signature. Reconstructing the envelope also checks the signer,
// namespace and hash algorithm before making a sidecar available to nodes.
function verifySsh(bytes: Uint8Array, sidecar: Uint8Array, key: string) {
  if (sidecar.length > SSH_SIGNATURE_LIMIT) return false;
  const text = Buffer.from(sidecar).toString("utf8");
  const blob = Buffer.from(text.split("\n").slice(1, -2).join(""), "base64");
  const signature = blob.subarray(-ED25519_SIG_BYTES);
  const spki = key.replace(/-----[^-]+-----|\s/g, "");
  const message = sshReleaseMessage(Buffer.from(sha256Hex(bytes), "hex"));
  return verifyEd25519Signature(message, signature, key) && sshReleaseSignature(spki, signature) === text;
}

async function directoryEntries(path: string) {
  try {
    return await readdir(path, { withFileTypes: true });
  } catch (error) {
    if (isMissingError(error)) return [];
    throw error;
  }
}

export class ReleaseCatalog {
  readonly store: FileReleaseStore;
  #importing: Promise<unknown> = Promise.resolve();
  #latest: string | undefined;
  constructor(
    private readonly root: string,
    private readonly publicKey: string | undefined,
    private readonly hubTarget: ReleaseTarget | undefined,
    private readonly current?: string,
  ) {
    this.store = new FileReleaseStore(root);
  }

  async load(): Promise<void> {
    await mkdir(this.root, { recursive: true });
    const entries = await readdir(this.root, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory() && entry.name.startsWith(".import-")) await rm(join(this.root, entry.name), { recursive: true, force: true });
    }
    const versions = entries
      .filter((d) => d.isDirectory() && isReleaseVersion(d.name))
      .map((d) => d.name)
      .sort((a, b) => compareVersions(b, a));
    // Pin the running build so a long interval between upgrades never breaks node installation.
    const keep = new Set(versions.slice(0, RELEASE_CACHE_KEEP));
    if (this.current && versions.includes(this.current) && !keep.has(this.current)) {
      const last = versions[RELEASE_CACHE_KEEP - 1];
      if (last) keep.delete(last);
      keep.add(this.current);
    }
    for (const version of versions) {
      if (!keep.has(version)) await rm(join(this.root, version), { recursive: true, force: true });
    }
    if (!this.hubTarget) return;
    for (const version of keep) {
      if (await this.has(version, this.hubTarget)) {
        this.#latest = version;
        return;
      }
    }
    this.#latest = undefined;
  }

  async has(version: string, target: ReleaseTarget, requireSsh = false) {
    const names = (await directoryEntries(join(this.root, version, target))).filter((e) => e.isFile()).map((e) => e.name);
    return names.includes(RELEASE_BINARY) && names.includes(RELEASE_SIGNATURE) && (!requireSsh || names.includes(RELEASE_SSH_SIGNATURE));
  }

  available(current: string) {
    return this.#latest && olderThan(current, this.#latest) ? { version: this.#latest } : undefined;
  }

  /** A version directory contains one or more supported targets. A published binary of that version is immutable. */
  async importBundle(directory: string): Promise<string | undefined> {
    const path = resolve(directory);
    const version = basename(path);
    if (!isReleaseVersion(version) || !this.publicKey) return undefined;
    const targets = (await directoryEntries(path)).filter((e) => e.isDirectory()).map((e) => e.name);
    const supplied = RELEASE_TARGETS.filter((t) => targets.includes(t));
    return this.importRelease(version, supplied, new FileReleaseStore(dirname(path)));
  }

  importRelease(version: string, supplied: readonly ReleaseTarget[], source: ReleaseStore): Promise<string | undefined> {
    const imported = this.#importing.then(() => this.#import(version, supplied, source));
    this.#importing = imported.catch(() => undefined);
    return imported;
  }

  async #import(version: string, supplied: readonly ReleaseTarget[], source: ReleaseStore): Promise<string | undefined> {
    if (!supplied.length || !isReleaseVersion(version) || !this.publicKey) return undefined;
    const temp = await mkdtemp(join(this.root, ".import-"));
    try {
      const staged = new FileReleaseStore(temp);
      for (const target of supplied) {
        const file = { version, target, file: RELEASE_BINARY } as const;
        const signature = await source.readFile({ ...file, file: RELEASE_SIGNATURE });
        const bytes = await source.readFile(file);
        if (!bytes || !signature || !verifyEd25519Signature(bytes, signature, this.publicKey)) return undefined;
        const existing = await this.store.readFile(file);
        if (existing && !Buffer.from(bytes).equals(existing)) return undefined;
        const ssh = await source.readFile({ ...file, file: RELEASE_SSH_SIGNATURE });
        if (ssh && !verifySsh(bytes, ssh, this.publicKey)) return undefined;
        await staged.writeRelease(version, target, bytes, signature, ssh);
      }
      await this.#publish(temp, version, supplied);
      await this.load();
      return version;
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  }
  async #publish(temp: string, version: string, supplied: readonly (typeof RELEASE_TARGETS)[number][]) {
    const destination = join(this.root, version);
    try {
      await rename(join(temp, version), destination);
    } catch (error) {
      if (!(error instanceof Error && "code" in error && (error.code === "ENOTEMPTY" || error.code === "EEXIST"))) throw error;
      const staged = new FileReleaseStore(temp);
      for (const target of supplied) {
        if (!(await this.has(version, target))) {
          await rename(join(temp, version, target), join(destination, target));
          continue;
        }
        // An upgrade can start with a cached binary and only the raw signature.
        const file = { version, target, file: RELEASE_SSH_SIGNATURE } as const;
        if ((await staged.readFile(file)) && !(await this.store.readFile(file))) await rename(staged.pathOf(file), this.store.pathOf(file));
      }
    }
  }
}
