// PowerShell decodes native output using the console code page. Keep the whole piped script ASCII.
import body from "../../../../deploy/windows/install-node.ps1" with { type: "text" };
import {
  DEFAULT_COVE_BIN,
  INSTALL_CONNECT_TIMEOUT_S,
  INSTALL_DOWNLOAD_ATTEMPTS,
  INSTALL_LOW_SPEED_BYTES_PER_SECOND,
  INSTALL_LOW_SPEED_TIME_S,
  MIN_HC_VERSION,
  RELEASE_DOWNLOAD_MS,
  SECOND_MS,
} from "../../shared/constants.js";
import { RELEASE_BINARY, RELEASE_SSH_SIGNATURE, SSH_NAMESPACE, sshReleaseKey } from "../../shared/release.js";
import { type InstallScriptInput, validateInstallInput } from "./install.js";

function quote(text: string): string {
  return `'${text.replaceAll("'", "''")}'`;
}

export function windowsInstallScript(input: InstallScriptInput): string {
  validateInstallInput(input);
  const signer = input.releaseKey === undefined ? "" : `cove ssh-ed25519 ${sshReleaseKey(input.releaseKey).toString("base64")}`;
  return [
    "& {",
    `$version = ${quote(input.version)}`,
    `$fp = ${quote(input.fingerprint)}`,
    `$addresses = @(${input.addrs.map(quote).join(", ")})`,
    `$release = ${quote(`/releases/${input.version}/windows-x64`)}`,
    `$binaryName = ${quote(RELEASE_BINARY)}`,
    `$signatureName = ${quote(RELEASE_SSH_SIGNATURE)}`,
    `$relativeCli = ${quote(`${DEFAULT_COVE_BIN}.exe`)}`,
    `$signer = ${quote(signer)}`,
    `$namespace = ${quote(SSH_NAMESPACE)}`,
    `$minimumHc = ${quote(MIN_HC_VERSION)}`,
    `$attempts = ${INSTALL_DOWNLOAD_ATTEMPTS}`,
    `$connectSeconds = ${INSTALL_CONNECT_TIMEOUT_S}`,
    `$speedLimit = ${INSTALL_LOW_SPEED_BYTES_PER_SECOND}`,
    `$stallSeconds = ${INSTALL_LOW_SPEED_TIME_S}`,
    `$releaseSeconds = ${RELEASE_DOWNLOAD_MS / SECOND_MS}`,
    body,
    "}",
    "",
  ].join("\n");
}
