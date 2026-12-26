// Reading and unpacking `.tar.gz` archives. Entries that would land outside the target directory are dropped by Bun.
import { mkdir } from "node:fs/promises";

export interface Archive {
  /** Every file's path, with `/` and without a leading `./`. */
  readonly paths: readonly string[];
  bytes(path: string): Promise<Uint8Array | undefined>;
  extract(directory: string): Promise<void>;
}

/** `undefined` when the bytes are no archive. */
export async function openArchive(bytes: Uint8Array): Promise<Archive | undefined> {
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return undefined;
  try {
    const archive = new Bun.Archive(bytes);
    const files = new Map([...(await archive.files())].map(([path, file]) => [path.replace(/^\.\//, ""), file]));
    return {
      paths: [...files.keys()],
      bytes: async (path) => {
        const file = files.get(path);
        return file && new Uint8Array(await file.arrayBuffer());
      },
      extract: async (directory) => {
        await mkdir(directory, { recursive: true });
        await archive.extract(directory);
      },
    };
  } catch {
    return undefined;
  }
}
