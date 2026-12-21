// Only this workflow step receives the secret values. Packaging steps use the
// installed identity and a path to the API key. The always() step removes both.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { assertOutsideRepository, entrypoint, maskCredential, releaseConfigPath, run, type Settings } from "./common.js";

export function developerId(identities: string, team: string, selected?: string): string {
  const matches = new Set<string>();
  for (const [, hash, name] of identities.matchAll(/([A-F0-9]{40}) "(Developer ID Application: [^"]+)"/g)) {
    if (hash && name?.endsWith(` (${team})`) && (!selected || selected === name || selected === hash)) matches.add(hash);
  }
  const [identity] = matches;
  if (!identity && Bun.env.GITHUB_ACTIONS === "true") throw new Error("Developer ID Application missing for the configured team in the temporary keychain. Check DEVELOPMENT_TEAM and the .p12.");
  if (!identity) throw new Error("Developer ID Application missing for the configured team. Check COVE_DEVELOPER_ID and import a certificate with its private key.");
  if (matches.size !== 1) {
    if (Bun.env.GITHUB_ACTIONS === "true") throw new Error("Multiple Developer ID Application identities. Export a single signing identity for the release environment.");
    throw new Error(`Multiple Developer ID Application identities. Set COVE_DEVELOPER_ID in ${releaseConfigPath()} to the certificate SHA-1 from security find-identity -v -p codesigning.`);
  }
  return identity;
}

export function signingIdentity(settings: Settings, keychain?: string) {
  if (Bun.env.GITHUB_ACTIONS === "true" && (!keychain || !existsSync(keychain))) throw new Error("Missing temporary signing keychain. Check the signing step output.");
  const args = ["find-identity", "-v", "-p", "codesigning"];
  if (keychain) args.push(keychain);
  const identities = run("security", args, { capture: true });
  return developerId(identities, settings.DEVELOPMENT_TEAM!, settings.COVE_DEVELOPER_ID);
}

const SECURITY_LINE_LIMIT = 4096;

// security -i parses one command from stdin. Quote every argument for its
// split_line parser and check each exit code separately. Never log its output.
function security(command: string, args: string[], { capture = false } = {}) {
  const input = [command, ...args.map((arg) => `"${arg.replace(/["\\]/g, "\\$&")}"`)].join(" ");
  if (/[\0\r\n]/.test(input) || Buffer.byteLength(input) + 1 >= SECURITY_LINE_LIMIT) throw new Error(`Invalid input for security ${command}.`);
  const { PATH, HOME, TMPDIR } = Bun.env;
  const result = spawnSync("security", ["-i"], { input: `${input}\n`, env: { PATH, HOME, TMPDIR }, encoding: "utf8", stdio: ["pipe", capture ? "pipe" : "ignore", "ignore"] });
  if (result.error || result.status !== 0) throw new Error(`security ${command} failed.`);
  return result.stdout ?? "";
}

function searchList() {
  return security("list-keychains", ["-d", "user"], { capture: true });
}

function keychainPaths(list: string) {
  return list
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => {
      const path = /^\s*"(\/[^"]+)"\s*$/.exec(line)?.[1];
      if (!path) throw new Error("Cannot read the user keychain search list.");
      return path;
    });
}

function setSearchList(original: string[], keychain?: string) {
  // create-keychain can leave the new keychain out of the search list. codesign
  // also uses the list to build the certificate chain when given --keychain.
  const automatic = keychain && keychainPaths(searchList()).includes(keychain);
  const expected = keychain ? [keychain, ...original] : original;
  security("list-keychains", ["-d", "user", "-s", ...expected]);
  const current = keychainPaths(searchList());
  if (keychain) console.log(`Temporary keychain in user search list (before=${automatic ? "yes" : "no"}, after=${current.includes(keychain) ? "yes" : "no"}).`);
  if (!isDeepStrictEqual(current, expected)) throw new Error(`Failed to ${keychain ? "set" : "restore"} the user keychain search list.`);
}

