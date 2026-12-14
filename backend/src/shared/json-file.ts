// Crash-safe JSON file helpers for node local files (`~/.cove/node/`, dir 0700, file 0600, write-temp-then-rename).
import { chmod, mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import { dirname } from "node:path";
import type * as z from "zod";

export const SECURE_DIR_MODE = 0o700;
export const SECURE_FILE_MODE = 0o600;

export type ReadJsonResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly kind: "missing" | "invalid" | "io"; readonly message: string; readonly code?: string };

let tempCounter = 0;

function errnoCode(error: unknown): string | undefined {
  if (typeof error === "object" && error !== null && "code" in error && typeof error.code === "string") {
    return error.code;
  }
  return undefined;
}

/** Creates `dir` recursively with mode 0700 and tightens permissions on existing dirs. */
export async function ensureSecureDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: SECURE_DIR_MODE });
  await chmod(dir, SECURE_DIR_MODE);
}

/** Writes file contents atomically via a temp file in the same directory, fsyncing before rename. */
export async function writeFileAtomic(path: string, content: string | Uint8Array, mode = SECURE_FILE_MODE): Promise<void> {
  const dir = dirname(path);
  await ensureSecureDir(dir);
  const tmp = `${path}.tmp.${process.pid}.${++tempCounter}`;
  const handle = await open(tmp, "wx", mode);
  try {
    await handle.writeFile(content, "utf8");
    await handle.sync();
  } catch (error) {
    await handle.close().catch(() => undefined);
    await unlink(tmp).catch(() => undefined);
    throw error;
  }
  await handle.close();
  await chmod(tmp, mode);
  try {
    await rename(tmp, path);
  } catch (error) {
    await unlink(tmp).catch(() => undefined);
    throw error;
  }
}

export function writeTextAtomic(path: string, text: string, mode = SECURE_FILE_MODE): Promise<void> {
  return writeFileAtomic(path, text, mode);
}

/** Serializes JSON with trailing newline and writes it atomically with mode 0600. */
export async function writeJsonAtomic(path: string, value: unknown, mode = SECURE_FILE_MODE): Promise<void> {
  await writeTextAtomic(path, `${JSON.stringify(value, null, 2)}\n`, mode);
}

/** Reads and parses a JSON file through a zod schema, returning a structured error instead of throwing. */
export async function readJsonFile<T>(path: string, schema: z.ZodType<T>): Promise<ReadJsonResult<T>> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    const code = errnoCode(error);
    if (code === "ENOENT") return { ok: false, kind: "missing", message: `${path} does not exist`, code };
    return { ok: false, kind: "io", message: error instanceof Error ? error.message : String(error), ...(code === undefined ? {} : { code }) };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    return { ok: false, kind: "invalid", message: `invalid JSON in ${path}: ${error instanceof Error ? error.message : String(error)}` };
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, kind: "invalid", message: `schema mismatch in ${path}: ${parsed.error.message}` };
  }
  return { ok: true, value: parsed.data };
}

/** Removes a file if it exists, ignoring ENOENT. */
export async function removeIfExists(path: string): Promise<void> {
  try {
    await unlink(path);
  } catch (error) {
    if (errnoCode(error) !== "ENOENT") throw error;
  }
}
