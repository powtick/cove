import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID, sign, verify } from "node:crypto";
import { closeSync, constants, copyFileSync, existsSync, fchmodSync, fstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  compareVersions,
  DEFAULT_PORT,
  isNumericVersion,
  RELEASE_API,
  RELEASE_BINARY,
  RELEASE_CHECK_WAIT_MS,
  RELEASE_REPOSITORY,
  RELEASE_SIGNATURE,
  RELEASE_SSH_SIGNATURE,
  RELEASE_TARGETS,
  RELEASE_TOKEN_MAX_BYTES,
  type ReleaseTarget,
  releaseAsset,
  releasePlatform,
  releaseTarget,
  SECOND_MS,
  SSH_NAMESPACE,
  sshReleaseKey,
  sshReleaseMessage,
  sshReleaseSignature,
} from "@cove/backend/release";
import { assertOutsideRepository, entrypoint, identifiers, loadConfig, NOTICES, releaseConfigDir, root, run } from "./common.js";
import { signingIdentity } from "./signing.js";

// Matches COVE_HUB_DIR in deploy/docker/Dockerfile.
const COMPOSE_HUB_DIR = "/data";
const COMPOSE_HUB_SERVICE = "hub";
const output = join(root, "dist/backend");
const usage = "Usage: bun run backend:dist [--version X.Y.Z] [--stage | --compose FILE | --dry-run DIR] | --public-key";

function privateKey(env: NodeJS.ProcessEnv) {
  const directory = releaseConfigDir(env);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const path = join(assertOutsideRepository(directory), "release-ed25519.pem");
  try {
    if (!existsSync(path)) {
      const { privateKey } = generateKeyPairSync("ed25519");
      writeFileSync(path, privateKey.export({ format: "pem", type: "pkcs8" }), { flag: "wx", mode: 0o600 });
    }
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.nlink !== 1) throw new Error();
      const key = createPrivateKey(readFileSync(fd));
      if (key.asymmetricKeyType !== "ed25519") throw new Error();
      if ((stat.mode & 0o777) !== 0o600) fchmodSync(fd, 0o600);
      return key;
    } finally {
      closeSync(fd);
    }
  } catch {
    // Parser diagnostics must never include key bytes.
    throw new Error(`Cannot create or read the Ed25519 release key at ${path}.`);
  }
}

export function releaseSigner(env: NodeJS.ProcessEnv) {
  const key = privateKey(env);
  const publicKey = createPublicKey(key);
  const spki = publicKey.export({ format: "der", type: "spki" }).toString("base64");
  function signSsh(sha256: Uint8Array) {
    const message = sshReleaseMessage(sha256);
    const signature = sign(null, message, key);
    if (!verify(null, message, publicKey, signature)) throw new Error("OpenSSH signature verification failed.");
    return sshReleaseSignature(spki, signature);
  }
  return {
    spki,
    signSsh,
    signBinary(directory: string) {
      const binary = readFileSync(join(directory, RELEASE_BINARY));
      const file = join(directory, RELEASE_SIGNATURE);
      writeFileSync(file, sign(null, binary, key), { flag: "wx" });
      if (!verify(null, binary, publicKey, readFileSync(file))) throw new Error(`Release verification failed for ${directory}.`);
      writeFileSync(join(directory, RELEASE_SSH_SIGNATURE), signSsh(createHash("sha256").update(binary).digest()), { flag: "wx" });
    },
  };
}

function chooseVersion(versions: string[], specified?: string): string {
  const latest = versions.filter(isNumericVersion).sort(compareVersions).at(-1) ?? "0.1.0";
  const version = specified ?? latest.replace(/\d+$/, (last) => String(Number(last) + 1));
  if (!isNumericVersion(version)) throw new Error(usage);
  if (versions.includes(version)) throw new Error(`Release ${version} already exists.`);
  return version;
}

