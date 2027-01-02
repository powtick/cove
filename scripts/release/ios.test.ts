import { expect, test } from "bun:test";
import { generateKeyPairSync, verify } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { APP_NAME, NOTICES } from "./common.js";
import { type ApiRequest, destination, distribute, token } from "./connect.js";
import { archiveArgs, buildIds, checkEntitlements, checkInfo, checkService, exportOptions, iosMode, saveSymbols, uploadArchive } from "./ios.js";
import { projectText, readProject, xcodeSettings } from "./xcode.js";

const bundleId = "org.example.cove";
const version = "0.1.0";

test("archiving, uploading and resuming are distinct operations with required arguments", () => {
  expect(iosMode([])).toEqual({ kind: "release" });
  expect(iosMode(["--check"])).toEqual({ kind: "check" });
  expect(iosMode(["--assign", "1000.1.2"])).toEqual({ kind: "assign", number: "1000.1.2" });
  expect(iosMode(["--archive", "/tmp/ios"])).toEqual({ kind: "archive", dir: "/tmp/ios" });
  expect(iosMode(["--upload", "/tmp/ios"])).toEqual({ kind: "upload", dir: "/tmp/ios" });
  for (const args of [["--archive"], ["--upload"], ["--upload", ""], ["--assign"], ["--check", "--upload"], ["--unknown"]]) expect(() => iosMode(args)).toThrow("Usage");
});

test("the iOS app target copies the repository's notices into its resources", () => {
  const notices = { path: `../${NOTICES}`, buildPhase: "resources" };
  expect(Bun.YAML.parse(projectText())).toHaveProperty(`targets.${APP_NAME}.sources`, expect.arrayContaining([notices]));
});

test("archives and simulator builds pass only the team and app ID as Xcode settings", () => {
  const settings = { DEVELOPMENT_TEAM: "TEST000001", COVE_BUNDLE_ID_PREFIX: "org.example", COVE_ASC_ISSUER_ID: "issuer", COVE_ASC_KEY_PATH: "private" };
  const release = xcodeSettings(settings, true);
  expect(release).toEqual({ team: "TEST000001", bundleId, xcodeArgs: ["DEVELOPMENT_TEAM=TEST000001", `COVE_IOS_BUNDLE_ID=${bundleId}`] });
  expect(xcodeSettings(settings, false)).toEqual(release);
  expect(xcodeSettings({}, false).xcodeArgs).toEqual(["DEVELOPMENT_TEAM=", "COVE_IOS_BUNDLE_ID=local.cove"]);
  expect(() => xcodeSettings({}, true)).toThrow("DEVELOPMENT_TEAM");
  expect(readProject().settings.PRODUCT_BUNDLE_IDENTIFIER).toBe("$(COVE_IOS_BUNDLE_ID:default=local.cove)");
  expect(Bun.YAML.parse(projectText())).not.toHaveProperty("configFiles");
});

test("TestFlight archives include the distribution setting and local checks leave it empty", () => {
  const build = { bundleId, version, number: "6", xcodeArgs: [], team: "TEAM" };
  for (const args of [[], ["--archive", "/tmp/ios"], ["--check"]]) {
    const mode = iosMode(args).kind;
    const flags = archiveArgs("Cove.xcarchive", { ...build, mode });
    expect(flags.filter((arg) => arg.startsWith("COVE_DISTRIBUTION="))).toEqual(mode === "check" ? [] : ["COVE_DISTRIBUTION=testflight"]);
  }
});

test("an automatic upload preserves the verified archive's version and build number", () => {
  const spec = projectText();
  expect(readProject(spec).deploymentTarget).toMatch(/^\d+\.\d+$/);
  expect(() => readProject(spec.replace("name: Cove", "name: Other"))).toThrow();
  expect(() => readProject(spec.replace("ITSAppUsesNonExemptEncryption: NO", "ITSAppUsesNonExemptEncryption: YES"))).toThrow();
  expect(exportOptions("TEAM")).toEqual({
    teamID: "TEAM",
    method: "app-store-connect",
    signingStyle: "automatic",
    destination: "upload",
    manageAppVersionAndBuildNumber: false,
    testFlightInternalTestingOnly: true,
  });
});

