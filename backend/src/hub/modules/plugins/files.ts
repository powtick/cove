// The hub's `plugins/` directory: what is installed, the libraries' archives, the pictures and the plugins' own data
// (docs/architecture/storage.md). A folder in `installed/` belongs to one version of one plugin and never changes.
import { mkdir, open, readdir, readFile, rename, rm, rmdir, writeFile } from "node:fs/promises";
import { basename, join, relative } from "node:path";
import * as z from "zod";

import type { PluginManifest } from "../../../ops/index.js";
import type { Archive } from "../../../platform/archive.js";
import type { ChildSpec } from "../../../platform/child.js";
import { sha256Hex } from "../../../platform/crypto.js";
import { BUN_EXECUTABLE, type CommandRunner } from "../../../platform/process.js";
import { PLUGIN_ICON_MAX_BYTES, PLUGIN_LINE_MAX_BYTES, PLUGIN_PACKAGES_TIMEOUT_MS } from "../../../shared/constants.js";
import { type Outcome, ok, refuse } from "../../outcome.js";
import { normalizeIcon } from "./icon.js";
import { skillText } from "./package.js";

/** The variable that makes a compiled Bun program behave as `bun` itself. */
const AS_BUN = { BUN_BE_BUN: "1" } as const;
/** What a plugin gets of the hub's environment: nothing that says how to reach the database. */
const INHERITED = [
  "PATH",
  "HOME",
  "LANG",
  "LC_ALL",
  "TZ",
  "TMPDIR",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "ALL_PROXY",
  "http_proxy",
  "https_proxy",
  "no_proxy",
  "all_proxy",
  "SSL_CERT_FILE",
] as const;
const ICON = /^[0-9a-f]{64}$/;
const PackageFile = z.object({ dependencies: z.record(z.string(), z.string()).optional() });

export interface PluginFilesOptions {
  /** The data directory's `plugins/`. */
  readonly root: string;
  /** This program, to run a plugin's TypeScript and to install its packages. */
  readonly bun: string;
  readonly env: Readonly<Record<string, string>>;
  readonly runner: CommandRunner;
  readonly newId: () => string;
}

export class PluginFiles {
  readonly #options: PluginFilesOptions;
  readonly #env: Readonly<Record<string, string>>;

  constructor(options: PluginFilesOptions) {
    this.#options = options;
    this.#env = Object.fromEntries(INHERITED.flatMap((name) => (options.env[name] === undefined ? [] : [[name, options.env[name]]])));
  }

  #path(...parts: string[]): string {
    return join(this.#options.root, ...parts);
  }

  async rebuildIcon(folder: string, path: string, ground?: string): Promise<string | null> {
    const dir = this.#path("installed", folder);
    const name = join(dir, path);
    if (relative(dir, name).startsWith("..")) return null;
    try {
      const handle = await open(name, "r");
      try {
        const info = await handle.stat();
        if (!info.isFile() || info.size > PLUGIN_ICON_MAX_BYTES) return null;
        const data = new Uint8Array(info.size);
        await handle.read(data);
        const png = normalizeIcon(data, ground);
        const hash = sha256Hex(png);
        await this.saveIcons(new Map([[hash, png]]));
        return hash;
      } finally {
        await handle.close();
      }
    } catch {
      return null;
    }
  }

