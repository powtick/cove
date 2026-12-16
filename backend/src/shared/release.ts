// Where release binaries live on the hub (docs/architecture/api.md §5.2 `GET /releases/{version}/{os}-{arch}/cove`):
// the install script and node upgrades fetch them; the hub serves them from `releases/` in its data directory. Each
// binary has raw (.sig) and OpenSSH (.sshsig) Ed25519 signatures. Pure.

export { DEFAULT_PORT, RELEASE_API, RELEASE_CHECK_WAIT_MS, RELEASE_REPOSITORY, RELEASE_TOKEN_MAX_BYTES, SECOND_MS } from "./constants.js";
export { SSH_NAMESPACE, sshReleaseKey, sshReleaseMessage, sshReleaseSignature } from "./release-ssh.js";
export { compareVersions } from "./version.js";

/** The platforms a release is built for, named as nodes report them (`platform`, `arch` in `NodeFacts`). */
export const RELEASE_TARGETS = ["macos-arm64", "macos-x64", "linux-arm64", "linux-x64"] as const;
export type ReleaseTarget = (typeof RELEASE_TARGETS)[number];

export const RELEASE_BINARY = "cove";
const RAW_SUFFIX = ".sig";
export const SSH_SUFFIX = ".sshsig";

export function desktopAsset(version: string): string {
  return `Cove-${version}-arm64.zip`;
}
export const RELEASE_SIGNATURE = `${RELEASE_BINARY}${RAW_SUFFIX}` as const;
export const RELEASE_SSH_SIGNATURE = `${RELEASE_BINARY}${SSH_SUFFIX}` as const;
const assetSuffix = { [RELEASE_BINARY]: "", [RELEASE_SIGNATURE]: RAW_SUFFIX, [RELEASE_SSH_SIGNATURE]: SSH_SUFFIX };

/** Stable tags and release assets use a smaller grammar than development builds. */
export function isNumericVersion(value: string): boolean {
  return /^\d+\.\d+\.\d+$/.test(value) && value.split(".").every((part) => Number.isSafeInteger(Number(part)));
}

export function releaseAsset(target: ReleaseTarget, file: ReleaseFile["file"]): string {
  return `${RELEASE_BINARY}-${target}${assetSuffix[file]}`;
}

const VERSION = /^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

export function isReleaseVersion(version: string): boolean {
  return VERSION.test(version) && !version.includes("..");
}

/** Translate Node's OS names into the platform names reported by devices. */
export function releasePlatform(platform: NodeJS.Platform): "macos" | "windows" | "linux" | undefined {
  if (platform === "darwin") return "macos";
  if (platform === "win32") return "windows";
  if (platform === "linux") return "linux";
  return undefined;
}

/** The release target of a device, or `undefined` when releases are not built for it. */
export function releaseTarget(platform: string | undefined, arch: string): ReleaseTarget | undefined {
  const name = `${platform}-${arch}`;
  return RELEASE_TARGETS.find((t) => t === name);
}

export interface ReleaseFile {
  readonly version: string;
  readonly target: ReleaseTarget;
  readonly file: typeof RELEASE_BINARY | typeof RELEASE_SIGNATURE | typeof RELEASE_SSH_SIGNATURE;
}

/** The URL path of a release file. */
export function releaseUrlPath(f: ReleaseFile): string {
  return `/releases/${f.version}/${f.target}/${f.file}`;
}

/** Reads a request path; `undefined` for anything that is not exactly a release file (no `..`, no other names). */
export function parseReleaseUrlPath(path: string): ReleaseFile | undefined {
  const parts = path.split("/");
  if (parts.length !== 5 || parts[0] !== "" || parts[1] !== "releases") return undefined;
  const [, , version = "", target = "", file = ""] = parts;
  const known = RELEASE_TARGETS.find((t) => t === target);
  if (!isReleaseVersion(version) || known === undefined) return undefined;
  if (file !== RELEASE_BINARY && file !== RELEASE_SIGNATURE && file !== RELEASE_SSH_SIGNATURE) return undefined;
  return { version, target: known, file };
}

/** Where a release file sits under the data directory's `releases/` (always `/`-separated, relative). */
export function releaseStorePath(f: ReleaseFile): string {
  return `${f.version}/${f.target}/${f.file}`;
}
