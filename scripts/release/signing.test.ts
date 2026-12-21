import { afterEach, beforeEach, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RELEASE_REPOSITORY } from "@cove/backend/release";

const issuer = "00000000-0000-0000-0000-000000000001";
const id = "TEST000002";
const team = "TEST000001";
const prefix = "org.example";
const original = '"/test/user keys.keychain-db" "/test/another.keychain-db"';
const identity = `  1) ${"AB".repeat(20)} "Developer ID Application: Test Signer (OTHER00001)"`;
const cert = Buffer.from([0, 255, 4, 42, 7]);
const password = 'password with spaces, $dollar, "quotes" and \\slashes';
const pem = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();

let home: string;
let dir: string;
let output: string;
let file: string;

function fake(name: string, script: string) {
  writeFileSync(join(home, name), `#!/bin/sh\nset -eu\n${script}\n`, { mode: 0o700 });
}

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "cove signing ")));
  dir = join(home, "cove-app-signing");
  output = join(home, "outputs");
  file = join(home, "Developer ID.p12");
  writeFileSync(file, cert);
  const config = join(home, ".config", "cove");
  mkdirSync(config, { recursive: true });
  writeFileSync(
    join(config, "release.xcconfig"),
    `DEVELOPMENT_TEAM = ${team}
COVE_BUNDLE_ID_PREFIX = ${prefix}
COVE_ASC_ISSUER_ID = ${issuer}
COVE_ASC_GROUP_ID = internal
COVE_NOTARY_PROFILE = do-not-upload
`,
  );
  const keys = join(home, ".appstoreconnect", "private_keys");
  mkdirSync(keys, { recursive: true });
  writeFileSync(join(keys, `AuthKey_${id}.p8`), pem);
});

afterEach(() => rmSync(home, { recursive: true, force: true }));

function run(command: string, arg: string, env: NodeJS.ProcessEnv = {}, stdin = "") {
  // Only the test directory is on PATH. Even a missing stub cannot reach the real gh or security.
  const result = Bun.spawnSync([process.execPath, "--conditions=source", command, arg], {
    cwd: import.meta.dir,
    env: { HOME: home, PATH: home, RUNNER_TEMP: home, GITHUB_OUTPUT: output, ...env },
    stdin: Buffer.from(stdin),
  });
  const log = result.stdout.toString() + result.stderr.toString();
  for (const value of [password, JSON.stringify(password), pem.trim(), readFileSync(file, "base64"), "/test/user keys"]) expect(log).not.toContain(value);
  const keyPath = join(dir, "AuthKey.p8");
  expect(log.replace(`::add-mask::${keyPath}\n`, "")).not.toContain(keyPath);
  expect(log.replace(/^::add-mask::[0-9a-f]{64}\n/, "")).not.toMatch(/[0-9a-f]{64}/);
  return { log, status: result.exitCode };
}

function stubOpenSSL() {
  writeFileSync(join(home, "expected"), password, { mode: 0o600 });
  fake(
    "openssl",
    `
[ "$#" = 6 ] && [ "$1 $2 $3 $4 $5 $6" = "pkcs12 -in $HOME/Developer ID.p12 -noout -passin stdin" ] || exit 10
IFS= read -r value
[ "$value" = "$(/bin/cat "$HOME/expected")" ] || exit 11
`,
  );
}

function createRc2Export() {
  const openssl = Bun.which("openssl")!;
  // Put the real openssl on the upload helper's isolated PATH.
  symlinkSync(openssl, join(home, "openssl"));
  const req = [openssl, "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-subj", "/CN=Cove Test", "-keyout", "key.pem", "-out", "cert.pem"];
  expect(Bun.spawnSync(req, { cwd: home }).exitCode).toBe(0);
  const args = [openssl, "pkcs12", "-export", "-certpbe", "PBE-SHA1-RC2-40", "-inkey", "key.pem", "-in", "cert.pem", "-out", file, "-passout", "stdin"];
  const options = { cwd: home, stdin: Buffer.from(`${password}\n`) };
  // LibreSSL supports RC2-40 without the OpenSSL 3 provider flag.
  if (!Bun.spawnSync([...args, "-legacy"], options).success) expect(Bun.spawnSync(args, options).exitCode).toBe(0);
}

function bootstrap(pass = password, env: NodeJS.ProcessEnv = {}) {
  fake(
    "gh",
    `
printf '%s\\n' "$*" >> "$HOME/calls"
[ "$2" = set ] && [ "$4 $5 $6 $7" = "--env release --repo github.com/${RELEASE_REPOSITORY}" ] && [ "$#" = 7 ] || exit 12
/bin/cat > "$HOME/$1-$3"
/bin/cat "$HOME/$1-$3" >&2
[ "$3" != "$FAIL" ] || exit 13
`,
  );
  const result = run("upload-app-secrets.ts", file, { FAIL: "", ...env }, pass);
  for (const value of [issuer, id, team, prefix, "do-not-upload"]) expect(result.log).not.toContain(value);
  return result;
}

