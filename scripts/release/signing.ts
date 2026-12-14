// Only this workflow step receives the secret values. Packaging steps use the
// installed identity and a path to the API key. The always() step removes both.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assertOutsideRepository, entrypoint, maskCredential } from "./common.js";

const SECURITY_LINE_LIMIT = 4096;

// security -i parses one command from stdin. Quote every argument for its
// split_line parser and check each exit code separately. Never log its output.
function security(command: string, ...args: string[]) {
  const input = [command, ...args.map((arg) => `"${arg.replace(/["\\]/g, "\\$&")}"`)].join(" ");
  if (/[\0\r\n]/.test(input) || Buffer.byteLength(input) + 1 >= SECURITY_LINE_LIMIT) throw new Error(`Invalid input for security ${command}.`);
  const { PATH, HOME, TMPDIR } = Bun.env;
  const result = spawnSync("security", ["-i"], { input: `${input}\n`, env: { PATH, HOME, TMPDIR }, stdio: ["pipe", "ignore", "ignore"] });
  if (result.status !== 0) throw new Error(`security ${command} failed.`);
}

function importIdentity(dir: string, keychain: string) {
  const { COVE_MAC_P12_BASE64: encoded, COVE_MAC_P12_PASSWORD: passphrase } = Bun.env;
  if (!encoded || !passphrase) throw new Error("Set COVE_MAC_P12_BASE64 and COVE_MAC_P12_PASSWORD.");
  const password = randomBytes(32).toString("hex");
  maskCredential(password);
  const file = join(dir, "identity.p12");
  writeFileSync(file, Buffer.from(encoded, "base64"), { flag: "wx", mode: 0o600 });
  try {
    // create-keychain also adds it to the user's search list on the hosted VM.
    security("create-keychain", "-p", password, keychain);
    security("set-keychain-settings", keychain);
    security("unlock-keychain", "-p", password, keychain);
    security("import", file, "-k", keychain, "-f", "pkcs12", "-x", "-T", "/usr/bin/codesign", "-T", "/usr/bin/security", "-P", passphrase);
    security("set-key-partition-list", "-S", "apple-tool:,apple:,codesign:", "-s", "-k", password, keychain);
  } finally {
    rmSync(file, { force: true });
  }
}

if (import.meta.main)
  await entrypoint("App signing setup failed.", ([action]) => {
    const { RUNNER_TEMP, GITHUB_OUTPUT, COVE_ASC_PRIVATE_KEY: key } = Bun.env;
    if (!RUNNER_TEMP) throw new Error("Expected a runner temp directory.");
    const dir = join(assertOutsideRepository(RUNNER_TEMP), "cove-app-signing");
    const keychain = join(dir, "cove.keychain-db");
    if (action === "cleanup") {
      try {
        if (existsSync(keychain)) security("delete-keychain", keychain);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
      return;
    }
    if (action !== "mac" && action !== "ios") throw new Error("Expected mac, ios or cleanup.");
    if (!GITHUB_OUTPUT || !key) throw new Error("Missing Actions output file or COVE_ASC_PRIVATE_KEY.");
    mkdirSync(dir, { mode: 0o700 });
    const path = join(dir, "AuthKey.p8");
    writeFileSync(path, `${key.trim()}\n`, { flag: "wx", mode: 0o600 });
    if (action === "mac") importIdentity(dir, keychain);
    appendFileSync(GITHUB_OUTPUT, `key_path=${path}\n`);
  });
