// Local imports and automatic downloads share this catalog. Publish only complete, verified platform directories.
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { type FileHandle, lstat, mkdir, mkdtemp, open, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import type { LatestClient } from "../../ops/index.js";
import { ED25519_SIG_BYTES, sha256Hex, verifyEd25519Signature } from "../../platform/crypto.js";
import { isMissingError } from "../../platform/fs.js";
import { RELEASE_CACHE_KEEP, RELEASE_MAX_BYTES } from "../../shared/constants.js";
import {
  DESKTOP_SIGNATURE,
  DESKTOP_TARGET,
  DESKTOP_ZIP,
  isNumericVersion,
  isReleaseVersion,
  RELEASE_BINARY,
  RELEASE_SIGNATURE,
  RELEASE_SSH_SIGNATURE,
  RELEASE_TARGETS,
  type ReleaseTarget,
} from "../../shared/release.js";
import { SSH_SIGNATURE_LIMIT, sshReleaseMessage, sshReleaseSignature } from "../../shared/release-ssh.js";
import { compareVersions, olderThan } from "../../shared/version.js";
import { FileReleaseStore, type ReleaseStore } from "./releases.js";
import type { RemoteRelease } from "./source.js";

// The release format has one canonical armor and the last field is the
// 64-byte signature. Reconstructing the envelope also checks the signer,
// namespace and hash algorithm before making a sidecar available to nodes.
function verifySsh(sha256: string, sidecar: Uint8Array, key: string) {
  if (sidecar.length > SSH_SIGNATURE_LIMIT) return false;
  const text = Buffer.from(sidecar).toString("utf8");
  const blob = Buffer.from(text.split("\n").slice(1, -2).join(""), "base64");
  const signature = blob.subarray(-ED25519_SIG_BYTES);
  const spki = key.replace(/-----[^-]+-----|\s/g, "");
  const message = sshReleaseMessage(Buffer.from(sha256, "hex"));
  return verifyEd25519Signature(message, signature, key) && sshReleaseSignature(spki, signature) === text;
}

type Desktop = NonNullable<LatestClient["desktop"]>;

type Zip = { body: AsyncIterable<Uint8Array>; size: number; signature: Uint8Array };

async function verifyZip(version: string, { body, size, signature }: Zip, key: string, output?: FileHandle): Promise<Desktop> {
  const hash = createHash("sha256");
  let received = 0;
  for await (const bytes of body) {
    received += bytes.length;
    if (received > size || received > RELEASE_MAX_BYTES) throw new Error("Oversized desktop release");
    hash.update(bytes);
    if (output) await output.writeFile(bytes);
  }
  const sha256 = hash.digest("hex");
  if (!received || received !== size || !verifySsh(sha256, signature, key)) throw new Error("Invalid desktop release");
  return { version, target: DESKTOP_TARGET, size, sha256 };
}

async function directoryEntries(path: string) {
  try {
    return await readdir(path, { withFileTypes: true });
  } catch (error) {
    if (isMissingError(error)) return [];
    throw error;
  }
}

async function publishTarget(source: string, dir: string, target: ReleaseTarget) {
  // A Mac client can precede the first Mac node. Preserve its cached ZIP and publish the binary last.
  if (target !== DESKTOP_TARGET || !(await directoryEntries(dir)).length) return rename(source, dir);
  for (const name of [RELEASE_SIGNATURE, RELEASE_SSH_SIGNATURE, RELEASE_BINARY]) {
    if (name !== RELEASE_SSH_SIGNATURE || (await readdir(source)).includes(name)) await rename(join(source, name), join(dir, name));
  }
}

export class ReleaseCatalog {
  readonly store: FileReleaseStore;
  #importing: Promise<unknown> = Promise.resolve();
  #latest: string | undefined;
  readonly #desktops = new Map<string, Desktop>();
  constructor(
    private readonly root: string,
    private readonly publicKey: string | undefined,
    private readonly hubTarget: ReleaseTarget | undefined,
    private readonly current?: string,
    private readonly onInvalidDesktop?: (version: string) => void,
  ) {
    this.store = new FileReleaseStore(root, (version) => this.clientRelease(version));
  }

  async load(): Promise<void> {
    await mkdir(this.root, { recursive: true });
    const entries = await readdir(this.root, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory() && entry.name.startsWith(".import-")) await rm(join(this.root, entry.name), { recursive: true, force: true });
    }
    this.#desktops.clear();
    const keep = await this.#refresh();
    if (!this.publicKey) return;
    for (const version of keep) {
      if (!isNumericVersion(version)) continue;
      const dir = join(this.root, version, DESKTOP_TARGET);
      const zip = join(dir, DESKTOP_ZIP);
      const ssh = join(dir, DESKTOP_SIGNATURE);
      try {
        const file = await lstat(zip);
        const sidecar = await lstat(ssh);
        if (!file.isFile() || !sidecar.isFile() || sidecar.size > SSH_SIGNATURE_LIMIT) throw new Error("Invalid desktop cache");
        this.#desktops.set(version, await verifyZip(version, { body: createReadStream(zip), size: file.size, signature: await readFile(ssh) }, this.publicKey));
      } catch (error) {
        // A bad optional archive must never prevent the hub from starting. A later pull can replace it.
        if (!isMissingError(error)) this.onInvalidDesktop?.(version);
      }
    }
  }

  clientRelease(version: string): LatestClient | undefined {
    if (!this.publicKey) return undefined;
    const desktop = this.#desktops.get(version);
    return { ios: { version }, ...(desktop && { desktop }) };
  }

  async #refresh() {
    const entries = await readdir(this.root, { withFileTypes: true });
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
      if (keep.has(version)) continue;
      this.#desktops.delete(version);
      await rm(join(this.root, version), { recursive: true, force: true });
    }
    let latest: string | undefined;
    for (const version of keep) {
      if (this.hubTarget && (await this.has(version, this.hubTarget))) {
        latest = version;
        break;
      }
    }
    this.#latest = latest;
    return keep;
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
    return this.#enqueue(() => this.#import(version, supplied, source));
  }

  async importDesktop(version: string, download: NonNullable<RemoteRelease["desktop"]>): Promise<void> {
    // Network reads and verification use a private temporary directory. Only publication shares the binary queue.
    if (!this.publicKey || !isNumericVersion(version) || this.#desktops.has(version)) return;
    const temp = await mkdtemp(join(this.root, ".import-"));
    try {
      const zip = join(temp, DESKTOP_ZIP);
      const ssh = join(temp, DESKTOP_SIGNATURE);
      const output = await open(zip, "wx");
      let desktop: Desktop;
      try {
        const asset = await download();
        desktop = await verifyZip(version, asset, this.publicKey, output);
        await writeFile(ssh, asset.signature, { flag: "wx" });
      } finally {
        await output.close();
      }
      await this.#enqueue(async () => {
        if (this.#desktops.has(version)) return;
        const dir = join(this.root, version, DESKTOP_TARGET);
        await mkdir(dir, { recursive: true });
        await rename(zip, join(dir, DESKTOP_ZIP));
        await rename(ssh, join(dir, DESKTOP_SIGNATURE));
        if ((await this.#refresh()).has(version)) this.#desktops.set(version, desktop);
      });
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  }

  #enqueue<T>(work: () => Promise<T>): Promise<T> {
    const imported = this.#importing.then(work);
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
        if (ssh && !verifySsh(sha256Hex(bytes), ssh, this.publicKey)) return undefined;
        await staged.writeRelease(version, target, bytes, signature, ssh);
      }
      await this.#publish(temp, version, supplied);
      await this.#refresh();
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
          await publishTarget(join(temp, version, target), join(destination, target), target);
          continue;
        }
        // An upgrade can start with a cached binary and only the raw signature.
        const file = { version, target, file: RELEASE_SSH_SIGNATURE } as const;
        if ((await staged.readFile(file)) && !(await this.store.readFile(file))) await rename(staged.pathOf(file), this.store.pathOf(file));
      }
    }
  }
}
