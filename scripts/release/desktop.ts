import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CONNECT_LINK_SCHEME } from "@cove/backend/ops";
import { desktopAsset } from "@cove/backend/release";
import { z } from "zod";
import { appBuild } from "./app-version.js";
import { publishDesktop, verifyAppNotices, withBuildDirectory } from "./artifacts.js";
import { APP_NAME, apiKey, entrypoint, icon, identifiers, issuerHelp, loadConfig, MIN_MACOS, NOTICES, releaseConfigPath, root, run, type Settings, writePlist } from "./common.js";

const desktop = join(root, "desktop");
const localWarning = "Ad-hoc signed, local testing only. No notarization.";

const desktopPackage = z.object({ version: z.literal("0.0.0"), description: z.string(), type: z.literal("module") });
const notarization = z.object({ id: z.string().min(1), status: z.string().min(1) });

function parseJson<T>(text: string, schema: z.ZodType<T>, message: string): T {
  try {
    return schema.parse(JSON.parse(text));
  } catch {
    throw new Error(message);
  }
}

export function readDesktopPackage(text: string) {
  return parseJson(text, desktopPackage, "Invalid desktop/package.json. Check development version, description and type.");
}

export function checkNotarization(text: string): void {
  const { status, id } = parseJson(text, notarization, "Unexpected notarytool output. Check xcrun notarytool log.");
  if (status !== "Accepted") throw new Error(`Notarization ${status} (submission ${id}). Check xcrun notarytool log.`);
}

export function developerId(identities: string, team: string, selected?: string): string {
  const matches = new Set<string>();
  for (const [, hash, name] of identities.matchAll(/([A-F0-9]{40}) "(Developer ID Application: [^"]+)"/g)) {
    if (hash && name?.endsWith(` (${team})`) && (!selected || selected === name || selected === hash)) matches.add(hash);
  }
  const [identity] = matches;
  if (!identity && Bun.env.GITHUB_ACTIONS === "true") throw new Error("Developer ID Application missing for the configured team in the temporary keychain. Check DEVELOPMENT_TEAM and the .p12.");
  if (!identity) throw new Error("Developer ID Application missing for the configured team. Check COVE_DEVELOPER_ID and import a certificate with its private key, or use --local.");
  if (matches.size !== 1) {
    if (Bun.env.GITHUB_ACTIONS === "true") throw new Error("Multiple Developer ID Application identities. Export a single signing identity for the release environment.");
    throw new Error(`Multiple Developer ID Application identities. Set COVE_DEVELOPER_ID in ${releaseConfigPath()} to the certificate SHA-1 from security find-identity -v -p codesigning.`);
  }
  return identity;
}

function signingIdentity(settings: Settings, keychain?: string) {
  if (Bun.env.GITHUB_ACTIONS === "true" && (!keychain || !existsSync(keychain))) throw new Error("Missing temporary signing keychain. Check the signing step output.");
  const args = ["find-identity", "-v", "-p", "codesigning"];
  if (keychain) args.push(keychain);
  const identities = run("security", args, { capture: true });
  return developerId(identities, settings.DEVELOPMENT_TEAM!, settings.COVE_DEVELOPER_ID);
}

function makeIcon(dir: string): string {
  const set = join(dir, `${APP_NAME}.iconset`);
  const icns = join(dir, `${APP_NAME}.icns`);
  mkdirSync(set, { recursive: true });
  for (const size of [16, 32, 128, 256, 512]) {
    for (const scale of [1, 2]) {
      const name = `icon_${size}x${size}${scale === 2 ? "@2x" : ""}.png`;
      run("sips", ["-Z", String(size * scale), icon, "--out", join(set, name)], { capture: true });
    }
  }
  run("iconutil", ["-c", "icns", set, "-o", icns]);
  return icns;
}

export function entitlements(local: boolean) {
  return {
    "com.apple.security.cs.allow-jit": true,
    ...(local ? { "com.apple.security.cs.disable-library-validation": true } : {}),
  };
}

export function notaryAuth(settings: Settings, home?: string): string[] | undefined {
  const profile = settings.COVE_NOTARY_PROFILE?.trim();
  if (profile) return ["--keychain-profile", profile];
  const key = apiKey(settings, home);
  return key && ["--key", key.path, "--key-id", key.id, "--issuer", key.issuer];
}

export function notarizeAndZip(dmg: string, app: string, auth: string[], zip: string, check: string, execute = run): void {
  // Apple issues a ticket for the outer image and for the app inside it in a single submission.
  console.log("Waiting for Apple notarization…");
  const output = execute("xcrun", ["notarytool", "submit", dmg, ...auth, "--wait", "--output-format", "json"], { capture: "tee" });
  checkNotarization(output);
  for (const artifact of [dmg, app]) {
    execute("xcrun", ["stapler", "staple", artifact]);
    execute("xcrun", ["stapler", "validate", artifact]);
  }
  execute("spctl", ["--assess", "--type", "execute", "--verbose", app]);
  // A builder zip would precede stapling. Check the actual bundle Squirrel will unpack.
  execute("ditto", ["-c", "-k", "--sequesterRsrc", "--keepParent", app, zip]);
  execute("ditto", ["-x", "-k", zip, check]);
  const copy = join(check, `${APP_NAME}.app`);
  execute("codesign", ["--verify", "--deep", "--strict", copy]);
  execute("xcrun", ["stapler", "validate", copy]);
  execute("spctl", ["--assess", "--type", "execute", "--verbose", copy]);
}

type Mode = { kind: "local" } | { kind: "sign-only" } | { kind: "release"; auth: string[] };
const FLAGS = ["--local", "--sign-only", "--release"] as const;
const suffixes = { local: "-local", "sign-only": "-unnotarized", release: "" };

