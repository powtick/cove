import { existsSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { verifyAppNotices, withBuildDirectory } from "./artifacts.js";
import { APP_NAME, entrypoint, loadConfig, run } from "./common.js";
import { buildProject, IOS_PENDING, readProject, xcodeSettings } from "./xcode.js";

const inventory = z.object({
  devicetypes: z.array(z.object({ identifier: z.string(), productFamily: z.string(), minRuntimeVersion: z.number(), modelIdentifier: z.string() })),
  runtimes: z.array(z.object({ identifier: z.string(), isAvailable: z.boolean(), platform: z.string(), version: z.string() })),
  devices: z.record(z.string(), z.array(z.object({ name: z.string(), udid: z.string(), state: z.string(), isAvailable: z.boolean(), deviceTypeIdentifier: z.string() }))),
});
const USAGE = 'Usage: bun run ios:sim ["iPhone model" | UDID]';
// simctl reports numeric major.minor versions. Numeric comparison also orders model identifiers.
const versions = new Intl.Collator("en", { numeric: true });

export function selectPhone(list: unknown, minimum: string, requested?: string) {
  const { devicetypes, runtimes, devices } = inventory.parse(list);
  const types = new Map(devicetypes.filter((type) => type.productFamily === "iPhone").map((type) => [type.identifier, type]));
  const phones = runtimes.flatMap(({ identifier, platform, version, isAvailable }) => {
    if (platform !== "iOS" || !isAvailable || versions.compare(version, minimum) < 0) return [];
    return (devices[identifier] ?? []).flatMap((device) => {
      const type = types.get(device.deviceTypeIdentifier);
      return device.isAvailable && type ? [{ ...device, type, version }] : [];
    });
  });
  phones.sort((a, b) => versions.compare(b.version, a.version) || b.type.minRuntimeVersion - a.type.minRuntimeVersion || versions.compare(b.type.modelIdentifier, a.type.modelIdentifier));
  const active = Object.values(devices)
    .flat()
    .filter((device) => device.state !== "Shutdown");
  const selected = requested ? phones.find((phone) => phone.udid === requested || phone.name === requested) : (phones.find((phone) => phone.state === "Booted") ?? phones[0]);
  if (!selected) {
    const choices = phones.map((phone) => `${phone.name} (iOS ${phone.version}, ${phone.udid})`);
    throw new Error(
      `No matching iPhone simulator. Install iOS ${minimum}+ in Xcode → Settings → Components and create a device in Xcode → Device Hub (or Simulator on older Xcode).\n${choices.join("\n")}`,
    );
  }
  const busy = active.find((device) => device.udid !== selected.udid || device.state !== "Booted");
  if (busy) throw new Error(`${busy.name} is ${busy.state}. Finish using that simulator before opening another one.`);
  return selected;
}

function showPhone(udid: string): void {
  const developer = run("xcode-select", ["--print-path"], { capture: true });
  const hub = join(developer, "../Applications/DeviceHub.app");
  if (existsSync(hub)) run("open", ["-a", hub, `devices://device/open?id=${udid}`]);
  else run("open", ["-a", join(developer, "Applications/Simulator.app"), "--args", "-CurrentDeviceUDID", udid]);
}

function simulate(args: string[]): Promise<void> {
  if (args.length > 1) throw new Error(USAGE);
  const { xcodeArgs } = xcodeSettings(loadConfig(), false);
  const { deploymentTarget: minimum } = readProject();
  const list = () => JSON.parse(run("xcrun", ["simctl", "list", "-j"], { capture: true }));
  const { name, version, udid } = selectPhone(list(), minimum, args[0]);
  console.log(`Building ${APP_NAME} for ${name} (iOS ${version}, ${udid})…`);
  return withBuildDirectory(IOS_PENDING, (work) => {
    const derived = buildProject(work, "build", "Debug", `platform=iOS Simulator,id=${udid}`, [...xcodeArgs, "CODE_SIGN_IDENTITY=-"]);
    const app = join(derived, `Build/Products/Debug-iphonesimulator/${APP_NAME}.app`);
    verifyAppNotices(app, "ios");
    const bundleId = run("plutil", ["-extract", "CFBundleIdentifier", "raw", join(app, "Info.plist")], { capture: true });
    // Another developer may have booted a device while the app compiled.
    const target = selectPhone(list(), minimum, udid);
    try {
      run("xcrun", ["simctl", "bootstatus", udid, "-b"]);
      showPhone(udid);
      run("xcrun", ["simctl", "install", udid, app]);
      run("xcrun", ["simctl", "launch", "--terminate-running-process", udid, bundleId]);
      console.log(`Launched ${APP_NAME} on ${name}. To shut it down: xcrun simctl shutdown ${udid}`);
    } catch (error) {
      if (target.state === "Shutdown") run("xcrun", ["simctl", "shutdown", udid]);
      throw error;
    }
  });
}

if (import.meta.main) await entrypoint("Simulator launch failed.", simulate);
