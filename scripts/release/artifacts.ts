import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { APP_NAME, NOTICES, root } from "./common.js";

export function verifyAppNotices(app: string, platform: "ios" | "macos"): void {
  const resources = platform === "macos" ? join(app, "Contents/Resources") : app;
  const bundled = readFileSync(join(resources, NOTICES));
  if (!bundled.length || !bundled.equals(readFileSync(join(root, NOTICES)))) throw new Error(`Invalid ${NOTICES} in ${app}`);
}

// Isolate concurrent builds and retain failed attempts, even when reusing a build number.
export async function withBuildDirectory(prefix: string, build: (work: string) => void | Promise<void>): Promise<void> {
  mkdirSync(dirname(prefix), { recursive: true });
  const work = mkdtempSync(`${prefix}-`);
  try {
    await build(work);
  } catch (error) {
    console.error(`Build files retained in ${work}`);
    throw error;
  }
  rmSync(work, { recursive: true });
}

// Move on the same volume to preserve signatures and tickets. If a move fails,
// restore the previous deliverables and keep the new ones together for inspection.
function publish(work: string, output: string, products: string[], obsolete: string[] = []): void {
  const moved: [string, string][] = [];
  function move(source: string, destination: string) {
    renameSync(source, destination);
    moved.push([source, destination]);
  }
  try {
    for (const name of products) {
      const destination = join(output, name);
      mkdirSync(dirname(destination), { recursive: true });
      if (existsSync(destination)) move(destination, join(work, `previous-${basename(name)}`));
      move(join(work, name), destination);
    }
    for (const name of obsolete) move(join(output, name), join(work, name));
  } catch (error) {
    for (const [source, destination] of moved.reverse()) renameSync(destination, source);
    throw error;
  }
}

export function publishDesktop(work: string, output: string, zip?: string): string {
  const dmg = `${basename(output)}.dmg`;
  publish(work, output, [join("mac-arm64", `${APP_NAME}.app`), dmg, ...(zip ? [zip] : [])]);
  return join(output, dmg);
}

export function publishArchive(work: string, archive: string): void {
  const output = dirname(work);
  const current = basename(archive);
  // Only prune completed archives created by this script. Never enter another work directory.
  const obsolete: string[] = [];
  for (const item of readdirSync(output, { withFileTypes: true })) {
    if (!item.isDirectory() || item.name === current || !item.name.startsWith(`${APP_NAME}-`)) continue;
    if (!/^\d+\.\d+\.\d+-\d+(?:\.\d+){0,2}(?:-check)?\.xcarchive$/.test(item.name.slice(APP_NAME.length + 1))) continue;
    if (existsSync(join(output, item.name, "Products/Applications", `${APP_NAME}.app`))) obsolete.push(item.name);
  }
  publish(work, output, [current], obsolete);
  console.log(`Saved ${join(output, current)}`);
}
