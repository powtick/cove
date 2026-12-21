import { expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { mkdirSync, mkdtempSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { apiKey, identifiers, issuerHelp, loadConfig, parseConfig, releaseConfigPath } from "./common.js";
import { checkNotarization, entitlements, notarizeAndZip, notaryAuth, outputPlan, parseMode, readDesktopPackage } from "./desktop.js";
import { developerId } from "./signing.js";

const emptyHome = join(import.meta.dir, "missing-home");

test("a local build needs no key, partial release credentials cannot fall back to ad-hoc", () => {
  expect(apiKey({}, emptyHome)).toBeUndefined();
  expect(() => apiKey({ COVE_ASC_KEY_PATH: "private" }, emptyHome)).toThrow("Set COVE_ASC");
  expect(() => apiKey({ COVE_ASC_KEY_PATH: "private", COVE_ASC_KEY_ID: "ID", COVE_ASC_ISSUER_ID: "issuer" })).toThrow("Issuer ID");
});

test("only an unambiguous Developer ID Application identity can sign a distribution", () => {
  const hash = "A".repeat(40);
  const other = ` 1) ${hash} "Apple Development: Developer (TEAM)"\n 2) ${hash} "Developer ID Installer: Developer (TEAM)"`;
  const identity = ` 3) ${hash} "Developer ID Application: Developer (TEAM)"`;
  expect(() => developerId(identity, "OTHER")).toThrow("Developer ID Application missing");
  const two = [identity, identity.replace(hash, "B".repeat(40))].join("\n");
  expect(developerId(two, "TEAM", hash)).toBe(hash);
  expect(developerId(identity, "TEAM", "Developer ID Application: Developer (TEAM)")).toBe(hash);
  expect(() => developerId(other, "TEAM")).toThrow("Developer ID Application missing");
  expect(developerId([other, identity, identity].join("\n"), "TEAM")).toBe(hash);
  expect(() => developerId([identity, identity.replace(hash, "B".repeat(40))].join("\n"), "TEAM")).toThrow("Multiple");
});

test("library validation is only relaxed on the ad-hoc app and its helpers", () => {
  expect(entitlements(false)).toEqual({ "com.apple.security.cs.allow-jit": true });
  expect(entitlements(true)).toEqual({ "com.apple.security.cs.allow-jit": true, "com.apple.security.cs.disable-library-validation": true });
});

test("a stored notary profile only passes its name to notarytool", () => {
  expect(notaryAuth({ COVE_NOTARY_PROFILE: "cove-notary" })).toEqual(["--keychain-profile", "cove-notary"]);
  expect(notaryAuth({}, emptyHome)).toBeUndefined();
  expect(() => notaryAuth({ COVE_ASC_KEY_ID: "TEST" }, emptyHome)).toThrow("Set COVE_ASC");
});

test("discover a single key, keep explicit selection unambiguous and pass only metadata to Apple tools", () => {
  const home = mkdtempSync(join(tmpdir(), "release-"));
  const folder = join(home, ".appstoreconnect", "private_keys");
  const issuer = "00000000-0000-0000-0000-000000000001";
  const id = "TEST000001";
  const path = join(folder, `AuthKey_${id}.p8`);
  try {
    mkdirSync(folder, { recursive: true });
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    writeFileSync(path, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
    expect(apiKey({}, home)).toBeUndefined();
    const config = { COVE_ASC_ISSUER_ID: issuer };
    const key = apiKey(config, home);
    expect(key?.id).toBe(id);
    expect(notaryAuth(config, home)).toEqual(["--key", key!.path, "--key-id", id, "--issuer", issuer]);
    writeFileSync(join(folder, "another.p8"), "invalid");
    expect(() => apiKey(config, home)).toThrow("COVE_ASC_KEY_PATH");
    expect(apiKey({ ...config, COVE_ASC_KEY_PATH: `~/.appstoreconnect/private_keys/AuthKey_${id}.p8` }, home)?.path).toBe(key?.path);
    expect(apiKey({ ...config, COVE_ASC_KEY_ID: id }, home)?.id).toBe(id);
    expect(() => apiKey({ ...config, COVE_ASC_KEY_ID: "OTHER00001", COVE_ASC_KEY_PATH: path }, home)).toThrow("COVE_ASC_KEY_ID");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("release settings come from one file selected by home, XDG or an explicit override", () => {
  const home = mkdtempSync(join(tmpdir(), "release-config-"));
  const env = { HOME: home };
  const xdg = { ...env, XDG_CONFIG_HOME: join(home, "config dir") };
  const override = { ...xdg, COVE_RELEASE_CONFIG: "~/other team.xcconfig" };
  try {
    expect(identifiers(loadConfig(env), false).desktop).toBe("local.cove.desktop");
    expect(loadConfig({ ...env, COVE_NOTARY_PROFILE: "profile" })).toEqual({ COVE_NOTARY_PROFILE: "profile" });
    expect(releaseConfigPath({ ...env, COVE_RELEASE_CONFIG: "relative.xcconfig" })).toBe(resolve("relative.xcconfig"));
    const defaultPath = join(home, ".config", "cove", "release.xcconfig");
    mkdirSync(defaultPath, { recursive: true });
    expect(() => loadConfig(env)).toThrow("Cannot read release configuration");
    rmdirSync(defaultPath);
    writeFileSync(defaultPath, "COVE_BUNDLE_ID_PREFIX = org.default\nCOVE_NOTARY_PROFILE = default");
    expect(loadConfig(env).COVE_BUNDLE_ID_PREFIX).toBe("org.default");
    expect(loadConfig({ ...env, XDG_CONFIG_HOME: "relative" })).toEqual(loadConfig(env));
    expect(loadConfig(xdg)).toEqual({});
    mkdirSync(join(xdg.XDG_CONFIG_HOME, "cove"), { recursive: true });
    writeFileSync(join(xdg.XDG_CONFIG_HOME, "cove", "release.xcconfig"), "COVE_BUNDLE_ID_PREFIX = org.xdg");
    expect(loadConfig(xdg)).toEqual({ COVE_BUNDLE_ID_PREFIX: "org.xdg" });
    expect(() => loadConfig(override)).toThrow("other team.xcconfig");
    const other = join(home, "other team.xcconfig");
    writeFileSync(other, "COVE_BUNDLE_ID_PREFIX = org.other\nCOVE_ASC_ISSUER_ID = file");
    expect(loadConfig(override)).toEqual({ COVE_BUNDLE_ID_PREFIX: "org.other", COVE_ASC_ISSUER_ID: "file" });
    expect(loadConfig({ ...xdg, COVE_RELEASE_CONFIG: other, COVE_ASC_ISSUER_ID: "env" })).toEqual({ COVE_BUNDLE_ID_PREFIX: "org.other", COVE_ASC_ISSUER_ID: "env" });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("both platforms use a single release configuration and cannot sign with a placeholder prefix", () => {
  const empty = parseConfig("// comment\nDEVELOPMENT_TEAM =\nCOVE_BUNDLE_ID_PREFIX =", {});
  const location = Bun.env.GITHUB_ACTIONS === "true" ? "GitHub Actions release environment" : releaseConfigPath();
  expect(issuerHelp).toContain(location);
  expect(() => identifiers(empty, true)).toThrow(location);
  expect(() => identifiers({ DEVELOPMENT_TEAM: "TEST000001" }, true)).toThrow(location);
  expect(identifiers(empty, false)).toEqual({ ios: "local.cove", desktop: "local.cove.desktop", cli: "local.cove.cli" });
  expect(() => identifiers(empty, true)).toThrow("DEVELOPMENT_TEAM");
  expect(() => identifiers({ DEVELOPMENT_TEAM: "lowercase1", COVE_BUNDLE_ID_PREFIX: "org.example" }, true)).toThrow("DEVELOPMENT_TEAM");
  expect(identifiers({ COVE_BUNDLE_ID_PREFIX: "org.my-team" }, false).ios).toBe("org.my-team.cove");
  expect(() => identifiers({ DEVELOPMENT_TEAM: "TEST000001" }, false)).toThrow("COVE_BUNDLE_ID_PREFIX");
  expect(() => identifiers({ COVE_BUNDLE_ID_PREFIX: "org..invalid" }, false)).toThrow("COVE_BUNDLE_ID_PREFIX");
  const config = parseConfig(
    `DEVELOPMENT_TEAM = TEST000001 // local team
  COVE_BUNDLE_ID_PREFIX = org.example
  COVE_ASC_KEY_PATH = ~/directory with spaces/file.p8
  COVE_NOTARY_PROFILE = file`,
    { COVE_NOTARY_PROFILE: "env" },
  );
  expect(identifiers(config, true)).toEqual({ ios: "org.example.cove", desktop: "org.example.cove.desktop", cli: "org.example.cove.cli" });
  expect(config.COVE_ASC_KEY_PATH).toBe("~/directory with spaces/file.p8");
  expect(config.COVE_NOTARY_PROFILE).toBe("env");
});

test("desktop package and notarization inputs report stable boundary errors", () => {
  const pkg = { version: "0.0.0", description: "Client", type: "module" } as const;
  expect(readDesktopPackage(JSON.stringify({ ...pkg, extra: true }))).toEqual(pkg);
  for (const raw of ["{", "{}", JSON.stringify({ ...pkg, type: "commonjs" }), JSON.stringify({ ...pkg, version: "1.2.3" })]) {
    expect(() => readDesktopPackage(raw)).toThrow("Invalid desktop/package.json");
  }
  for (const raw of ["{", "{}", '{"status":"Accepted"}', '{"id":"attempt","status":null}']) {
    expect(() => checkNotarization(raw)).toThrow("Unexpected notarytool output");
  }
  expect(() => checkNotarization('{"id":"attempt","status":"Invalid"}')).toThrow("Notarization Invalid (submission attempt)");
  expect(() => checkNotarization('{"id":"attempt","status":"Accepted"}')).not.toThrow();
});

test("the CLI selects a distinct mode without silently downgrading explicit releases", () => {
  const profile = { COVE_NOTARY_PROFILE: "profile" };
  expect(parseMode(["--local"], profile)).toEqual({ kind: "local" });
  expect(parseMode(["--sign-only"], profile)).toEqual({ kind: "sign-only" });
  expect(parseMode([], {})).toEqual({ kind: "local" });
  expect(parseMode([], profile)).toEqual({ kind: "release", auth: ["--keychain-profile", "profile"] });
  expect(parseMode(["--release"], profile)).toEqual(parseMode([], profile));
  expect(() => parseMode(["--release"], {})).toThrow("COVE_NOTARY_PROFILE");
  expect(() => parseMode(["--local", "--release"], profile)).toThrow("Usage");
  expect(() => parseMode(["--unknown"], profile)).toThrow("Usage");
});

test("every notarized packaging mode enables updates, including automatic selection", () => {
  const profile = { COVE_NOTARY_PROFILE: "profile" };
  for (const args of [[], ["--release"]]) expect(outputPlan("1.2.3", "1", parseMode(args, profile).kind).updates).toBe(true);
  for (const flag of ["--sign-only", "--local"]) expect(outputPlan("1.2.3", "1", parseMode([flag], profile).kind).updates).toBe(false);
  expect(outputPlan("1.2.3", "1", parseMode([], {}).kind).updates).toBe(false);
});

test("local builds stay separate from the stable release asset name", () => {
  for (const [kind, name] of [
    ["local", "Cove-1.2.3-1000.7.2-arm64-local"],
    ["sign-only", "Cove-1.2.3-1000.7.2-arm64-unnotarized"],
    ["release", "Cove-1.2.3-arm64"],
  ] as const) {
    const plan = outputPlan("1.2.3", "1000.7.2", kind);
    expect(plan.pending).toBe(`${plan.output}.pending`);
    expect(plan.name).toBe(name);
    expect(plan.output.endsWith(`/desktop/dist/${name}`)).toBe(true);
  }
});

test("only an accepted notarytool submission is stapled and verified", () => {
  const auth = ["--key", "/path with spaces/key.p8", "--key-id", "TEST000001", "--issuer", "issuer"];
  const calls: string[][] = [];
  let status = "Invalid";
  const execute = (command: string, args: string[]) => {
    calls.push([command, ...args]);
    return JSON.stringify({ id: "submission", status });
  };
  expect(() => notarizeAndZip("Cove.dmg", "Cove.app", auth, "Cove-1.2.3-arm64.zip", "check", execute)).toThrow("Notarization Invalid");
  expect(calls).toEqual([["xcrun", "notarytool", "submit", "Cove.dmg", ...auth, "--wait", "--output-format", "json"]]);
  calls.length = 0;
  status = "Accepted";
  notarizeAndZip("Cove.dmg", "Cove.app", auth, "Cove-1.2.3-arm64.zip", "check", execute);
  expect(calls.slice(1)).toEqual([
    ["xcrun", "stapler", "staple", "Cove.dmg"],
    ["xcrun", "stapler", "validate", "Cove.dmg"],
    ["xcrun", "stapler", "staple", "Cove.app"],
    ["xcrun", "stapler", "validate", "Cove.app"],
    ["spctl", "--assess", "--type", "execute", "--verbose", "Cove.app"],
    ["ditto", "-c", "-k", "--sequesterRsrc", "--keepParent", "Cove.app", "Cove-1.2.3-arm64.zip"],
    ["ditto", "-x", "-k", "Cove-1.2.3-arm64.zip", "check"],
    ["codesign", "--verify", "--deep", "--strict", "check/Cove.app"],
    ["xcrun", "stapler", "validate", "check/Cove.app"],
    ["spctl", "--assess", "--type", "execute", "--verbose", "check/Cove.app"],
  ]);
});