test("inspect the archived plist, including its compiled icon, encryption declaration and LAN settings", () => {
  const info = {
    CFBundleIdentifier: bundleId,
    CFBundleDisplayName: "Cove",
    CoveDistribution: "testflight",
    CFBundleShortVersionString: version,
    CFBundleVersion: "6",
    CFBundleIcons: { CFBundlePrimaryIcon: { CFBundleIconName: "AppIcon", CFBundleIconFiles: ["AppIcon60x60"] } },
    ITSAppUsesNonExemptEncryption: false,
    NSAppTransportSecurity: { NSAllowsArbitraryLoads: true },
    NSLocalNetworkUsageDescription: "LAN",
  };
  const build = { bundleId, version, number: "6", mode: iosMode(["--upload", "/tmp/ios"]).kind };
  expect(() => checkInfo(info, build)).not.toThrow();
  expect(() => checkInfo({ ...info, CoveDistribution: "" }, build)).toThrow("CoveDistribution");
  expect(() => checkInfo({ ...info, CoveDistribution: "" }, { ...build, mode: "check" })).not.toThrow();
  expect(() => checkInfo(info, { ...build, mode: "check" })).toThrow("CoveDistribution");
  for (const field of Object.keys(info)) expect(() => checkInfo({ ...info, [field]: undefined }, build)).toThrow();
  expect(() => checkInfo({ ...info, ITSAppUsesNonExemptEncryption: true }, build)).toThrow();
  expect(() => checkInfo(info, { ...build, number: "7" })).toThrow();
});

test("automatic signing uses one counter, one private app group and one shared push group", () => {
  const spec = projectText();
  for (const field of ["COVE_PUSH_GROUP", "NotificationService.entitlements", ".NotificationService", "Automatic", "production"]) {
    expect(() => readProject(spec.replace(field, "invalid"))).toThrow();
  }
});

test("only the host owns production APNs and credentials, both signatures grant the shared push group", () => {
  for (const team of ["TEST000001", ""]) {
    const owner = team ? `${team}.${bundleId}` : bundleId;
    const shared = `${owner}.push`;
    const app = { "aps-environment": "production", "keychain-access-groups": [owner, shared] };
    const service = { "keychain-access-groups": [shared] };
    expect(() => checkEntitlements(app, service, bundleId, team)).not.toThrow();
    expect(() => checkEntitlements({ ...app, "keychain-access-groups": [shared, owner] }, service, bundleId, team)).toThrow();
    expect(() => checkEntitlements(app, app, bundleId, team)).toThrow();
    expect(() => checkEntitlements(app, { "keychain-access-groups": [owner] }, bundleId, team)).toThrow();
    expect(() => checkEntitlements(app, { ...service, "aps-environment": "production" }, bundleId, team)).toThrow();
    for (const value of ["development", "$(COVE_APS_ENVIRONMENT)", "", true, undefined]) {
      expect(() => checkEntitlements({ ...app, "aps-environment": value }, service, bundleId, team)).toThrow("aps-environment");
    }
  }
});

