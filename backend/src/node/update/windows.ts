// Windows can rename a mapped executable but cannot overwrite or unlink it while a wrapper holds it.
import { readdir, rename } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { errnoCode } from "../../platform/safe-fs.js";
import { readJsonFile, removeIfExists } from "../../shared/json-file.js";
import { isReleaseVersion, RELEASE_BINARY, WINDOWS_BINARY } from "../../shared/release-path.js";
import { PendingUpdateSchema } from "./machine.js";

const RETRIES = 4;
const RETRY_MS = 250;

export interface WindowsUpdateIO {
  readonly rename: typeof rename;
  readonly remove: (file: string) => Promise<void>;
  readonly wait: (ms: number) => Promise<void>;
}

const systemIO: WindowsUpdateIO = { rename, remove: removeIfExists, wait: delay };

export class WindowsBinaries {
  readonly cli: string;
  readonly staged: string;
  readonly #dir: string;
  readonly #io: WindowsUpdateIO;

  constructor(binPath: string, io: WindowsUpdateIO = systemIO) {
    this.cli = binPath;
    this.#dir = dirname(binPath);
    this.staged = join(this.#dir, WINDOWS_BINARY.staged);
    this.#io = io;
  }

  /** The same version may have been installed more than once with wrappers still open. */
  async backupPath(version: string): Promise<string> {
    const names = new Set((await readdir(this.#dir)).map((name) => name.toLowerCase()));
    for (let n = 0; ; n++) {
      const name = `${RELEASE_BINARY}-${version}${n ? `_${n}` : ""}.exe`;
      if (!names.has(name.toLowerCase())) return join(this.#dir, name);
    }
  }

  async move(from: string, to: string): Promise<void> {
    // Defender can briefly hold a just-downloaded executable.
    for (let attempt = 0; ; attempt++) {
      try {
        await this.#io.rename(from, to);
        return;
      } catch (error) {
        const code = errnoCode(error);
        if (attempt === RETRIES || (code !== "EPERM" && code !== "EBUSY" && code !== "EACCES")) throw error;
        await this.#io.wait(RETRY_MS);
      }
    }
  }

  discardStaged(): Promise<void> {
    return this.#io.remove(this.staged).catch(() => undefined);
  }

  async prune(pendingFile: string): Promise<void> {
    // A swap records its rollback name before moving the old image. List first so a
    // concurrent update cannot introduce a new candidate after we read the record.
    const names = await readdir(this.#dir).catch(() => []);
    const pending = await readJsonFile(pendingFile, PendingUpdateSchema);
    if (!pending.ok && pending.kind !== "missing") return;
    const protectedName = pending.ok ? basename(pending.value.prev_bin_path).toLowerCase() : undefined;
    for (const name of names) {
      if (name.toLowerCase() === protectedName) continue;
      const version = /^cove-(.+?)(?:_\d+)?\.exe$/i.exec(name)?.[1];
      if (version && isReleaseVersion(version)) await this.#io.remove(join(this.#dir, name)).catch(() => undefined);
    }
  }
}
