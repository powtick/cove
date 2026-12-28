// Where backups go (docs/architecture/storage.md “How long kept”): a directory on the hub's device, one subdirectory per
// backup. A destination is an interface so others (object storage) can come later without touching the rest.
// Attachments are immutable, so a migration backup can link to the live store even on the first upgrade.
import { copyFile, link, lstat, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { BACKUP_LAYOUT, BACKUP_NAME, ManifestSchema, type StoredBackup } from "./layout.js";

type LinkSource = "live" | { readonly previous: string };
/** How a tree is copied: linked where that is possible, or in full because its files change under the same name. */
type CopyMode = LinkSource | "changing";

export interface BackupTarget {
  /** Where a backup of this name goes (`backups.path`), before anything is written. */
  locate(name: string): string;
  /** Makes the place for one backup. */
  create(backup: string): Promise<void>;
  /** Writes one file into a backup (`rel` may have directories). */
  writeFile(backup: string, rel: string, bytes: Uint8Array): Promise<void>;
  /** The local path a tool (`pg_dump`) writes a file of the backup to. */
  pathOf(backup: string, rel: string): string;
  /** Skips transient directories, reuses immutable files when possible and returns sorted relative paths. */
  copyTree(backup: string, from: string, into: string, mode?: CopyMode): Promise<string[]>;
  /** Remove backup directories that never published a manifest. */
  removeIncomplete(): Promise<void>;
  /** The complete backups; one whose manifest cannot be read is left out. */
  complete(): Promise<StoredBackup[]>;
  /** Bytes the backup takes, counting hard-linked files too. */
  size(backup: string): Promise<number>;
  /** Removes a backup; nothing to remove is not an error. */
  remove(backup: string): Promise<void>;
}

const DIR_MODE = 0o700;
const FILE_MODE = 0o600;

export class LocalBackupTarget implements BackupTarget {
  readonly #root: string;

  /** `root` is the backup directory (the domain setting `backup.path`). */
  constructor(root: string) {
    this.#root = root;
  }

  locate(name: string): string {
    return join(this.#root, name);
  }

  async create(backup: string): Promise<void> {
    await mkdir(backup, { recursive: true, mode: DIR_MODE });
  }

  async writeFile(backup: string, rel: string, bytes: Uint8Array): Promise<void> {
    const path = this.pathOf(backup, rel);
    await mkdir(dirname(path), { recursive: true, mode: DIR_MODE });
    const pending = rel === BACKUP_LAYOUT.manifest ? `${path}.tmp` : path;
    await writeFile(pending, bytes, { mode: FILE_MODE });
    if (pending !== path) await rename(pending, path);
  }

  pathOf(backup: string, rel: string): string {
    return join(backup, rel);
  }

  async copyTree(backup: string, from: string, into: string, mode?: CopyMode): Promise<string[]> {
    const copied: string[] = [];
    const links = mode === "changing" ? undefined : mode;
    for (const file of await filesUnder(from, mode === "changing" ? "visible" : "persistent")) {
      const rel = relative(from, file);
      const target = join(backup, into, rel);
      await mkdir(dirname(target), { recursive: true, mode: DIR_MODE });
      const earlier = links && links !== "live" ? join(links.previous, into, rel) : undefined;
      const source = links === "live" ? file : earlier && (await isFile(earlier)) ? earlier : undefined;
      try {
        await linkOrCopy(source, file, target);
      } catch (error) {
        // Removed or renamed since it was listed.
        if (mode === "changing" && codeOf(error) === "ENOENT") continue;
        throw error;
      }
      copied.push(rel);
    }
    return copied.sort();
  }

  async removeIncomplete(): Promise<void> {
    for (const location of await this.#backups()) {
      try {
        await lstat(this.pathOf(location, BACKUP_LAYOUT.manifest));
      } catch (error) {
        if (codeOf(error) !== "ENOENT") throw error;
        await this.remove(location);
      }
    }
  }

  async complete(): Promise<StoredBackup[]> {
    const found: StoredBackup[] = [];
    for (const location of await this.#backups()) {
      const manifest = await readManifest(this.pathOf(location, BACKUP_LAYOUT.manifest));
      if (manifest) found.push({ location, ...manifest });
    }
    return found;
  }

  async #backups(): Promise<string[]> {
    const entries = await entriesUnder(this.#root);
    return entries.filter((entry) => entry.isDirectory() && BACKUP_NAME.test(entry.name)).map((entry) => this.locate(entry.name));
  }

  async size(backup: string): Promise<number> {
    let total = 0;
    for (const file of await filesUnder(backup)) total += (await stat(file)).size;
    return total;
  }

  async remove(backup: string): Promise<void> {
    await rm(backup, { recursive: true, force: true });
  }
}

async function linkOrCopy(source: string | undefined, file: string, target: string): Promise<void> {
  if (source !== undefined) {
    try {
      await link(source, target);
      return;
    } catch (error) {
      if (codeOf(error) !== "EXDEV") throw error;
    }
  }
  await copyFile(file, target);
}

async function readManifest(path: string) {
  try {
    return ManifestSchema.safeParse(JSON.parse(await readFile(path, "utf8"))).data;
  } catch (error) {
    if (error instanceof SyntaxError || codeOf(error) === "ENOENT") return undefined;
    throw error;
  }
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await lstat(path)).isFile();
  } catch {
    return false;
  }
}

async function entriesUnder(dir: string) {
  try {
    return await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (codeOf(error) === "ENOENT") return [];
    throw error;
  }
}

/**
 * Regular files under `dir`. A copy leaves out upload and retirement staging (`persistent`), and of what plugins keep
 * every name with a leading dot (`visible`); the size counts all stored bytes.
 */
async function filesUnder(dir: string, mode: "persistent" | "visible" | "all" = "all"): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await entriesUnder(dir)) {
    const path = join(dir, entry.name);
    if (mode === "visible" && entry.name.startsWith(".")) continue;
    if (entry.isDirectory() && (mode === "all" || !entry.name.startsWith("."))) files.push(...(await filesUnder(path, mode)));
    else if (entry.isFile()) files.push(path);
  }
  return files;
}

function codeOf(error: unknown): unknown {
  return typeof error === "object" && error !== null ? Reflect.get(error, "code") : undefined;
}