test("bootstrap only sends the release allowlist over stdin to the intended GitHub environment", () => {
  stubOpenSSL();
  const { status, log } = bootstrap(`${password}\n`);
  expect(log).toContain("Configured app signing");
  expect(status).toBe(0);
  const expected = {
    "variable-DEVELOPMENT_TEAM": team,
    "variable-COVE_BUNDLE_ID_PREFIX": prefix,
    "variable-COVE_ASC_ISSUER_ID": issuer,
    "variable-COVE_ASC_KEY_ID": id,
    "variable-COVE_ASC_GROUP_ID": "internal",
    "secret-COVE_ASC_PRIVATE_KEY": pem,
    "secret-COVE_MAC_P12_BASE64": cert.toString("base64"),
    "secret-COVE_MAC_P12_PASSWORD": password,
  };
  const args = readFileSync(join(home, "calls"), "utf8").trim().split("\n");
  expect(args).toHaveLength(Object.keys(expected).length + 1);
  const artifactKey = readFileSync(join(home, "secret-COVE_RELEASE_ARTIFACT_KEY"), "utf8");
  expect(artifactKey).toMatch(/^[0-9a-f]{64}$/);
  expect(log).not.toContain(artifactKey);
  expect(args.join(" ")).not.toContain(artifactKey);
  for (const [name, value] of Object.entries(expected)) {
    const [kind, key] = name.split("-");
    expect(args).toContain(`${kind} set ${key} --env release --repo github.com/${RELEASE_REPOSITORY}`);
    expect(readFileSync(join(home, name), "utf8")).toBe(value);
  }
});

test("bootstrap checks the password before writing anything and stops on the first gh failure without leaking stderr", () => {
  stubOpenSSL();
  for (const invalid of ["", "wrong", "line\nbreak"]) {
    expect(bootstrap(invalid).status).toBe(1);
    expect(existsSync(join(home, "calls"))).toBe(false);
  }
  const failure = bootstrap(password, { FAIL: "COVE_ASC_PRIVATE_KEY" });
  expect(failure.status).toBe(1);
  expect(failure.log).toContain("Could not set release secret COVE_ASC_PRIVATE_KEY");
  expect(existsSync(join(home, "secret-COVE_MAC_P12_BASE64"))).toBe(false);
});

test("bootstrap accepts an RC2-40 .p12 like a Keychain Access export", () => {
  createRc2Export();
  const { status, log } = bootstrap();
  expect(log).toContain("Configured app signing");
  expect(status).toBe(0);
  expect(readFileSync(join(home, "secret-COVE_MAC_P12_BASE64"), "utf8")).toBe(readFileSync(file, "base64"));
});

test("bootstrap rejects a wrong password for an RC2-40 .p12 before calling gh", () => {
  createRc2Export();
  const { status, log } = bootstrap("wrong");
  expect(status).toBe(1);
  expect(log.trim()).toBe("Cannot verify the .p12 and its password with openssl.");
  expect(existsSync(join(home, "calls"))).toBe(false);
});

function runner(action: string, pass = password) {
  fake(
    "security",
    `
[ "$#" = 1 ] && [ "$1" = -i ] || exit 20
[ -z "\${COVE_MAC_P12_PASSWORD-}\${COVE_MAC_P12_BASE64-}\${COVE_ASC_PRIVATE_KEY-}" ] || exit 21
IFS= read -r line
printf '%s\\n' "$line" >> "$HOME/security.log"
echo "$line" >&2
keychain="$HOME/cove-app-signing/cove.keychain-db"
case "$line" in
  'list-keychains "-d" "user"')
    if [ -f "$HOME/listed" ]; then printf '    "%s"\\n' "$keychain"; fi
    printf '    "/test/user keys.keychain-db"\\n    "/test/another.keychain-db"\\n' ;;
  'list-keychains "-d" "user" "-s" "'"$keychain"'" ${original}')
    if [ ! -f "$HOME/ignore-add" ]; then : > "$HOME/listed"; fi ;;
  'list-keychains "-d" "user" "-s" ${original}')
    if [ ! -f "$HOME/ignore-restore" ]; then /bin/rm -f "$HOME/listed"; fi ;;
  create-keychain*)
    : > "$keychain"
    if [ -f "$HOME/auto-add" ]; then : > "$HOME/listed"; fi ;;
  import*) /bin/cat "$HOME/cove-app-signing/identity.p12" > "$HOME/imported"
           [ ! -f "$HOME/reject" ] || exit 22 ;;
  'find-identity "-p" "codesigning" "'"$keychain"'"')
    echo '${identity}'
    if [ -f "$HOME/counts" ]; then /bin/cat "$HOME/counts"
    else printf '    1 identities found\\n    1 valid identities found\\n'; fi ;;
  delete-keychain*) [ ! -f "$HOME/reject-delete" ] || exit 24 ;;
  set-keychain-settings*|unlock-keychain*|set-key-partition-list*) ;;
  *) exit 23 ;;
esac
`,
  );
  return run("signing.ts", action, {
    GITHUB_ACTIONS: "true",
    ...(action === "mac" || action === "ios" ? { COVE_ASC_PRIVATE_KEY: pem } : {}),
    ...(action === "mac" || action === "backend" ? { COVE_MAC_P12_PASSWORD: pass, COVE_MAC_P12_BASE64: cert.toString("base64") } : {}),
  });
}

