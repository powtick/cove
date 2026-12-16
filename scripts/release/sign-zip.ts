import { createHash } from "node:crypto";
import { createReadStream, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { desktopAsset, isNumericVersion, SSH_SUFFIX } from "@cove/backend/release";
import { releaseSigner } from "./backend.js";
import { entrypoint } from "./common.js";

export async function signZip(path: string, version: string, env: NodeJS.ProcessEnv) {
  if (!isNumericVersion(version) || basename(path) !== desktopAsset(version)) throw new Error("Expected the packaged Mac update for this release.");
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  const signature = releaseSigner(env).signSsh(hash.digest());
  writeFileSync(path + SSH_SUFFIX, signature, { flag: "wx" });
}

if (import.meta.main) await entrypoint("Cannot sign the Mac update.", () => signZip(Bun.env.ZIP_PATH ?? "", Bun.env.COVE_APP_VERSION ?? "", Bun.env));
