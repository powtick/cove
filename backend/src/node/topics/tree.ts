// Walk without following links. Each pull closes the file before returning the chunk to the hub.
import { createHash } from "node:crypto";
import { chmod, lstat, mkdir, open, readdir, readlink, realpath, symlink } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { openFileNoFollow, readSliceFromHandle, sameFileIdentity } from "../../platform/safe-fs.js";
import { FS_CHUNK_BYTES } from "../../shared/constants.js";
import type { HomePart } from "../../shared/topic-home.js";
import { isPathWithin } from "../fs/policy-rules.js";

export async function plainDirectory(path: string) {
  const dir = await lstat(path);
  if (!dir.isDirectory() || (await realpath(path)) !== resolve(path)) throw new Error("unsafe_directory");
}

// Windows needs the kind of link at creation. Inspect only targets inside the tree,
// without walking through other links or entering a linked directory.
async function directoryLink(root: string, parent: string, target: string) {
  const path = resolve(parent, target);
  if (!isPathWithin(path, root)) return false;
  if (path === root) return true;
  try {
    await plainDirectory(dirname(path));
    return (await lstat(path)).isDirectory();
  } catch {
    return false;
  }
}

// Count only file payloads. Links are transferred as metadata.
export async function treeBytes(root: string): Promise<number> {
  await plainDirectory(root);
  let total = 0;
  for (const name of await readdir(root)) {
    const path = join(root, name);
    const info = await lstat(path);
    if (info.isDirectory()) total += await treeBytes(path);
    else if (info.isFile()) total += info.size;
  }
  return total;
}

async function* walk(root: string, relative: string, strict: boolean, modes: Map<string, number>): AsyncGenerator<HomePart> {
  const parent = join(root, relative);
  await plainDirectory(parent);
  for (const name of (await readdir(parent)).sort()) {
    const path = relative ? `${relative}/${name}` : name;
    const local = join(root, path);
    const info = await lstat(local);
    const mode = modes.get(path) ?? info.mode & 0o777;
    const identity = strict ? { mtime: info.mtimeMs, ino: info.ino, links: info.nlink } : undefined;
    if (info.isSymbolicLink()) {
      const target = await readlink(local);
      const directory = await directoryLink(root, dirname(local), target);
      yield { kind: "link", path, mode, target, directory, ...(identity && { identity }) };
    } else if (info.isDirectory()) {
      yield { kind: "dir", path, mode, ...(identity && { identity }) };
      yield* walk(root, path, strict, modes);
    } else if (info.isFile()) {
      yield* fileChunks(local, path, mode, strict);
    } else throw new Error("unsupported_entry");
  }
}

export async function* streamTree(root: string, strict = false, modes = new Map<string, number>()) {
  const hash = createHash("sha256");
  if (strict) {
    const dir = await lstat(root);
    hash.update(JSON.stringify([dir.ino, dir.mtimeMs, dir.mode]));
  }
  for await (const part of walk(root, "", strict, modes)) {
    hash.update(JSON.stringify(part.kind === "link" ? { ...part, directory: false } : part));
    yield part;
  }
  return hash.digest("hex");
}

export async function fingerprint(root: string, strict = false, modes = new Map<string, number>()) {
  const files = streamTree(root, strict, modes);
  for (;;) {
    const item = await files.next();
    if (item.done) return item.value;
  }
}

// A path must be portable as written. Never merge two spellings or write through a received link.
export async function receivePart(root: string, part: HomePart) {
  const parts = part.path.split("/");
  if (parts.some((p) => !p || p === "." || p === ".." || p.includes("\0") || (process.platform === "win32" && /[:\\]|[. ]$/u.test(p)))) throw new Error("invalid_path");
  const file = join(root, ...parts);
  if (!isPathWithin(file, root)) throw new Error("invalid_path");
  await plainDirectory(dirname(file));
  if (part.kind === "dir") {
    await mkdir(file, { mode: 0o700 });
    return;
  }
  if (part.kind === "link") {
    await symlink(part.target, file, part.directory ? "dir" : "file");
    return;
  }
  if (part.offset > 0) {
    const current = await lstat(file);
    if (!current.isFile() || current.nlink !== 1 || current.size !== part.offset) throw new Error("invalid_offset");
  }
  const handle = await open(file, part.offset ? "r+" : "wx", 0o600);
  try {
    const bytes = Buffer.from(part.bytes, "base64");
    const { bytesWritten } = await handle.write(bytes, 0, bytes.length, part.offset);
    if (bytesWritten !== bytes.length) throw new Error("short_write");
  } finally {
    await handle.close();
  }
  if (part.last) await chmod(file, part.mode);
}

async function* fileChunks(local: string, path: string, mode: number, strict: boolean): AsyncGenerator<HomePart> {
  const parent = dirname(local),
    info = await lstat(local);
  const identity = strict ? { mtime: info.mtimeMs, ino: info.ino, links: info.nlink } : undefined;
  let offset = 0;
  do {
    await plainDirectory(parent);
    const handle = await openFileNoFollow(local);
    const data = await (async () => {
      const actual = await handle.stat();
      if (!sameFileIdentity(info, actual) || info.size !== actual.size || info.mtimeMs !== actual.mtimeMs) throw new Error("source_changed");
      return readSliceFromHandle(handle, offset, Math.min(FS_CHUNK_BYTES, info.size - offset));
    })().finally(() => handle.close());
    if (!data.length && offset !== info.size) throw new Error("short_read");
    yield { kind: "file", path, mode, offset, bytes: Buffer.from(data).toString("base64"), last: offset + data.length === info.size, ...(identity && { identity }) };
    offset += data.length;
  } while (offset < info.size);
}