test("the backend runner needs only the identity and restores the search list", () => {
  expect(runner("backend").status).toBe(0);
  expect(readFileSync(output, "utf8")).toBe(`keychain_path=${join(dir, "cove.keychain-db")}\n`);
  expect(readdirSync(dir).sort()).toEqual(["cove.keychain-db", "user-keychains"]);
  expect(runner("cleanup").status).toBe(0);
  expect(existsSync(join(home, "listed"))).toBe(false);
  expect(existsSync(dir)).toBe(false);
});

test("runner imports an encrypted identity through security stdin, masks the keychain password and deletes the temporary credentials", () => {
  const { status, log } = runner("mac");
  expect(status).toBe(0);
  expect(log).toMatch(/^::add-mask::[0-9a-f]{64}\n/);
  expect(log).toContain("before=no, after=yes");
  expect(log).toContain("1 total, 1 valid");
  const unlock = log.split("\n")[0]!.slice("::add-mask::".length);
  const keychain = join(dir, "cove.keychain-db");
  const path = join(dir, "AuthKey.p8");
  expect(log).toContain(`::add-mask::${path}\n`);
  expect(readFileSync(output, "utf8")).toBe(`key_path=${path}\nkeychain_path=${keychain}\n`);
  expect(readFileSync(path, "utf8")).toBe(pem);
  expect(statSync(dir).mode & 0o777).toBe(0o700);
  expect(statSync(path).mode & 0o777).toBe(0o600);
  expect(statSync(join(dir, "user-keychains")).mode & 0o777).toBe(0o600);
  expect(readFileSync(join(home, "imported"))).toEqual(cert);
  expect(existsSync(join(dir, "identity.p12"))).toBe(false);
  expect(runner("cleanup").status).toBe(0);
  expect(existsSync(dir)).toBe(false);
  const commands = readFileSync(join(home, "security.log"), "utf8").trim().split("\n");
  const list = 'list-keychains "-d" "user"';
  expect(commands).toEqual([
    list,
    `create-keychain "-p" "${unlock}" "${keychain}"`,
    `set-keychain-settings "${keychain}"`,
    `unlock-keychain "-p" "${unlock}" "${keychain}"`,
    expect.stringContaining(`"-P" ${JSON.stringify(password)}`),
    list,
    `${list} "-s" "${keychain}" ${original}`,
    list,
    `find-identity "-p" "codesigning" "${keychain}"`,
    `set-key-partition-list "-S" "apple-tool:,apple:,codesign:" "-s" "-k" "${unlock}" "${keychain}"`,
    `delete-keychain "${keychain}"`,
    `${list} "-s" ${original}`,
    list,
  ]);
  expect(commands[4]).not.toContain('"-A"');
});

test("a failed import keeps no .p12, emits no key path and still permits cleanup", () => {
  writeFileSync(join(home, "auto-add"), "");
  writeFileSync(join(home, "reject"), "");
  expect(runner("mac").log).toContain("security import failed");
  expect(existsSync(output)).toBe(false);
  expect(existsSync(join(dir, "identity.p12"))).toBe(false);
  expect(existsSync(join(home, "listed"))).toBe(true);
  expect(runner("cleanup").status).toBe(0);
  expect(existsSync(join(home, "listed"))).toBe(false);
  expect(existsSync(dir)).toBe(false);
  expect(runner("mac", "pass\nmalicious-command").status).toBe(1);
  expect(readFileSync(join(home, "security.log"), "utf8")).not.toContain("malicious-command");
  expect(runner("cleanup").status).toBe(0);
});

test.each([
  [0, 0],
  [1, 0],
  [2, 2],
])("the runner rejects %i total and %i valid identities without printing security output", (total, valid) => {
  writeFileSync(join(home, "counts"), `    ${total} identities found\n    ${valid} valid identities found\n`);
  const { status, log } = runner("mac");
  expect(status).toBe(1);
  expect(log).toContain(`${total} total, ${valid} valid`);
  expect(log).toContain("Expected one valid signing identity");
  expect(existsSync(output)).toBe(false);
  expect(existsSync(join(dir, "identity.p12"))).toBe(false);
  expect(runner("cleanup").status).toBe(0);
  expect(existsSync(join(home, "listed"))).toBe(false);
});

