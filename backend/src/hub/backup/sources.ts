// What a backup takes from the hub (docs/architecture/storage.md “Automatic backup and failure recovery”): `pg_dump` of the database,
// the data directory's non-secret files as they are (`config.json` without the database password), attachments
// hard-linked against the previous backup, and the secrets for the key bundle. The hub's start-up code says where
// each file lives; this file only reads them.
import { readFile } from "node:fs/promises";

import type { CommandRunner } from "../../platform/process.js";
import { decodeRecoveryKey, type RecoveryKey } from "./key-bundle.js";
import { BackupError, type BackupSources, type BackupTree } from "./service.js";

export interface DataDirLayout {
  /** `config.json`; its `database_url` goes into the backup without the password. */
  readonly config: string;
  /** Other non-secret files, by their name in the backup (the hub id, the certificate). */
  readonly plain: Readonly<Record<string, string>>;
  /** Attachments and what plugins consist of and keep. */
  readonly trees: readonly BackupTree[];
  /** Files for the key bundle, by their name in it (certificate key, APNs key, database password, `master.key`). */
  readonly secrets: Readonly<Record<string, string>>;
  /** The recovery key file (never backed up). */
  readonly recoveryKey: string;
}

export interface DataDirSourcesOptions {
  readonly layout: DataDirLayout;
  readonly databaseUrl: string;
  readonly runner: CommandRunner;
  /** The environment `pg_dump` runs with (it needs `PATH`); the password is added as `PGPASSWORD`. */
  readonly env: Readonly<Record<string, string>>;
  readonly pgDump?: string;
}

/** The name the database password has in the key bundle when it was part of `database_url`. */
export const DATABASE_PASSWORD_ENTRY = "database_password";

export class DataDirSources implements BackupSources {
  readonly #options: DataDirSourcesOptions;

  constructor(options: DataDirSourcesOptions) {
    this.#options = options;
  }

  async dumpDatabase(file: string): Promise<void> {
    const { url, password } = splitPassword(this.#options.databaseUrl);
    const env = password === undefined ? { ...this.#options.env } : { ...this.#options.env, PGPASSWORD: password };
    const args = ["--format=custom", "--no-password", "--file", file, "--dbname", url];
    const result = await this.#options.runner.exec(this.#options.pgDump ?? "pg_dump", args, { env });
    if (result.notFound === true) throw new BackupError("pg_dump_missing");
    if (result.exitCode === 0) return;
    if (/no space left on device/i.test(result.stderr)) throw new BackupError("disk_full", result.stderr.trim());
    throw new BackupError("pg_dump_failed", result.stderr.trim());
  }

  async plainFiles(): Promise<Readonly<Record<string, Uint8Array>>> {
    const { layout } = this.#options;
    const files: Record<string, Uint8Array> = {};
    const config = await readIfThere(layout.config);
    if (config !== undefined) files["config.json"] = configWithoutPassword(config);
    for (const [name, path] of Object.entries(layout.plain)) {
      const bytes = await readIfThere(path);
      if (bytes !== undefined) files[name] = bytes;
    }
    return files;
  }

  trees(): readonly BackupTree[] {
    return this.#options.layout.trees;
  }

  async secrets(): Promise<Readonly<Record<string, Uint8Array>>> {
    const entries: Record<string, Uint8Array> = {};
    for (const [name, path] of Object.entries(this.#options.layout.secrets)) {
      const bytes = await readIfThere(path);
      if (bytes !== undefined) entries[name] = bytes;
    }
    const { password } = splitPassword(this.#options.databaseUrl);
    if (password !== undefined) entries[DATABASE_PASSWORD_ENTRY] = new TextEncoder().encode(password);
    return entries;
  }

  async recoveryKey(): Promise<RecoveryKey> {
    return decodeRecoveryKey(await readFile(this.#options.layout.recoveryKey));
  }
}

/** A connection URL without its password, and the password (decoded) when it had one. */
export function splitPassword(databaseUrl: string): { readonly url: string; readonly password: string | undefined } {
  let parsed: URL;
  try {
    parsed = new URL(databaseUrl);
  } catch {
    return { url: databaseUrl, password: undefined };
  }
  if (parsed.password === "") return { url: databaseUrl, password: undefined };
  const password = decodeURIComponent(parsed.password);
  parsed.password = "";
  return { url: parsed.toString(), password };
}

/** `config.json` as it goes into the backup: the same, with `database_url` stripped of its password. */
export function configWithoutPassword(bytes: Uint8Array): Uint8Array {
  const config: unknown = JSON.parse(new TextDecoder().decode(bytes));
  if (typeof config !== "object" || config === null || Array.isArray(config)) throw new Error("config.json is not an object");
  const url: unknown = Reflect.get(config, "database_url");
  if (typeof url !== "string") return bytes;
  return new TextEncoder().encode(`${JSON.stringify({ ...config, database_url: splitPassword(url).url }, null, 2)}\n`);
}

async function readIfThere(path: string): Promise<Uint8Array | undefined> {
  try {
    return new Uint8Array(await readFile(path));
  } catch (error) {
    if (typeof error === "object" && error !== null && Reflect.get(error, "code") === "ENOENT") return undefined;
    throw error;
  }
}
