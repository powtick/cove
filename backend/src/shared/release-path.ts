// Shared by the HTTP contract and the release store. Keep this module usable in the browser.
/** The platforms a release is built for, named as nodes report them (`platform`, `arch` in `NodeFacts`). */
export const DESKTOP_TARGET = "macos-arm64";
export const RELEASE_TARGETS = [DESKTOP_TARGET, "macos-x64", "linux-arm64", "linux-x64", "windows-x64"] as const;
export type ReleaseTarget = (typeof RELEASE_TARGETS)[number];

export const RELEASE_BINARY = "cove";
export const WINDOWS_BINARY = { installed: `${RELEASE_BINARY}.exe`, staged: `${RELEASE_BINARY}.new.exe` } as const;
const RAW_SUFFIX = ".sig";
export const SSH_SUFFIX = ".sshsig";

export const DESKTOP_ZIP = "Cove.zip";
export const DESKTOP_SIGNATURE = `${DESKTOP_ZIP}${SSH_SUFFIX}` as const;

export function isDesktopFile(file: string): file is typeof DESKTOP_ZIP | typeof DESKTOP_SIGNATURE {
  return file === DESKTOP_ZIP || file === DESKTOP_SIGNATURE;
}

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

export function releaseAsset(target: ReleaseTarget, file: keyof typeof assetSuffix): string {
  return `${RELEASE_BINARY}-${target}${assetSuffix[file]}`;
}

const VERSION = /^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

export function isReleaseVersion(version: string): boolean {
  return VERSION.test(version) && !version.includes("..");
}

/** The release target of a device, or `undefined` when releases are not built for it. */
export function releaseTarget(platform: string | undefined, arch: string): ReleaseTarget | undefined {
  const name = `${platform}-${arch}`;
  return RELEASE_TARGETS.find((t) => t === name);
}

export interface ReleaseFile {
  readonly version: string;
  readonly target: ReleaseTarget;
  readonly file: keyof typeof assetSuffix | typeof DESKTOP_ZIP | typeof DESKTOP_SIGNATURE;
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
  if (known === DESKTOP_TARGET && isDesktopFile(file)) return { version, target: known, file };
  if (file !== RELEASE_BINARY && file !== RELEASE_SIGNATURE && file !== RELEASE_SSH_SIGNATURE) return undefined;
  return { version, target: known, file };
}

/** Where a release file sits under the data directory's `releases/` (always `/`-separated, relative). */
export function releaseStorePath(f: ReleaseFile): string {
  return `${f.version}/${f.target}/${f.file}`;
}
