import { expect, test } from "bun:test";
import { createHash, createPublicKey, verify } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RELEASE_TARGETS } from "@cove/backend/release";
import { buildBundle, releaseAttachments, releaseSigner, releaseVersion, stageBundle, tagVersion } from "./backend.js";
import { assertOutsideRepository, root } from "./common.js";

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "cove-release-"));
  return { dir, [Symbol.dispose]: () => rmSync(dir, { recursive: true, force: true }) };
}

test("the key path check rejects symlinks to the repository and files inside it", () => {
  using f = fixture();
  const checkout = join(f.dir, "checkout");
  symlinkSync(root, checkout, "dir");
  expect(() => assertOutsideRepository(checkout)).toThrow("outside the repository");
  expect(() => assertOutsideRepository(join(checkout, "package.json"))).toThrow("outside the repository");
});

test("release keys stay private and are reused across checkouts, independent of Apple configuration", () => {
  using f = fixture();
  const env = { HOME: f.dir, XDG_CONFIG_HOME: "relative", COVE_RELEASE_CONFIG: "/unused" };
  const first = releaseSigner(env);
  const key = join(f.dir, ".config/cove/release-ed25519.pem");
  expect(statSync(key).mode & 0o777).toBe(0o600);
  expect(releaseSigner({ HOME: f.dir }).spki).toBe(first.spki);
  expect(releaseSigner({ XDG_CONFIG_HOME: f.dir }).spki).not.toBe(first.spki);
  expect(readdirSync(join(f.dir, "cove"))).toEqual(["release-ed25519.pem"]);
  writeFileSync(key, "invalid");
  expect(() => releaseSigner(env)).toThrow("Ed25519");
  expect(readFileSync(key, "utf8")).toBe("invalid");
});

test("every platform embeds the same version and SPKI, with a verifiable raw signature", () => {
  using f = fixture();
  const signer = releaseSigner({ HOME: f.dir });
  const publicKey = createPublicKey({ key: Buffer.from(signer.spki, "base64"), format: "der", type: "spki" });
  const output = join(f.dir, "dist");
  const bundle = buildBundle(output, undefined, signer, (target, file, version, spki, cwd) => {
    writeFileSync(join(cwd, ".temp.bun-build"), "compiler scratch file");
    expect(file.endsWith(".exe")).toBe(target === "windows-x64");
    writeFileSync(file, [target, version, spki].join(" "));
  });
  expect(bundle).toBe(join(output, "0.1.1"));
  expect(RELEASE_TARGETS).toContain("windows-x64");
  expect(readdirSync(bundle).sort()).toEqual([...RELEASE_TARGETS].sort());
  for (const target of RELEASE_TARGETS) {
    const platform = join(bundle, target);
    expect(readdirSync(platform).sort()).toEqual(["cove", "cove.sig", "cove.sshsig"]);
    const binary = readFileSync(join(platform, "cove"));
    const sig = readFileSync(join(platform, "cove.sig"));
    expect(binary.toString()).toBe(`${target} 0.1.1 ${signer.spki}`);
    expect(sig.length).toBe(64);
    expect(verify(null, binary, publicKey, sig)).toBe(true);
    expect(verify(null, binary.subarray(1), publicKey, sig)).toBe(false);
  }
  expect(() =>
    buildBundle(output, "0.1.2", signer, () => {
      throw new Error("build failed");
    }),
  ).toThrow("build failed");
  expect(readdirSync(output)).toEqual(["0.1.1"]);
});

test("numeric versions advance only the last segment of the greatest directory", () => {
  using f = fixture();
  for (const v of ["1.19.100", "2.1.9", "2.1.10", "2.1.11-dev.9", ".pending-test"]) mkdirSync(join(f.dir, v));
  writeFileSync(join(f.dir, "9.8.7"), "");
  expect(releaseVersion(f.dir)).toBe("2.1.11");
  expect(releaseVersion(f.dir, "1.0.5")).toBe("1.0.5");
  for (const v of ["2.1.9", "2.1.11-dev.10", "1.2", "1.2.3+build", "../1.2.3", "1.2.99999999999999999"]) expect(() => releaseVersion(f.dir, v)).toThrow();
});