export function parseMode(args: string[], settings: Settings): Mode {
  const [flag] = args;
  const [local, signOnly, release] = FLAGS;
  if (args.length > 1 || (flag !== undefined && !FLAGS.some((option) => option === flag))) throw new Error(`Usage: bun run desktop:dist [${FLAGS.join(" | ")}]`);
  if (flag === local) return { kind: "local" };
  if (flag === signOnly) return { kind: "sign-only" };
  const auth = notaryAuth(settings);
  if (auth) return { kind: "release", auth };
  if (flag === release) throw new Error(`Set COVE_NOTARY_PROFILE after xcrun notarytool store-credentials, or use a team API key. ${issuerHelp}`);
  return { kind: "local" };
}

export function outputPlan(version: string, number: string, kind: Mode["kind"]) {
  const suffix = suffixes[kind];
  const release = kind === "release";
  const name = release ? `${APP_NAME}-${version}-arm64` : `${APP_NAME}-${version}-${number}-arm64${suffix}`;
  const output = join(desktop, "dist", name);
  return { name, output, pending: `${output}.pending`, updates: release };
}

function build(mode: Mode, settings: Settings): Promise<void> {
  const local = mode.kind === "local";
  const pkg = readDesktopPackage(readFileSync(join(desktop, "package.json"), "utf8"));
  const { version, number } = appBuild(Bun.env, mode.kind === "release" ? undefined : { version: pkg.version, number: "1" });
  const { description, type } = pkg;
  const appId = identifiers(settings, !local).desktop;
  // electron-builder reads CSC_KEYCHAIN itself. Use the same scope for discovery and the DMG.
  const keychain = local ? undefined : Bun.env.CSC_KEYCHAIN;
  const identity = local ? "-" : signingIdentity(settings, keychain);
  if (local) console.warn(localWarning);
  const { name, output, pending, updates } = outputPlan(version, number, mode.kind);
  return withBuildDirectory(pending, (work) => {
    const staged = join(work, "out");
    const dir = join(work, "bundle");
    mkdirSync(dir);
    const config = join(dir, "builder.json");
    const plist = join(dir, "entitlements.plist");
    writePlist(plist, entitlements(local));

    run("bun", ["run", "build", "--outDir", staged], { cwd: desktop, env: { ...Bun.env, COVE_UPDATES: String(updates) } });
    // Give the staged app its own entry point and name, independent of the workspace package.
    writeFileSync(join(staged, "package.json"), JSON.stringify({ name: "cove", productName: APP_NAME, author: APP_NAME, version, description, type, main: "main/index.js" }));
    writeFileSync(
      config,
      JSON.stringify({
        appId,
        productName: APP_NAME,
        buildVersion: number,
        directories: { app: staged, output: dir },
        files: ["main/**", "preload/**", "renderer/**"],
        extraResources: [{ from: join(root, NOTICES), to: NOTICES }],
        asar: true,
        beforeBuild: join(import.meta.dir, "bundled.mjs"),
        forceCodeSigning: true,
        protocols: [{ name: APP_NAME, schemes: [CONNECT_LINK_SCHEME] }],
        mac: {
          category: "public.app-category.developer-tools",
          minimumSystemVersion: MIN_MACOS,
          icon: makeIcon(dir),
          type: "distribution",
          identity,
          hardenedRuntime: true,
          // These data files are sealed by the enclosing bundle. Signing them as standalone
          // executables adds hundreds of timestamp requests and fragile xattr signatures (TN2206).
          signIgnore: "/Resources/(?:[^/]+\\.lproj/)?[^/]+\\.(?:asar|icns|pak|dat|nib|bin|md)$",
          entitlements: plist,
          entitlementsInherit: plist,
          notarize: false,
          extendInfo: { NSLocalNetworkUsageDescription: "Connect to your Cove hub on the local network" },
        },
        dmg: { artifactName: `${name}.dmg`, sign: false, writeUpdateInfo: false },
      }),
    );
    run("bun", ["run", "electron-builder", "--config", config, "--mac", "dmg", "--arm64", "--publish", "never"], { cwd: desktop });
    const app = join(dir, `mac-arm64/${APP_NAME}.app`);
    const dmg = join(dir, `${name}.dmg`);
    verifyAppNotices(app, "macos");
    run("codesign", ["--verify", "--deep", "--strict", app]);
    run("codesign", ["--sign", identity, ...(keychain ? ["--keychain", keychain] : []), "--identifier", `${appId}.dmg`, ...(local ? [] : ["--timestamp"]), dmg]);
    run("codesign", ["--verify", "--strict", dmg]);
    const zip = desktopAsset(version);
    if (mode.kind === "release") notarizeAndZip(dmg, app, mode.auth, join(dir, zip), join(work, "verify"), run);
    const publishedDmg = publishDesktop(dir, output, mode.kind === "release" ? zip : undefined);
    if (mode.kind === "release" && Bun.env.GITHUB_ACTIONS === "true" && Bun.env.GITHUB_OUTPUT) {
      appendFileSync(Bun.env.GITHUB_OUTPUT, `dmg=${publishedDmg}\nzip=${join(output, zip)}\n`);
    }
    if (mode.kind === "sign-only") console.warn("Developer ID signed, not notarized. For local verification only.");
    console.log(`${output}/mac-arm64/${APP_NAME}.app\n${publishedDmg}`);
  });
}

if (import.meta.main)
  await entrypoint("Packaging failed.", (args) => {
    const settings = loadConfig();
    const mode = parseMode(args, settings);
    if (!args.length && mode.kind === "local") console.warn(`No notary credentials. Set COVE_NOTARY_PROFILE or use a team API key. ${issuerHelp}`);
    return build(mode, settings);
  });
