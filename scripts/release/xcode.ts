import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { z } from "zod";
import { APP_NAME, identifiers, root, run, type Settings } from "./common.js";

export const APPLE_DIR = join(root, "apple");
export const IOS_OUTPUT = join(root, "dist/ios");
export const IOS_PENDING = join(IOS_OUTPUT, `${APP_NAME}.pending`);
const PROJECT_FILE = "apple/project.yml";
const XCODE_PROJECT = `${APP_NAME}.xcodeproj`;
const XCODE_SCHEME = APP_NAME;
const XCODE_JOBS = 2;

const bundleSetting = "$(COVE_IOS_BUNDLE_ID:default=local.cove)";
const sharedSettings = z.object({
  CODE_SIGN_STYLE: z.literal("Automatic"),
  COVE_PUSH_GROUP: z.literal(`${bundleSetting}.push`),
  MARKETING_VERSION: z.string().regex(/^\d+\.\d+\.\d+$/),
  CURRENT_PROJECT_VERSION: z.string().regex(/^[1-9]\d*$/),
});
const sourceSettings = z.object({
  PRODUCT_BUNDLE_IDENTIFIER: z.literal(bundleSetting),
  CODE_SIGN_ENTITLEMENTS: z.literal("Cove.entitlements"),
  ASSETCATALOG_COMPILER_APPICON_NAME: z.literal("AppIcon"),
  // biome-ignore lint/style/useNamingConvention: Xcode requires the plist key's exact case after INFOPLIST_KEY_.
  INFOPLIST_KEY_CFBundleDisplayName: z.literal(APP_NAME),
  // biome-ignore lint/style/useNamingConvention: Xcode requires the plist key's exact case after INFOPLIST_KEY_.
  INFOPLIST_KEY_ITSAppUsesNonExemptEncryption: z.literal("NO"),
});
const project = z.object({
  name: z.literal(APP_NAME),
  options: z.object({ deploymentTarget: z.object({ iOS: z.string() }) }),
  settings: z.object({ base: sharedSettings }),
  targets: z.object({
    [APP_NAME]: z.object({ settings: z.object({ base: sourceSettings, configs: z.object({ Release: z.object({ COVE_APS_ENVIRONMENT: z.literal("production") }) }) }) }),
    NotificationService: z.object({
      type: z.literal("app-extension"),
      settings: z.object({
        base: z.object({
          PRODUCT_BUNDLE_IDENTIFIER: z.literal(`${bundleSetting}.NotificationService`),
          CODE_SIGN_ENTITLEMENTS: z.literal("NotificationService/NotificationService.entitlements"),
        }),
      }),
    }),
  }),
});

export function projectText(): string {
  return readFileSync(join(root, PROJECT_FILE), "utf8");
}

export function readProject(text = projectText()) {
  const spec = project.parse(Bun.YAML.parse(text));
  return { deploymentTarget: spec.options.deploymentTarget.iOS, settings: { ...spec.settings.base, ...spec.targets[APP_NAME].settings.base } };
}

export function xcodeSettings(config: Settings, signing: boolean) {
  const bundleId = identifiers(config, signing).ios;
  const team = config.DEVELOPMENT_TEAM ?? "";
  // The app and extension derive their IDs and shared group from the same setting. A global PRODUCT_BUNDLE_IDENTIFIER would also affect package bundles.
  return { bundleId, team, xcodeArgs: [`DEVELOPMENT_TEAM=${team}`, `COVE_IOS_BUNDLE_ID=${bundleId}`] };
}

export function buildProject(work: string, action: "build" | "archive", configuration: "Debug" | "Release", destination: string, extra: string[]): string {
  const cwd = APPLE_DIR;
  const derived = join(work, "DerivedData");
  run("xcodegen", ["generate", "--spec", basename(PROJECT_FILE)], { cwd });
  run(
    "xcodebuild",
    [
      action,
      "-quiet",
      "-jobs",
      String(XCODE_JOBS),
      "-project",
      XCODE_PROJECT,
      "-scheme",
      XCODE_SCHEME,
      "-configuration",
      configuration,
      "-destination",
      destination,
      "-derivedDataPath",
      derived,
      ...extra,
    ],
    { cwd },
  );
  return derived;
}