test("the symbols kept are those of the uploaded build, compared by build id", () => {
  const line = (id: string, arch: string, file: string) => `UUID: ${id} (${arch}) ${file}\n`;
  const [one, two] = ["0B3F1C52-6C2E-3B0A-9E51-2F0A6C1D7E11", "9A3F1C52-6C2E-3B0A-9E51-2F0A6C1D7E22"];
  expect(buildIds(line(one, "arm64", "Cove.app/Cove"))).toEqual(buildIds(line(one, "arm64", "Cove.app.dSYM/Contents/Resources/DWARF/Cove")));
  expect(buildIds(line(two, "arm64e", "a") + line(one, "arm64", "a"))).toEqual([`arm64 ${one}`, `arm64e ${two}`]);
  expect(buildIds("warning: no debug symbols")).toEqual([]);
  const calls: string[][] = [];
  const dir = mkdtempSync(join(tmpdir(), "cove-symbols-"));
  const zip = saveSymbols("/a/Cove.xcarchive", join(dir, "symbols"), "1.2.3", "1000.42.1", (command, args) => {
    calls.push([command, ...args]);
    return "";
  });
  rmSync(dir, { recursive: true });
  expect(zip).toEndWith("/symbols/Cove-iOS-1.2.3-1000.42.1.dSYMs.zip");
  expect(calls).toEqual([["ditto", "-c", "-k", "--norsrc", "--keepParent", "/a/Cove.xcarchive/dSYMs", zip]]);
});

test("an archive must embed the matching service with the same version and build", () => {
  const build = { bundleId, version, number: "6" };
  const info = {
    CFBundleIdentifier: `${bundleId}.NotificationService`,
    CFBundleShortVersionString: version,
    CFBundleVersion: "6",
    CFBundleExecutable: "NotificationService",
    NSExtension: { NSExtensionPointIdentifier: "com.apple.usernotifications.service", NSExtensionPrincipalClass: "NotificationService.NotificationService" },
  };
  expect(() => checkService(info, build)).not.toThrow();
  for (const field of Object.keys(info)) expect(() => checkService({ ...info, [field]: undefined }, build)).toThrow();
  expect(() => checkService(info, { ...build, number: "7" })).toThrow();
  expect(() => checkService(info, { ...build, bundleId: "other" })).toThrow();
});

test("the team token is ES256 with a raw signature and a short lifetime", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const key = { id: "TEST", issuer: "issuer", path: "/path with spaces/key.p8", privateKey };
  const calls: string[][] = [];
  const execute = (command: string, args: string[]) => {
    calls.push([command, ...args]);
    return "";
  };
  uploadArchive("app.xcarchive", "options.plist", "export", undefined, execute);
  uploadArchive("app.xcarchive", "options.plist", "export", key, execute);
  const upload = ["xcodebuild", "-exportArchive", "-archivePath", "app.xcarchive", "-exportOptionsPlist", "options.plist", "-exportPath", "export", "-allowProvisioningUpdates"];
  expect(calls).toEqual([upload, [...upload, "-authenticationKeyPath", key.path, "-authenticationKeyID", key.id, "-authenticationKeyIssuerID", key.issuer]]);
  const jwt = token(key, 100);
  const [header, payload, signature] = jwt.split(".");
  expect(JSON.parse(Buffer.from(header!, "base64url").toString())).toEqual({ alg: "ES256", kid: "TEST", typ: "JWT" });
  expect(JSON.parse(Buffer.from(payload!, "base64url").toString())).toEqual({ iss: "issuer", aud: "appstoreconnect-v1", iat: 100, exp: 700 });
  const raw = Buffer.from(signature!, "base64url");
  expect(raw.length).toBe(64);
  expect(verify("sha256", Buffer.from(`${header}.${payload}`), { key: publicKey, dsaEncoding: "ieee-p1363" }, raw)).toBe(true);
});

function readOnly(get: ApiRequest["get"]): ApiRequest {
  return {
    get,
    post: async () => {
      throw new Error("Unexpected App Store Connect write");
    },
  };
}

const target = { app: "app-id", group: "internal", automatic: false };
const group = { id: "internal", attributes: { isInternalGroup: true, hasAccessToAllBuilds: false } };
const external = { id: "external", attributes: { isInternalGroup: false, hasAccessToAllBuilds: true } };

