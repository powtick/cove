import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import type { BrowserWindow } from "electron";
import { runDetached } from "../shared/detached";

/** Quick Look only gets private copies of downloaded bytes. No path from a message is opened on this Mac. */
export class QuickLook {
  #directory: string | undefined;
  #generation = 0;

  async show(window: BrowserWindow, name: string, bytes: Uint8Array): Promise<boolean> {
    const generation = ++this.#generation;
    const extension = extname(name);
    const suffix = /^\.[a-z0-9]{1,16}$/i.test(extension) ? extension : "";
    const dir = await mkdtemp(join(tmpdir(), "cove-preview-"));
    try {
      const path = join(dir, `preview${suffix}`);
      await writeFile(path, bytes, { mode: 0o600, flag: "wx" });
      if (generation !== this.#generation || window.isDestroyed()) return false;
      window.previewFile(path, name);
      if (this.#directory) remove(this.#directory);
      this.#directory = dir;
      return true;
    } finally {
      if (this.#directory !== dir) remove(dir);
    }
  }

  clear(): void {
    this.#generation++;
    if (this.#directory) remove(this.#directory);
    this.#directory = undefined;
  }
}

function remove(dir: string): void {
  runDetached("preview.clear", rm(dir, { recursive: true, force: true }));
}
