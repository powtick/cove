import { expect, test } from "bun:test";
import { windowsJoinCommand } from "../../../src/hub/nodes/install.js";
import { windowsInstallScript } from "../../../src/hub/nodes/install-windows.js";
import { INSTALL_CONNECT_TIMEOUT_S, INSTALL_DOWNLOAD_ATTEMPTS, MIN_HC_VERSION, RELEASE_DOWNLOAD_MS, SECOND_MS } from "../../../src/shared/constants.js";
import { SSH_NAMESPACE, sshReleaseKey } from "../../../src/shared/release.js";

const addr = "[::1]:47600";
const fingerprint = "A".repeat(43) + "=";
const releaseKey = "MCowBQYDK2VwAyEA".padEnd(59, "A") + "=";
const input = { addrs: [addr, "my-host:5100"], fingerprint, version: "1.2.3", releaseKey };

test("only valid addresses, fingerprint, release and key reach PowerShell literals", () => {
  for (const bad of [{ addrs: [] }, { addrs: [addr, "x:1';throw"] }, { fingerprint: "a'b" }, { version: "1.2.3$(whoami)" }, { releaseKey: "abc'" }, { releaseKey: "AAAA" }])
    expect(() => windowsInstallScript({ ...input, ...bad })).toThrow();
  expect(() => windowsJoinCommand({ addr: "host:4\n", fingerprint })).toThrow();
  expect(() => windowsJoinCommand({ addr, fingerprint: "$x" })).toThrow();
  expect(windowsJoinCommand({ addr, fingerprint })).toBe(`curl.exe -q -fsS -k --pinnedpubkey 'sha256//${fingerprint}' 'https://${addr}/install.ps1' | Out-String | iex`);
});

test("the pinned ASCII PowerShell installer verifies the signed binary before publishing it and piping the code to join", () => {
  const script = windowsInstallScript(input);
  expect(script).toStartWith("& {\n");
  expect(script).toEndWith("}\n");
  expect(script).toMatch(/^[\x09\x0a\x0d\x20-\x7e]+$/);
  expect(script).not.toMatch(/\bexit\b|2>/i);
  for (const line of [
    "$addresses = @('[::1]:47600', 'my-host:5100')",
    `$fp = '${fingerprint}'`,
    "$release = '/releases/1.2.3/windows-x64'",
    `$minimumHc = '${MIN_HC_VERSION}'`,
    `$attempts = ${INSTALL_DOWNLOAD_ATTEMPTS}`,
    `$connectSeconds = ${INSTALL_CONNECT_TIMEOUT_S}`,
    `$releaseSeconds = ${RELEASE_DOWNLOAD_MS / SECOND_MS}`,
    `$signer = 'cove ssh-ed25519 ${sshReleaseKey(releaseKey).toString("base64")}'`,
    `$namespace = '${SSH_NAMESPACE}'`,
    'curl.exe -q -f -k --pinnedpubkey "sha256//$fp"',
    "-Y verify",
    "OpenSSH Client",
    "-AsSecureString",
    "Remove-Item Env:COVE_JOIN_TOKEN",
    "PROCESSOR_ARCHITEW6432",
    "$env:SSH_CONNECTION",
    'Join-Path $dir "cove-$old.exe"',
    `Join-Path $dir "cove-\${old}_$n.exe"`,
    "Move-Binary $cli $backup",
    "Move-Binary $backup $cli",
  ])
    expect(script).toContain(line);
  let pos = 0;
  for (const operation of [
    "$hub = Fetch-Release $binaryName",
    "$hub = Fetch-Release $signatureName $signature $hub",
    "Verify-Release $binary $signature",
    "Install-Binary $binary $cli",
    "$token | & $cli node join --token-stdin --hub $hub --fp $fp",
    "& $cli node service install",
  ]) {
    const index = script.indexOf(operation);
    expect(index).toBeGreaterThan(pos);
    pos = index;
  }
});

test("a hub built without a signing key leaves signature download and verification inside the disabled condition", () => {
  const script = windowsInstallScript({ ...input, releaseKey: undefined });
  expect(script).toContain("$signer = ''");
  expect(script).toMatch(/if \(\$signer\) \{[^}]*Fetch-Release \$signatureName[^}]*Verify-Release[^}]*\}/);
});
