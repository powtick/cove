// The package a folder is uploaded as (`plugin/preview`, `plugin/install`): a tar archive, gzipped by the caller. Shared
// by the desktop and the CLI, so both leave out the same things. Pure.

/** Never part of a package: history, what the hub installs itself, and the keys someone tries the plugin with. */
const LEFT_OUT: ReadonlySet<string> = new Set([".git", "node_modules", ".DS_Store", ".env", ".env.local"]);

/** Whether a file or folder of this name goes into the package. */
export function isPackaged(name: string): boolean {
  return !LEFT_OUT.has(name);
}

export interface PackageFile {
  /** Relative to the folder, with `/`. */
  readonly path: string;
  readonly bytes: Uint8Array;
  readonly executable?: boolean;
}

const BLOCK = 512;
const NAME_BYTES = 100;
const encoder = new TextEncoder();

function header(path: Uint8Array, size: number, type: "0" | "L", executable: boolean): Uint8Array {
  const block = new Uint8Array(BLOCK);
  const put = (at: number, value: string) => block.set(encoder.encode(value), at);
  const octal = (value: number, digits: number) => value.toString(8).padStart(digits, "0");
  block.set(path.subarray(0, NAME_BYTES), 0);
  put(100, `${executable ? "0000755" : "0000644"}\0`);
  put(108, "0000000\0");
  put(116, "0000000\0");
  put(124, `${octal(size, 11)}\0`);
  put(136, `${octal(0, 11)}\0`);
  put(148, "        ");
  put(156, type);
  put(257, "ustar  \0");
  const sum = block.reduce((total, byte) => total + byte, 0);
  put(148, `${octal(sum, 6)}\0 `);
  return block;
}

function padded(bytes: Uint8Array): Uint8Array[] {
  const over = bytes.byteLength % BLOCK;
  return over === 0 ? [bytes] : [bytes, new Uint8Array(BLOCK - over)];
}

/** The archive's parts, in order. */
export function tarParts(files: readonly PackageFile[]): Uint8Array[] {
  const parts: Uint8Array[] = [];
  for (const { path, bytes, executable = false } of files) {
    const name = encoder.encode(path);
    if (name.byteLength > NAME_BYTES) {
      // GNU's long name: an entry of its own that carries the path of the next one.
      const long = encoder.encode(`${path}\0`);
      parts.push(header(encoder.encode("././@LongLink"), long.byteLength, "L", false), ...padded(long));
    }
    parts.push(header(name, bytes.byteLength, "0", executable), ...padded(bytes));
  }
  parts.push(new Uint8Array(BLOCK * 2));
  return parts;
}