export function tagVersion(tags: string[], specified?: string) {
  return chooseVersion(
    tags.filter((tag) => tag.startsWith("v")).map((tag) => tag.slice(1)),
    specified,
  );
}

export function releaseVersion(directory: string, specified?: string): string {
  const versions = readdirSync(directory, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name);
  return chooseVersion(versions, specified);
}

function compile(target: ReleaseTarget, file: string, version: string, spki: string, cwd: string) {
  run(
    "bun",
    [
      "build",
      "--conditions=source",
      "--compile",
      `--target=bun-${target.replace("macos", "darwin")}`,
      join(root, "backend/src/cli.ts"),
      "--outfile",
      file,
      "--define",
      `COVE_BUILD_VERSION=${JSON.stringify(version)}`,
      "--define",
      `COVE_RELEASE_SPKI=${JSON.stringify(spki)}`,
    ],
    { cwd },
  );
}

function backendCompiler(): typeof compile {
  const ci = Bun.env.GITHUB_ACTIONS === "true";
  const settings = ci || process.platform === "darwin" ? loadConfig() : {};
  if (!ci && !settings.DEVELOPMENT_TEAM && !settings.COVE_DEVELOPER_ID) {
    console.warn("Building without Developer ID. macOS folder permissions may need to be granted again after each upgrade.");
    return compile;
  }
  const identifier = identifiers(settings, true).cli;
  const keychain = Bun.env.CSC_KEYCHAIN;
  const identity = signingIdentity(settings, keychain);
  const requirement = `identifier "${identifier}" and anchor apple generic and certificate leaf[subject.OU] = "${settings.DEVELOPMENT_TEAM}"`;
  return (target, file, version, spki, cwd) => {
    compile(target, file, version, spki, cwd);
    if (!target.startsWith("macos-")) return;
    // Replace Bun's linker signature before either release signature covers the file.
    run("codesign", ["--force", "--sign", identity, ...(keychain ? ["--keychain", keychain] : []), "--identifier", identifier, "--timestamp", file]);
    run("codesign", ["--verify", "--strict", `-R=${requirement}`, file]);
  };
}

export function buildBundle(directory: string, specified: string | undefined, signer: ReturnType<typeof releaseSigner>, build = backendCompiler()): string {
  mkdirSync(directory, { recursive: true });
  const version = releaseVersion(directory, specified);
  const bundle = join(directory, version);
  const pending = mkdtempSync(join(directory, ".pending-"));
  try {
    // Native compilation can leave a copy of the Bun executable in its working directory.
    const cwd = join(pending, ".compiler");
    mkdirSync(cwd);
    for (const target of RELEASE_TARGETS) {
      const platform = join(pending, target);
      mkdirSync(platform);
      const binary = join(platform, RELEASE_BINARY);
      // Bun adds .exe on Windows targets. All signing, bundle and asset paths are extensionless.
      const outfile = target.startsWith("windows-") ? `${binary}.exe` : binary;
      build(target, outfile, version, signer.spki, cwd);
      if (outfile !== binary) renameSync(outfile, binary);
      signer.signBinary(platform);
    }
    rmSync(cwd, { recursive: true });
    renameSync(pending, bundle);
    return bundle;
  } finally {
    rmSync(pending, { recursive: true, force: true });
  }
}