test("the runner verifies search list changes even when security returns success", () => {
  writeFileSync(join(home, "ignore-add"), "");
  const { status, log } = runner("mac");
  expect(status).toBe(1);
  expect(log).toContain("before=no, after=no");
  expect(log).toContain("Failed to set the user keychain search list");
  expect(existsSync(output)).toBe(false);
  expect(runner("cleanup").status).toBe(0);
});

test("an automatically listed keychain is added only once and the original list is restored even if deletion fails", () => {
  writeFileSync(join(home, "auto-add"), "");
  const setup = runner("mac");
  expect(setup.status).toBe(0);
  expect(setup.log).toContain("before=yes, after=yes");
  writeFileSync(join(home, "reject-delete"), "");
  const cleanup = runner("cleanup");
  expect(cleanup.status).toBe(1);
  expect(cleanup.log).toContain("security delete-keychain failed");
  expect(existsSync(join(home, "listed"))).toBe(false);
  expect(existsSync(dir)).toBe(false);
});

test("cleanup reports an ineffective restore and still removes credentials", () => {
  expect(runner("mac").status).toBe(0);
  writeFileSync(join(home, "ignore-restore"), "");
  const cleanup = runner("cleanup");
  expect(cleanup.status).toBe(1);
  expect(cleanup.log).toContain("Failed to restore the user keychain search list");
  expect(existsSync(dir)).toBe(false);
});

test("Mac packaging checks the team in the imported keychain and shows tool diagnostics in Actions", () => {
  const env = { GITHUB_ACTIONS: "true", DEVELOPMENT_TEAM: team, COVE_BUNDLE_ID_PREFIX: prefix };
  const keychain = join(home, "temporary keys.keychain-db");
  fake(
    "security",
    `
echo '${identity}' >&2
[ "$#" = 5 ] && [ "$1 $2 $3 $4" = "find-identity -v -p codesigning" ] && [ "$5" = "$HOME/temporary keys.keychain-db" ] || exit 25
echo '${identity}'
exit "$RESULT"
`,
  );
  const missing = run("desktop.ts", "--sign-only", env);
  expect(missing.status).toBe(1);
  expect(missing.log).toContain("Missing temporary signing keychain");
  writeFileSync(keychain, "");
  const mismatched = run("desktop.ts", "--sign-only", { ...env, CSC_KEYCHAIN: keychain, RESULT: "0" });
  expect(mismatched.status).toBe(1);
  expect(mismatched.log).toContain("missing for the configured team in the temporary keychain");
  const failed = run("desktop.ts", "--sign-only", { ...env, CSC_KEYCHAIN: keychain, RESULT: "26" });
  expect(failed.status).toBe(1);
  expect(failed.log).toContain(identity);
  expect(failed.log).toContain("security failed (26)");
  rmSync(join(home, "security"));
  const absent = run("desktop.ts", "--sign-only", { ...env, CSC_KEYCHAIN: keychain });
  expect(absent.status).toBe(1);
  expect(absent.log).toContain("security failed (ENOENT)");
});

test("Actions logs the notarytool response and diagnostics while still checking the submission status", () => {
  const response = '{"id":"test-submission","status":"Invalid"}';
  fake(
    "xcrun",
    `
[ "$1 $2" = "notarytool submit" ] || exit 25
echo '${response}'
echo 'notarytool diagnostic' >&2
exit "$RESULT"
`,
  );
  const script = `
    import { entrypoint } from "./common.ts";
    import { notarizeAndZip } from "./desktop.ts";
    await entrypoint("Packaging failed.", () => notarizeAndZip("test.dmg", "test.app", [], "test.zip", "check"));
  `;
  for (const result of ["0", "26"]) {
    const { log, status } = run("-e", script, { GITHUB_ACTIONS: "true", RESULT: result });
    expect(status).toBe(1);
    expect(log).toContain(response);
    expect(log).toContain("notarytool diagnostic");
    expect(log).toContain(result === "0" ? "Notarization Invalid" : "xcrun failed (26)");
  }
});

test("the iOS runner requires only the API key and never calls security", () => {
  const { status, log } = runner("ios");
  expect(status).toBe(0);
  expect(log).toContain(`::add-mask::${join(dir, "AuthKey.p8")}\n`);
  expect(readdirSync(dir)).toEqual(["AuthKey.p8"]);
  expect(runner("cleanup").status).toBe(0);
  expect(existsSync(dir)).toBe(false);
  expect(existsSync(join(home, "security.log"))).toBe(false);
});
