import { accessSync, appendFileSync, mkdirSync, renameSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { z } from "zod";
import { appBuild } from "./app-version.js";
import { publishArchive, verifyAppNotices, withBuildDirectory } from "./artifacts.js";
import { APP_NAME, type ApiKey, apiKey, entrypoint, icon, issuerHelp, loadConfig, run, writePlist } from "./common.js";
import { connect, destination, distribute } from "./connect.js";
import { APPLE_DIR, buildProject, IOS_PENDING, readProject, xcodeSettings } from "./xcode.js";

const [CHECK, ASSIGN, ARCHIVE, UPLOAD] = ["--check", "--assign", "--archive", "--upload"] as const;
const USAGE = `Usage: bun run ios:testflight [${CHECK} | ${ASSIGN} <build number> | ${ARCHIVE} <directory> | ${UPLOAD} <directory>]`;

export function iosMode(args: string[]) {
  const [mode, value] = args;
  if (!args.length) return { kind: "release" } as const;
  if (mode === CHECK && args.length === 1) return { kind: "check" } as const;
  if (args.length !== 2 || !value) throw new Error(USAGE);
  if (mode === ASSIGN) return { kind: "assign", number: value } as const;
  if (mode === ARCHIVE || mode === UPLOAD) return { kind: mode === ARCHIVE ? "archive" : "upload", dir: resolve(value) } as const;
  throw new Error(USAGE);
}

interface Build {
  bundleId: string;
  version: string;
  number: string;
}

const TESTFLIGHT = "testflight";
type ArchiveBuild = Build & { mode: ReturnType<typeof iosMode>["kind"] };

export function checkInfo(value: unknown, { bundleId, version, number, mode }: ArchiveBuild): void {
  z.object({
    CFBundleIdentifier: z.literal(bundleId),
    CFBundleDisplayName: z.literal(APP_NAME),
    CoveDistribution: z.literal(mode === "check" ? "" : TESTFLIGHT),
    CFBundleShortVersionString: z.literal(version),
    CFBundleVersion: z.literal(number),
    CFBundleIcons: z.object({ CFBundlePrimaryIcon: z.object({ CFBundleIconName: z.literal("AppIcon"), CFBundleIconFiles: z.array(z.string()).min(1) }) }),
    ITSAppUsesNonExemptEncryption: z.literal(false),
    NSAppTransportSecurity: z.object({ NSAllowsArbitraryLoads: z.literal(true) }),
    NSLocalNetworkUsageDescription: z.string().min(1),
  }).parse(value);
}

export function checkService(value: unknown, { bundleId, version, number }: Build): void {
  z.object({
    CFBundleIdentifier: z.literal(`${bundleId}.NotificationService`),
    CFBundleShortVersionString: z.literal(version),
    CFBundleVersion: z.literal(number),
    CFBundleExecutable: z.literal("NotificationService"),
    NSExtension: z.object({
      NSExtensionPointIdentifier: z.literal("com.apple.usernotifications.service"),
      NSExtensionPrincipalClass: z.literal("NotificationService.NotificationService"),
    }),
  }).parse(value);
}

export function checkEntitlements(app: unknown, service: unknown, bundleId: string, team: string): void {
  const owner = team ? `${team}.${bundleId}` : bundleId;
  const shared = z.literal(`${owner}.push`);
  z.object({
    "aps-environment": z.literal("production"),
    "keychain-access-groups": z.tuple([z.literal(owner), shared]),
  }).parse(app);
  z.object({
    "aps-environment": z.never().optional(),
    "keychain-access-groups": z.tuple([shared]),
  }).parse(service);
}

function signedEntitlements(work: string, bundle: string): unknown {
  // codesign leaves the existing file alone when the two targets share an output path.
  const entitlements = join(work, `${basename(bundle)}.entitlements.plist`);
  run("codesign", ["--display", "--xml", "--entitlements", entitlements, bundle]);
  return readPlist(entitlements);
}

function readPlist(path: string): unknown {
  return JSON.parse(run("plutil", ["-convert", "json", "-o", "-", path], { capture: true }));
}

export function exportOptions(team: string) {
  return { method: "app-store-connect", destination: "upload", teamID: team, signingStyle: "automatic", manageAppVersionAndBuildNumber: false, testFlightInternalTestingOnly: true };
}

function xcodeAuth(key?: ApiKey): string[] {
  if (!key) return ["-allowProvisioningUpdates"];
  return ["-allowProvisioningUpdates", "-authenticationKeyPath", key.path, "-authenticationKeyID", key.id, "-authenticationKeyIssuerID", key.issuer];
}

export function uploadArchive(path: string, options: string, output: string, key?: ApiKey, execute = run): void {
  execute("xcodebuild", ["-exportArchive", "-archivePath", path, "-exportOptionsPlist", options, "-exportPath", output, ...xcodeAuth(key)], { cwd: APPLE_DIR });
}

export function archiveArgs(path: string, build: ArchiveBuild & ReturnType<typeof xcodeSettings>) {
  const { version, number } = build;
  return [
    "-archivePath",
    path,
    ...build.xcodeArgs,
    `MARKETING_VERSION=${version}`,
    `CURRENT_PROJECT_VERSION=${number}`,
    ...(build.mode === "check" ? [] : [`COVE_DISTRIBUTION=${TESTFLIGHT}`]),
    "CODE_SIGN_IDENTITY=-",
    "AD_HOC_CODE_SIGNING_ALLOWED=YES",
    "PROVISIONING_PROFILE_REQUIRED=NO",
    "PROVISIONING_PROFILE_SUPPORTED=NO",
  ];
}

/** The architectures and ids `dwarfdump --uuid` prints for a binary or its symbols. */
export function buildIds(text: string): string[] {
  return [...text.matchAll(/^UUID: ([0-9A-F-]{36}) \((\w+)\)/gm)].map(([, id, arch]) => `${arch} ${id}`).sort();
}

/** Crash reports name the build id of each binary. Only the symbols of the same build turn their addresses into lines. */
function verifySymbols(path: string, bundle: string, name: string): void {
  const symbols = join(path, "dSYMs", `${basename(bundle)}.dSYM`, "Contents/Resources/DWARF", name);
  const [binary, kept] = [join(bundle, name), symbols].map((file) => buildIds(run("dwarfdump", ["--uuid", file], { capture: true })));
  if (!binary?.length || String(binary) !== String(kept)) throw new Error(`The archive's symbols do not match ${basename(bundle)}.`);
}

/** Packs the symbols of the uploaded build, so that a later crash report can be read. */
export function saveSymbols(path: string, dir: string, version: string, number: string, execute = run): string {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const zip = join(dir, `${APP_NAME}-iOS-${version}-${number}.dSYMs.zip`);
  execute("ditto", ["-c", "-k", "--norsrc", "--keepParent", join(path, "dSYMs"), zip]);
  return zip;
}

function archive(work: string, build: ArchiveBuild & ReturnType<typeof xcodeSettings>): string {
  const { version, number } = build;
  const properties = run("sips", ["-g", "pixelWidth", "-g", "pixelHeight", "-g", "hasAlpha", icon], { capture: true });
  if (!properties.includes("pixelWidth: 1024") || !properties.includes("pixelHeight: 1024") || !properties.includes("hasAlpha: no")) {
    throw new Error("AppIcon.png must be an opaque 1024 × 1024 PNG.");
  }
  const path = join(work, `${APP_NAME}-${version}-${number}${build.mode === "check" ? "-check" : ""}.xcarchive`);
  // Xcode expands each target's entitlements into its ad-hoc signature. Export re-signs for distribution.
  // A development profile would require a registered device.
  buildProject(work, "archive", "Release", "generic/platform=iOS", archiveArgs(path, build));
  verifyArchive(work, path, build);
  return path;
}

function verifyArchive(work: string, path: string, build: ArchiveBuild & { team: string }) {
  const { bundleId, version, number } = build;
  const app = join(path, "Products/Applications", `${APP_NAME}.app`);
  const service = join(app, "PlugIns/NotificationService.appex");
  verifyAppNotices(app, "ios");
  checkInfo(readPlist(join(app, "Info.plist")), build);
  checkService(readPlist(join(service, "Info.plist")), build);
  accessSync(join(service, "NotificationService"));
  verifySymbols(path, app, APP_NAME);
  verifySymbols(path, service, "NotificationService");
  for (const bundle of [app, service]) {
    accessSync(join(bundle, "Assets.car"));
    accessSync(join(bundle, "zh-Hans.lproj/Localizable.strings"));
  }
  checkEntitlements(signedEntitlements(work, app), signedEntitlements(work, service), bundleId, build.team);
  console.log(`Verified ${bundleId} ${version} (${number}), app metadata, third-party notices, embedded NotificationService, catalogs, production APNs and signed keychain groups in ${path}.`);
}

async function release(args: string[]): Promise<void> {
  const mode = iosMode(args);
  const check = mode.kind === "check";
  const resume = mode.kind === "assign";
  const { settings: project } = readProject();
  const settings = loadConfig();
  const local = check ? { version: project.MARKETING_VERSION, number: project.CURRENT_PROJECT_VERSION } : undefined;
  const build = { mode: mode.kind, ...xcodeSettings(settings, !check), ...appBuild(Bun.env, local, resume ? mode.number : undefined) };
  const { bundleId, version, number } = build;
  if (check) {
    await withBuildDirectory(IOS_PENDING, (work) => publishArchive(work, archive(work, build)));
    console.log("Ad-hoc signed archive only. No upload.");
    return;
  }
  if (mode.kind === "archive") {
    // Split the same flow at the archive boundary so other builds can fail
    // without starting a TestFlight upload.
    await withBuildDirectory(IOS_PENDING, (work) => {
      const path = archive(work, build);
      mkdirSync(mode.dir, { mode: 0o700 });
      renameSync(path, join(mode.dir, `${APP_NAME}.xcarchive`));
    });
    return;
  }
  const key = apiKey(settings);
  if (!key && (Bun.env.GITHUB_ACTIONS === "true" || resume || settings.COVE_ASC_GROUP_ID)) throw new Error(`TestFlight group assignment requires an API key. ${issuerHelp}`);
  const request = key && connect(key);
  const distribution = request && { request, target: await destination(request, bundleId, settings.COVE_ASC_GROUP_ID) };
  async function verifyDistribution(): Promise<void> {
    if (!distribution) {
      console.log(`Uploaded ${version} (${number}). Check processing and the internal group in App Store Connect → TestFlight. Group membership was not verified.`);
      return;
    }
    console.log(`Waiting for App Store Connect to process ${version} (${number})…`);
    const { target } = distribution;
    await distribute(distribution.request, target, version, number, { now: Date.now, wait });
    console.log(`TestFlight ${version} (${number}) — internal group ${target.group} (membership verified).`);
  }
  if (resume) return verifyDistribution();
  await withBuildDirectory(IOS_PENDING, async (work) => {
    const options = join(work, "ExportOptions.plist");
    if (!key) console.log(`Using Xcode's Apple Account (Xcode → Settings → Apple Accounts). Enable automatic group distribution in TestFlight or assign manually. ${issuerHelp}`);
    const path = mode.kind === "upload" ? join(mode.dir, `${APP_NAME}.xcarchive`) : archive(work, build);
    if (mode.kind === "upload") verifyArchive(work, path, build);
    writePlist(options, exportOptions(build.team));
    console.log(`Uploading ${version} (${number}) to internal TestFlight…`);
    if (key) console.log(`After upload, resume group assignment with COVE_APP_VERSION=${version} bun run ios:testflight ${ASSIGN} ${number}.`);
    uploadArchive(path, options, join(work, `upload-${number}`), key);
    if (Bun.env.COVE_IOS_SYMBOLS) saveSymbols(path, Bun.env.COVE_IOS_SYMBOLS, version, number);
    await verifyDistribution();
    if (mode.kind !== "upload") publishArchive(work, path);
    if (Bun.env.GITHUB_ACTIONS === "true" && Bun.env.GITHUB_OUTPUT) appendFileSync(Bun.env.GITHUB_OUTPUT, `build=${number}\n`);
  });
}

if (import.meta.main) await entrypoint("TestFlight release failed.", release);
