// Where release binaries live on the hub (docs/architecture/api.md §5.2 `GET /releases/{version}/{os}-{arch}/cove`):
// the install script and node upgrades fetch them; the hub serves them from `releases/` in its data directory. Each
// binary has raw (.sig) and OpenSSH (.sshsig) Ed25519 signatures. Pure.

export { DEFAULT_PORT, RELEASE_API, RELEASE_CHECK_WAIT_MS, RELEASE_REPOSITORY, RELEASE_TOKEN_MAX_BYTES, SECOND_MS } from "./constants.js";
export * from "./release-path.js";
export { SSH_NAMESPACE, sshReleaseKey, sshReleaseMessage, sshReleaseSignature } from "./release-ssh.js";
export { compareVersions } from "./version.js";

/** Translate Node's OS names into the platform names reported by devices. */
export function releasePlatform(platform: NodeJS.Platform): "macos" | "windows" | "linux" | undefined {
  if (platform === "darwin") return "macos";
  if (platform === "win32") return "windows";
  if (platform === "linux") return "linux";
  return undefined;
}