test("resolve only existing internal groups for this app, with explicit selection when ambiguous", async () => {
  const records = { data: [{ id: target.app, attributes: { bundleId } }] };
  const lookup = readOnly(async (path, filters, limit) => {
    if (path === "apps") {
      expect(limit).toBe(2);
      expect(filters).toEqual({ bundleId });
      return records;
    }
    expect(path).toBe("betaGroups");
    expect(limit).toBe(200);
    expect(filters.app).toBe(target.app);
    expect(filters.isInternalGroup).toBe("true");
    return { data: [external, group, { ...group, id: "second" }] };
  });
  await expect(destination(lookup, bundleId)).rejects.toThrow("COVE_ASC_GROUP_ID");
  await expect(destination(lookup, bundleId, "external")).rejects.toThrow("No matching internal");
  expect(await destination(lookup, bundleId, group.id)).toEqual(target);
  await expect(
    destination(
      readOnly(async () => ({ data: [] })),
      bundleId,
    ),
  ).rejects.toThrow("No App Store Connect app");
});

function clock() {
  let elapsed = 0;
  return {
    now: () => elapsed,
    wait: async (ms: number) => {
      elapsed += ms;
    },
  };
}

const ready = { id: "build-id", attributes: { version: "6", processingState: "VALID", expired: false } };

test("wait for this version, assign exactly once and confirm group visibility", async () => {
  let reads = 0;
  let writes = 0;
  const request: ApiRequest = {
    async post(path, body) {
      expect(path).toBe("builds/build-id/relationships/betaGroups");
      expect(body).toEqual({ data: [{ type: "betaGroups", id: target.group }] });
      writes++;
    },
    async get(path, filters, limit) {
      expect(path).toBe("builds");
      expect(limit).toBe(2);
      expect(filters).toMatchObject({ app: target.app, "preReleaseVersion.platform": "IOS", "preReleaseVersion.version": version, version: "6" });
      if (filters.betaGroups) {
        expect(filters.betaGroups).toBe(target.group);
        return { data: reads >= 5 ? [ready] : [] };
      }
      reads++;
      if (reads === 1) return { data: [] };
      if (reads === 2) return { data: [{ ...ready, attributes: { ...ready.attributes, processingState: "PROCESSING" } }] };
      return { data: [ready] };
    },
  };
  await distribute(request, target, version, "6", clock());
  expect(writes).toBe(1);
  expect(reads).toBe(5);
});

test("automatic distribution and already assigned builds require no write", async () => {
  const lookup = readOnly(async () => ({ data: [ready] }));
  await distribute(lookup, target, version, "6", clock());
  await distribute(lookup, { ...target, automatic: true }, version, "6", clock());
});

test("automatic distribution waits for this build to appear in the selected group without posting", async () => {
  let checks = 0;
  const lookup = readOnly(async (_resource, filters) => {
    if (filters.betaGroups) {
      expect(filters.betaGroups).toBe(target.group);
      checks++;
      if (checks === 1) return { data: [] };
    }
    return { data: [ready] };
  });
  await distribute(lookup, { ...target, automatic: true }, version, "6", clock());
  expect(checks).toBe(2);
});

test("a failed, wrong, expired or missing build cannot be distributed", async () => {
  for (const change of [{ processingState: "FAILED" }, { processingState: "INVALID" }, { version: "5" }, { expired: true }]) {
    const request = readOnly(async () => ({ data: [{ ...ready, attributes: { ...ready.attributes, ...change } }] }));
    await expect(distribute(request, target, version, "6", clock())).rejects.toThrow();
  }
  await expect(
    distribute(
      readOnly(async () => ({ data: [] })),
      target,
      version,
      "6",
      clock(),
    ),
  ).rejects.toThrow("Timed out");
});

test("an ambiguous build result prevents assignment on either lookup", async () => {
  for (const inGroup of [false, true]) {
    const request = readOnly(async (_resource, filters) => ({
      data: Boolean(filters.betaGroups) === inGroup ? [ready, { ...ready, id: "another" }] : [ready],
    }));
    await expect(distribute(request, target, version, "6", clock())).rejects.toThrow("App Store Connect returned multiple matching builds.");
  }
});
