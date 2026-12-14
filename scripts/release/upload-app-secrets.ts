// Maintainer bootstrap only. Do not run from a workflow. The .p12 password
// arrives on stdin and all values go to gh on its stdin, one at a time.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { RELEASE_REPOSITORY } from "@cove/backend/release";
import { apiKey, assertOutsideRepository, entrypoint, identifiers, parseConfig, releaseConfigPath } from "./common.js";

const SECRET_LIMIT = 48 * 1024;

function set(kind: "secret" | "variable", name: string, value: string) {
  const args = [kind, "set", name, "--env", "release", "--repo", `github.com/${RELEASE_REPOSITORY}`];
  const result = spawnSync("gh", args, { input: value, stdio: ["pipe", "ignore", "ignore"] });
  if (result.status !== 0) throw new Error(`Could not set release ${kind} ${name}. Check gh authentication and environment permissions.`);
}

if (import.meta.main)
  await entrypoint("App credential upload failed.", (args) => {
    if (args.length !== 1 || !args[0]?.endsWith(".p12") || process.stdin.isTTY) throw new Error("Pass the exported .p12 path as the only argument and pipe its password on stdin.");
    const config = parseConfig(readFileSync(assertOutsideRepository(releaseConfigPath()), "utf8"), {});
    identifiers(config, true);
    const key = apiKey(config, Bun.env.HOME || homedir());
    if (!key) throw new Error("Configure a team API key before uploading.");
    const group = config.COVE_ASC_GROUP_ID;
    if (group && !/^[\w-]+$/.test(group)) throw new Error("Invalid COVE_ASC_GROUP_ID.");
    const file = assertOutsideRepository(args[0]);
    const encoded = readFileSync(file).toString("base64");
    const password = readFileSync(0, "utf8").replace(/\r?\n$/, "");
    if (!encoded || encoded.length > SECRET_LIMIT || !password || /[\0\r\n]/.test(password))
      throw new Error("Expected a nonempty .p12 within the GitHub secret size limit and a single-line password.");
    // OpenSSL 3 needs -legacy for RC2-40 exports from Keychain Access. LibreSSL reads them by default.
    const verify = (...flags: string[]) =>
      spawnSync("openssl", ["pkcs12", "-in", file, "-noout", "-passin", "stdin", ...flags], { input: `${password}\n`, stdio: ["pipe", "ignore", "ignore"] }).status === 0;
    if (!verify() && !verify("-legacy")) throw new Error("Cannot verify the .p12 and its password with openssl.");
    set("variable", "DEVELOPMENT_TEAM", config.DEVELOPMENT_TEAM!);
    set("variable", "COVE_BUNDLE_ID_PREFIX", config.COVE_BUNDLE_ID_PREFIX!);
    set("variable", "COVE_ASC_KEY_ID", key.id);
    set("variable", "COVE_ASC_ISSUER_ID", key.issuer);
    if (group) set("variable", "COVE_ASC_GROUP_ID", group);
    set("secret", "COVE_ASC_PRIVATE_KEY", key.privateKey.export({ format: "pem", type: "pkcs8" }).toString());
    set("secret", "COVE_MAC_P12_BASE64", encoded);
    set("secret", "COVE_MAC_P12_PASSWORD", password);
    set("secret", "COVE_RELEASE_ARTIFACT_KEY", randomBytes(32).toString("hex"));
    console.log(`Configured app signing for ${RELEASE_REPOSITORY} (release).`);
  });