  async saveIcons(icons: ReadonlyMap<string, Uint8Array>): Promise<void> {
    if (icons.size === 0) return;
    await mkdir(this.#path("icons"), { recursive: true });
    for (const [id, bytes] of icons) await writeFile(this.#path("icons", `${id}.png`), bytes);
  }

  async icon(id: string): Promise<Uint8Array | undefined> {
    return ICON.test(id) ? readIfThere(this.#path("icons", `${id}.png`)) : undefined;
  }

  async saveArchive(library: string, bytes: Uint8Array): Promise<void> {
    await mkdir(this.#path("libraries"), { recursive: true });
    const target = this.#path("libraries", `${library}.tar.gz`);
    await writeFile(`${target}.new`, bytes);
    await rename(`${target}.new`, target);
  }

  archive(library: string): Promise<Uint8Array | undefined> {
    return readIfThere(this.#path("libraries", `${library}.tar.gz`));
  }

  removeArchive(library: string): Promise<void> {
    return rm(this.#path("libraries", `${library}.tar.gz`), { force: true });
  }

  /** Puts one plugin of an archive into a new folder, with the packages its `bun.lock` names, and answers the folder. */
  async install(archive: Archive, path: string): Promise<Outcome<string>> {
    const folder = this.#options.newId();
    const unpacked = this.#path("unpacking", folder);
    try {
      await archive.extract(unpacked);
      await mkdir(this.#path("installed"), { recursive: true });
      await rename(join(unpacked, path), this.#path("installed", folder));
      const problem = await this.#packages(this.#path("installed", folder));
      if (problem === undefined) return ok(folder);
      await this.remove(folder);
      return problem;
    } finally {
      await rm(unpacked, { recursive: true, force: true });
    }
  }

  async #packages(directory: string): Promise<ReturnType<typeof refuse> | undefined> {
    const text = await readIfThere(join(directory, "package.json"));
    if (text === undefined) return undefined;
    let parsed: z.infer<typeof PackageFile>;
    try {
      parsed = PackageFile.parse(JSON.parse(new TextDecoder().decode(text)));
    } catch {
      return refuse("plugin_invalid", { field: "package.json", reason: "it cannot be read" });
    }
    if (Object.keys(parsed.dependencies ?? {}).length === 0) return undefined;
    if ((await readIfThere(join(directory, "bun.lock"))) === undefined) return refuse("plugin_invalid", { field: "bun.lock", reason: "it is missing, and package.json has dependencies" });
    const { bun, runner } = this.#options;
    const args = ["install", "--frozen-lockfile", "--production", "--ignore-scripts"];
    const done = await runner.exec(bun, args, { cwd: directory, env: { ...this.#env, ...AS_BUN }, timeoutMs: PLUGIN_PACKAGES_TIMEOUT_MS });
    if (done.exitCode === 0) return undefined;
    return refuse("plugin_failed", { reason: done.timedOut ? "installing its packages took too long" : `installing its packages failed: ${done.stderr.trim().split("\n").at(-1) ?? ""}` });
  }

  remove(folder: string): Promise<void> {
    return rm(this.#path("installed", folder), { recursive: true, force: true });
  }

  async skill(folder: string, path: string): Promise<string | undefined> {
    const bytes = await readIfThere(this.#path("installed", folder, path));
    return bytes && skillText(bytes);
  }

  /** Where a plugin keeps what it likes, by its short name: the same through every version of it. */
  dataOf(key: string): string {
    return this.#path("data", key);
  }

  async openData(key: string): Promise<void> {
    await mkdir(this.dataOf(key), { recursive: true, mode: 0o700 });
  }

  async hasData(key: string): Promise<boolean> {
    return (await readdir(this.dataOf(key)).catch(() => [])).length > 0;
  }

  /** A replacement for the original account must start with a fresh directory. */
  async retireData(key: string) {
    if (await this.hasData(key)) await rename(this.dataOf(key), this.dataOf(`${key}.removed-${this.#options.newId()}`));
  }
  /** After a plugin is gone. What it kept stays for the next time it is installed, unless `all`. */
  async closeData(key: string, all: boolean): Promise<void> {
    if (all) await rm(this.dataOf(key), { recursive: true, force: true });
    else if (!(await this.hasData(key))) await rmdir(this.dataOf(key)).catch(() => undefined);
  }

  /** At start: folders an interrupted installation or removal left behind, and pictures nothing shows any more. */
  async prune(folders: ReadonlySet<string>, icons: ReadonlySet<string>): Promise<void> {
    await rm(this.#path("unpacking"), { recursive: true, force: true });
    for (const folder of await readdir(this.#path("installed")).catch(() => [])) if (!folders.has(folder)) await this.remove(folder);
    for (const file of await readdir(this.#path("icons")).catch(() => [])) if (!icons.has(basename(file, ".png"))) await rm(this.#path("icons", file), { force: true });
  }

  /** How to start it. `--no-install` keeps Bun from fetching a package it does not find. */
  child(folder: string, manifest: PluginManifest): ChildSpec {
    const cwd = this.#path("installed", folder);
    const [program = "", ...args] = manifest.server;
    const common = { cwd, maxLineBytes: PLUGIN_LINE_MAX_BYTES };
    if (program === BUN_EXECUTABLE) return { ...common, program: this.#options.bun, args: ["run", "--no-install", ...args], env: { ...this.#env, ...AS_BUN } };
    return { ...common, program: program.includes("/") ? join(cwd, program) : program, args, env: this.#env };
  }
}

async function readIfThere(path: string): Promise<Uint8Array | undefined> {
  try {
    return new Uint8Array(await readFile(path));
  } catch (error) {
    if (typeof error === "object" && error !== null && Reflect.get(error, "code") === "ENOENT") return undefined;
    throw error;
  }
}