/** Build backend assets and their manifest alongside the destination for atomic publication. */
export function releaseAttachments(outputDir: string, version: string, signer: ReturnType<typeof releaseSigner>, build?: typeof compile) {
  const dest = resolve(outputDir);
  if (existsSync(dest)) throw new Error("Choose a new directory for the release assets.");
  mkdirSync(dirname(dest), { recursive: true });
  const work = mkdtempSync(join(dirname(dest), ".release-"));
  try {
    const bundle = buildBundle(work, version, signer, build);
    const assets = join(work, "assets");
    mkdirSync(assets);
    for (const target of RELEASE_TARGETS) {
      for (const file of [RELEASE_BINARY, RELEASE_SIGNATURE, RELEASE_SSH_SIGNATURE] as const) {
        renameSync(join(bundle, target, file), join(assets, releaseAsset(target, file)));
      }
    }
    const installer = readFileSync(join(root, "deploy/install-hub.sh"), "utf8")
      .replace("@COVE_RELEASE_SPKI@", signer.spki)
      .replace("@COVE_SSH_KEY@", sshReleaseKey(signer.spki).toString("base64"))
      .replace("@COVE_SSH_NAMESPACE@", SSH_NAMESPACE)
      .replace("@RELEASE_API@", RELEASE_API)
      .replace("@RELEASE_REPOSITORY@", RELEASE_REPOSITORY)
      .replace("@TOKEN_MAX_BYTES@", String(RELEASE_TOKEN_MAX_BYTES))
      .replace("@CHECK_WAIT_SECONDS@", String(RELEASE_CHECK_WAIT_MS / SECOND_MS))
      .replace("@DEFAULT_PORT@", String(DEFAULT_PORT));
    writeFileSync(join(assets, "install-hub.sh"), installer, { mode: 0o755 });
    copyFileSync(join(root, NOTICES), join(assets, NOTICES));
    copyFileSync(join(root, "deploy/docker/Dockerfile.hub"), join(assets, "Dockerfile.hub"));
    const files = Object.fromEntries(
      readdirSync(assets)
        .sort()
        .map((name) => {
          const data = readFileSync(join(assets, name));
          return [name, { size: data.byteLength, sha256: createHash("sha256").update(data).digest("hex") }];
        }),
    );
    writeFileSync(join(assets, "manifest.json"), JSON.stringify({ version, files }, null, 2) + "\n");
    renameSync(assets, dest);
    return dest;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

function stageArgs(bundle: string) {
  return ["hub", "upgrade", "--bundle", bundle, "--stage-only"];
}

export function stageBundle(bundle: string, composeFile?: string, execute = run) {
  if (composeFile === undefined) {
    const target = releaseTarget(releasePlatform(process.platform), process.arch);
    if (!target) throw new Error("Unsupported local hub platform.");
    execute(join(bundle, target, RELEASE_BINARY), stageArgs(bundle));
    return;
  }
  const compose = ["compose", "-f", composeFile];
  const exec = [...compose, "exec", "-T", COMPOSE_HUB_SERVICE];
  const staging = `${COMPOSE_HUB_DIR}/.bundle-${randomUUID()}`;
  execute("docker", [...exec, "mkdir", staging]);
  try {
    execute("docker", [...compose, "cp", bundle, `${COMPOSE_HUB_SERVICE}:${staging}/`]);
    execute("docker", [...exec, "cove", ...stageArgs(join(staging, basename(bundle)))]);
  } finally {
    execute("docker", [...exec, "rm", "-rf", staging]);
  }
}

if (import.meta.main)
  await entrypoint("Release failed.", (args) => {
    const { values } = parseArgs({
      args,
      options: { "dry-run": { type: "string" }, version: { type: "string" }, stage: { type: "boolean" }, compose: { type: "string" }, "public-key": { type: "boolean" } },
    });
    if ((values["public-key"] && args.length !== 1) || (values.stage && values.compose !== undefined) || values.compose === "") throw new Error(usage);
    const dryRun = values["dry-run"];
    if (dryRun !== undefined && (!dryRun || values.stage || values.compose)) throw new Error(usage);
    const signer = releaseSigner(Bun.env);
    if (dryRun) {
      const tags = run("git", ["tag", "--list", "v*"], { capture: true }).split("\n");
      console.log(releaseAttachments(dryRun, tagVersion(tags, values.version), signer));
      return;
    }
    if (values["public-key"]) {
      console.log(signer.spki);
      return;
    }
    const bundle = buildBundle(output, values.version, signer);
    console.log(bundle);
    if (values.stage || values.compose) stageBundle(bundle, values.compose);
  });