test("stage only, with a unique temporary Compose path removed even on import failure", () => {
  const calls: string[][] = [];
  const record = (command: string, args: string[]) => {
    calls.push([command, ...args]);
    if (args.includes("--stage-only")) throw new Error("refused");
    return "";
  };
  const bundle = "/path with spaces/1.2.3";
  expect(() => stageBundle(bundle, undefined, record)).toThrow("refused");
  expect(calls[0]?.slice(1)).toEqual(["hub", "upgrade", "--bundle", bundle, "--stage-only"]);
  const compose = ["docker", "compose", "-f", "my compose.yml"];
  const exec = [...compose, "exec", "-T", "hub"];
  expect(() => stageBundle(bundle, "my compose.yml", record)).toThrow("refused");
  const staging = calls[1]?.at(-1) ?? "";
  expect(staging).toStartWith("/data/.bundle-");
  expect(calls.slice(2)).toEqual([
    [...compose, "cp", bundle, `hub:${staging}/`],
    [...exec, "cove", "hub", "upgrade", "--bundle", `${staging}/1.2.3`, "--stage-only"],
    [...exec, "rm", "-rf", staging],
  ]);
});

test("dispatch tags advance numerically and reject overwrites and non-numeric input", () => {
  expect(tagVersion([])).toBe("0.1.1");
  const tags = ["v1.8.12", "v1.8.9", "v1.9.0-beta", "4.0.0", "vnext"];
  expect(tagVersion(tags)).toBe("1.8.13");
  expect(tagVersion(tags, "2.0.0")).toBe("2.0.0");
  for (const version of ["1.8.12", "1.2", "0.1.0-alpha", "v1.0.0", "1.2.3\n", "9007199254740992.0.0"]) expect(() => tagVersion(tags, version)).toThrow();
});

test("the standalone executable prints the complete notices from any working directory", () => {
  using f = fixture();
  const file = join(f.dir, "cove");
  const build = Bun.spawnSync([process.execPath, "build", "--conditions=source", "--compile", join(root, "backend/src/cli.ts"), "--outfile", file], { cwd: f.dir });
  expect(build.exitCode, build.stderr.toString()).toBe(0);
  const result = Bun.spawnSync([file, "notices"], { cwd: f.dir });
  expect(result.exitCode, result.stderr.toString()).toBe(0);
  const notices = readFileSync(join(root, "THIRD_PARTY_NOTICES.md"));
  expect(notices.length).toBeGreaterThan(0);
  expect(result.stdout).toEqual(notices);
});

