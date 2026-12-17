import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import type { BrowserWindow } from "electron";
import { runDetached } from "../shared/detached";

/** Quick Look only gets private copies streamed from the hub. No path from a message is opened on this Mac. */
export class QuickLook {
  #directory: string | undefined;
  #generation = 0;

  /**
   * Shows the copy `write` streams into a private temporary folder (any size), unless a newer one was asked for or
   * it is no longer `wanted` once it arrived. The folder goes when the next copy shows or the window closes.
   */
  async show(window: BrowserWindow, name: string, write: (path: string) => Promise<void>, wanted: () => boolean = () => true): Promise<boolean> {
    const generation = ++this.#generation;
    const extension = extname(name);
    const suffix = /^\.[a-z0-9]{1,16}$/i.test(extension) ? extension : "";
    const dir = await mkdtemp(join(tmpdir(), "cove-preview-"));
    try {
      const path = join(dir, `preview${suffix}`);
      await write(path);
      if (generation !== this.#generation || window.isDestroyed() || !wanted()) return false;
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
