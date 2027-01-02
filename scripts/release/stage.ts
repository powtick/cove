// Signed-in readers can download the artifacts of a public repository. Only
// upload authenticated ciphertext, never a pending release or an xcarchive.
import { spawnSync } from "node:child_process";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { appendFileSync, closeSync, createReadStream, createWriteStream, mkdirSync, openSync, readSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";

const IV_BYTES = 12;
const TAG_BYTES = 16;
const CIPHER = "aes-256-gcm";

function tar(args: string[]) {
  const result = spawnSync("tar", args, { stdio: ["ignore", "ignore", "inherit"] });
  if (result.status !== 0) throw new Error("Cannot pack or unpack release files.");
}

async function stage(action: string, part: string) {
  const { COVE_RELEASE_ARTIFACT_KEY: secret, RUNNER_TEMP: temp, GITHUB_RUN_ID: run, GITHUB_SHA: sha, COVE_APP_VERSION: version } = Bun.env;
  delete Bun.env.COVE_RELEASE_ARTIFACT_KEY;
  if (!secret || !/^[0-9a-f]{64}$/.test(secret)) throw new Error("Expected COVE_RELEASE_ARTIFACT_KEY from the release helper.");
  if (!temp || !run || !sha || !version || !["mac", "backend", "image", "ios", "symbols"].includes(part)) throw new Error("Missing release context.");
  const key = Buffer.from(secret, "hex");
  const context = Buffer.from(JSON.stringify([run, sha, version, part]));
  const dir = join(temp, part);
  const file = join(temp, `${part}.sealed`);
  const archive = join(temp, `${part}.tar.gz`);
  try {
    if (action === "seal") {
      tar(["-czf", archive, "-C", dir, "."]);
      const iv = randomBytes(IV_BYTES);
      const cipher = createCipheriv(CIPHER, key, iv);
      cipher.setAAD(context);
      writeFileSync(file, iv, { flag: "wx" });
      await pipeline(createReadStream(archive), cipher, createWriteStream(file, { flags: "a" }));
      appendFileSync(file, cipher.getAuthTag());
      return;
    }
    if (action !== "open") throw new Error("Expected seal or open.");
    const end = statSync(file).size - TAG_BYTES;
    const iv = Buffer.alloc(IV_BYTES);
    const tag = Buffer.alloc(TAG_BYTES);
    const fd = openSync(file, "r");
    try {
      readSync(fd, iv, 0, IV_BYTES, 0);
      readSync(fd, tag, 0, TAG_BYTES, end);
    } finally {
      closeSync(fd);
    }
    const decipher = createDecipheriv(CIPHER, key, iv);
    decipher.setAAD(context);
    decipher.setAuthTag(tag);
    await pipeline(createReadStream(file, { start: IV_BYTES, end: end - 1 }), decipher, createWriteStream(archive, { flags: "wx", mode: 0o600 }));
    // Do not give tar even a single byte before the authentication check succeeds.
    mkdirSync(dir, { mode: 0o700 });
    tar(["-xzf", archive, "-C", dir]);
  } finally {
    rmSync(archive, { force: true });
  }
}

if (import.meta.main) {
  const [, , action = "", part = ""] = Bun.argv;
  try {
    await stage(action, part);
  } catch (error) {
    console.error(`Cannot ${action} ${part} release files. ${error instanceof Error ? error.message : "Unknown staging error."}`);
    process.exitCode = 1;
  }
}
