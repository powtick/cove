// A plugin's folder as the package it is uploaded in: `cove plugin install` and the desktop pack it the same way.
import { lstat, readdir, readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { gzipSync } from "node:zlib";
import { PLUGIN_FOLDER_MAX_BYTES, PLUGIN_PACKAGE_MAX_BYTES } from "./constants.js";
import { isPackaged, type PackageFile, tarParts } from "./plugin-package.js";

export const PLUGIN_FOLDER_TOO_LARGE = "the folder is too large for a plugin";

/** Every file of a folder that goes into its package. Links are left out: they would point somewhere else on the hub. */
async function folderFiles(folder: string): Promise<PackageFile[]> {
  const files: PackageFile[] = [];
  let size = 0;
  const visit = async (directory: string): Promise<void> => {
    for (const entry of (await readdir(directory)).filter(isPackaged).sort()) {
      const path = join(directory, entry);
      const info = await lstat(path);
      if (info.isDirectory()) await visit(path);
      else if (info.isFile()) {
        size += info.size;
        if (size > PLUGIN_FOLDER_MAX_BYTES) throw new Error(PLUGIN_FOLDER_TOO_LARGE);
        files.push({ path: relative(folder, path).split(sep).join("/"), bytes: await readFile(path), executable: (info.mode & 0o100) !== 0 });
      }
    }
  };
  await visit(folder);
  return files;
}

/** The folder as a `.tar.gz`. */
export async function packPluginFolder(folder: string): Promise<Uint8Array> {
  const packed = gzipSync(Buffer.concat(tarParts(await folderFiles(folder))));
  if (packed.byteLength > PLUGIN_PACKAGE_MAX_BYTES) throw new Error(PLUGIN_FOLDER_TOO_LARGE);
  return packed;
}