test("release assets include the notices, pinned installer and matching digests", () => {
  using f = fixture();
  const signer = releaseSigner({ HOME: f.dir });
  const dest = join(f.dir, "assets");
  releaseAttachments(dest, "2.1.0", signer, (target, file) => writeFileSync(file, target));
  const files = readdirSync(dest).sort();
  expect(files).toEqual(
    ["Dockerfile.hub", "install-hub.sh", "manifest.json", "THIRD_PARTY_NOTICES.md", ...RELEASE_TARGETS.flatMap((t) => ["cove-" + t, "cove-" + t + ".sig", "cove-" + t + ".sshsig"])].sort(),
  );
  expect(readFileSync(join(dest, "THIRD_PARTY_NOTICES.md"))).toEqual(readFileSync(join(root, "THIRD_PARTY_NOTICES.md")));
  expect(readFileSync(join(dest, "Dockerfile.hub"), "utf8")).toMatch(/^COPY (?:--\S+ )*THIRD_PARTY_NOTICES\.md \/app\/THIRD_PARTY_NOTICES\.md$/m);
  const manifest = JSON.parse(readFileSync(join(dest, "manifest.json"), "utf8"));
  expect(manifest.version).toBe("2.1.0");
  for (const file of files.filter((f) => f !== "manifest.json")) {
    const bytes = readFileSync(join(dest, file));
    expect(manifest.files[file]).toEqual({ size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") });
  }
  const installer = readFileSync(join(dest, "install-hub.sh"), "utf8");
  expect(installer).toContain(signer.spki);
  expect(installer).not.toMatch(/@[A-Z_]+@/);
  expect(() => releaseAttachments(dest, "2.1.0", signer)).toThrow("new directory");
});

test("backend:dist verifies Developer ID on both Mac targets before signing and hashing the final bytes", () => {
  using f = fixture();
  const signer = releaseSigner({ HOME: f.dir });
  const publicKey = createPublicKey({ key: Buffer.from(signer.spki, "base64"), format: "der", type: "spki" });
  const output = join(f.dir, "assets");
  const keychain = join(f.dir, "temporary signing.keychain-db");
  const hash = "A".repeat(40);
  writeFileSync(keychain, "");
  function fake(tool: string, script: string) {
    writeFileSync(join(f.dir, tool), `#!/bin/sh\nset -eu\n${script}\n`, { mode: 0o700 });
  }
  fake("git", "exit 0");
  fake("bun", 'while [ "$1" != --outfile ]; do shift; done; printf compiled > "$2"');
  fake(
    "security",
    `[ "$5" = "$CSC_KEYCHAIN" ] || exit 1
echo ' 1) ${hash} "Developer ID Application: Example (TEST000001)"'`,
  );
  fake(
    "codesign",
    `
case "$1" in
  --force)
    [ "$2 $3 $4" = "--sign ${hash} --keychain" ] && [ "$5" = "$CSC_KEYCHAIN" ] || exit 1
    [ "$6 $7 $8" = "--identifier org.example.cove.cli --timestamp" ] || exit 2
    printf signed >> "$9" ;;
  --verify)
    [ "$2" = --strict ] && [ "$3" = '-R=identifier "org.example.cove.cli" and anchor apple generic and certificate leaf[subject.OU] = "TEST000001"' ] || exit 3
    echo "$4" >> "$HOME/verified"
    exit "$VERIFY" ;;
  *) exit 4 ;;
esac`,
  );
  function build(extra: NodeJS.ProcessEnv = {}) {
    const env = { HOME: f.dir, PATH: f.dir, GITHUB_ACTIONS: "true", CSC_KEYCHAIN: keychain, DEVELOPMENT_TEAM: "TEST000001", COVE_BUNDLE_ID_PREFIX: "org.example", VERIFY: "0", ...extra };
    return Bun.spawnSync([process.execPath, "--conditions=source", join(import.meta.dir, "backend.ts"), "--dry-run", output, "--version", "1.2.3"], { env });
  }
  expect(build({ CSC_KEYCHAIN: "" }).exitCode).toBe(1);
  expect(build({ DEVELOPMENT_TEAM: "TEST000002" }).exitCode).toBe(1);
  expect(build({ VERIFY: "1" }).exitCode).toBe(1);
  const result = build();
  expect(result.exitCode, result.stderr.toString()).toBe(0);
  const verified = readFileSync(join(f.dir, "verified"), "utf8").trim().split("\n").slice(1);
  expect(verified.map((path) => path.split("/").at(-2)).sort()).toEqual(["macos-arm64", "macos-x64"]);
  const manifest = JSON.parse(readFileSync(join(output, "manifest.json"), "utf8"));
  for (const target of RELEASE_TARGETS) {
    const name = `cove-${target}`;
    const file = join(output, name);
    const bytes = readFileSync(file);
    expect(bytes.toString()).toBe(target.startsWith("macos-") ? "compiledsigned" : "compiled");
    const digest = createHash("sha256").update(bytes).digest();
    expect(verify(null, bytes, publicKey, readFileSync(`${file}.sig`))).toBe(true);
    expect(readFileSync(`${file}.sshsig`, "utf8")).toBe(signer.signSsh(digest));
    expect(manifest.files[name]).toEqual({ size: bytes.length, sha256: digest.toString("hex") });
  }
});