function checkIdentity(keychain: string) {
  // Without -v, security reports both totals, including identities it cannot trust.
  const output = security("find-identity", ["-p", "codesigning", keychain], { capture: true });
  const total = /^\s*(\d+) identities found\s*$/m.exec(output)?.[1];
  const valid = /^\s*(\d+) valid identities found\s*$/m.exec(output)?.[1];
  if (!total || !valid) throw new Error("Cannot read security find-identity counts for the temporary keychain.");
  console.log(`Signing identities in the temporary keychain (${total} total, ${valid} valid).`);
  if (total !== "1" || valid !== "1") throw new Error("Expected one valid signing identity. Check the .p12, private key and certificate chain.");
}

function importIdentity(dir: string, keychain: string, snapshot: string) {
  const { COVE_MAC_P12_BASE64: encoded, COVE_MAC_P12_PASSWORD: passphrase } = Bun.env;
  if (!encoded || !passphrase) throw new Error("Set COVE_MAC_P12_BASE64 and COVE_MAC_P12_PASSWORD.");
  const password = randomBytes(32).toString("hex");
  maskCredential(password);
  const file = join(dir, "identity.p12");
  writeFileSync(file, Buffer.from(encoded, "base64"), { flag: "wx", mode: 0o600 });
  try {
    const list = searchList();
    const original = keychainPaths(list);
    writeFileSync(snapshot, list, { flag: "wx", mode: 0o600 });
    security("create-keychain", ["-p", password, keychain]);
    security("set-keychain-settings", [keychain]);
    security("unlock-keychain", ["-p", password, keychain]);
    security("import", [file, "-k", keychain, "-f", "pkcs12", "-x", "-T", "/usr/bin/codesign", "-T", "/usr/bin/security", "-P", passphrase]);
    setSearchList(original, keychain);
    checkIdentity(keychain);
    security("set-key-partition-list", ["-S", "apple-tool:,apple:,codesign:", "-s", "-k", password, keychain]);
  } finally {
    rmSync(file, { force: true });
  }
}

function removeKeychain(keychain: string, snapshot: string) {
  try {
    if (existsSync(keychain)) security("delete-keychain", [keychain]);
  } finally {
    if (existsSync(snapshot)) setSearchList(keychainPaths(readFileSync(snapshot, "utf8")));
  }
}

if (import.meta.main)
  await entrypoint("App signing setup failed.", ([action]) => {
    const { RUNNER_TEMP, GITHUB_OUTPUT, COVE_ASC_PRIVATE_KEY: key } = Bun.env;
    if (!RUNNER_TEMP) throw new Error("Expected a runner temp directory.");
    const dir = join(assertOutsideRepository(RUNNER_TEMP), "cove-app-signing");
    const keychain = join(dir, "cove.keychain-db");
    const snapshot = join(dir, "user-keychains");
    if (action === "cleanup") {
      try {
        removeKeychain(keychain, snapshot);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
      return;
    }
    if (action !== "backend" && action !== "mac" && action !== "ios") throw new Error("Expected backend, mac, ios or cleanup.");
    if (!GITHUB_OUTPUT) throw new Error("Missing Actions output file.");
    mkdirSync(dir, { mode: 0o700 });
    const outputs: string[] = [];
    if (action !== "ios") {
      importIdentity(dir, keychain, snapshot);
      outputs.push(`keychain_path=${keychain}`);
    }
    if (action !== "backend") {
      if (!key) throw new Error("Missing COVE_ASC_PRIVATE_KEY.");
      const path = join(dir, "AuthKey.p8");
      maskCredential(path);
      writeFileSync(path, `${key.trim()}\n`, { flag: "wx", mode: 0o600 });
      outputs.unshift(`key_path=${path}`);
    }
    appendFileSync(GITHUB_OUTPUT, `${outputs.join("\n")}\n`);
  });
