// Import paths name folders on the device, irrespective of the client's platform.
import { basenameFor, dirnameFor, isAbsolutePathFor, isWindowsPlatform } from "./path-forms.js";

export function expandProjectHome(platform: string, home: string, path: string): string {
  if (path === "~") return home;
  if (!path.startsWith("~/") && !(isWindowsPlatform(platform) && path.startsWith("~\\"))) return path;
  // Keep the original last component (including an empty one) for creation validation.
  return home.replace(isWindowsPlatform(platform) ? /[\\/]+$/ : /\/+$/, "") + path.slice(1);
}

export function validProjectName(platform: string, name: string): boolean {
  if (!name.trim() || name === "." || name === ".." || /[\\/]/.test(name) || name.includes("\0")) return false;
  if (!isWindowsPlatform(platform)) return true;
  return !/[<>:"|?*]|[. ]$/.test(name) && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name);
}

export function projectLocation(platform: string, path: string): { parent: string; name: string } | undefined {
  if (!isAbsolutePathFor(platform, path) || /[\\/]$/.test(path)) return undefined;
  const name = basenameFor(platform, path);
  if (!validProjectName(platform, name)) return undefined;
  const parent = dirnameFor(platform, path);
  return { parent, name };
}
