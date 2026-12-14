// File-backed ABP Outbox (`~/.cove/node/outbox/`): crash-safe append-only records + atomic checkpoints.
// Maps ENOSPC/EACCES to Cove's `outbox_disk_full` / `outbox_permission`, reports errors & recovery,
// and never silently drops writes.
import { chmod, open, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type { Outbox, OutboxContents, OutboxRecord } from "@agent-bridge/bridge";
import * as z from "zod";

import { NODE_LOCAL_FORMAT_VERSION } from "../../shared/constants.js";
import { ensureSecureDir, SECURE_FILE_MODE, writeTextAtomic } from "../../shared/json-file.js";
import type { OutboxError } from "../../shared/schemas/device.js";

const OutboxMetaSchema = z.object({
  format: z.literal(NODE_LOCAL_FORMAT_VERSION),
});

export interface OutboxStateUpdate {
  readonly pending_bytes: number;
  readonly error?: OutboxError;
}

export interface FileOutboxFs {
  ensureDir(dir: string): Promise<void>;
  readText(path: string): Promise<string | undefined>;
  appendSynced(path: string, text: string): Promise<void>;
  writeTextAtomic(path: string, text: string): Promise<void>;
  fileSize(path: string): Promise<number>;
}

export interface FileOutboxOptions {
  readonly dir: string;
  readonly onStateChange?: (state: OutboxStateUpdate) => void;
  readonly fs?: FileOutboxFs;
}

function errnoCode(error: unknown): string | undefined {
  if (typeof error === "object" && error !== null && "code" in error && typeof error.code === "string") {
    return error.code;
  }
  return undefined;
}

/** Maps OS filesystem errors to Cove's `OutboxError` enum. */
export function classifyOutboxError(error: unknown): OutboxError | undefined {
  const code = errnoCode(error);
  if (code === "ENOSPC" || code === "EDQUOT") return "outbox_disk_full";
  if (code === "EACCES" || code === "EPERM" || code === "EROFS") return "outbox_permission";
  return undefined;
}

function createRealOutboxFs(): FileOutboxFs {
  return {
    ensureDir: ensureSecureDir,
    async readText(path) {
      try {
        return await readFile(path, "utf8");
      } catch (error) {
        if (errnoCode(error) === "ENOENT") return undefined;
        throw error;
      }
    },
    async appendSynced(path, text) {
      const handle = await open(path, "a", SECURE_FILE_MODE);
      try {
        await handle.writeFile(text, "utf8");
        await handle.sync();
      } finally {
        await handle.close();
      }
      await chmod(path, SECURE_FILE_MODE);
    },
    writeTextAtomic(path, text) {
      return writeTextAtomic(path, text, SECURE_FILE_MODE);
    },
    async fileSize(path) {
      try {
        return (await stat(path)).size;
      } catch (error) {
        if (errnoCode(error) === "ENOENT") return 0;
        throw error;
      }
    },
  };
}

function parseRecordLine(line: string): OutboxRecord {
  const space = line.indexOf(" ");
  if (space <= 0) throw new Error(`malformed outbox line: missing record number`);
  const n = Number(line.slice(0, space));
  if (!Number.isInteger(n) || n < 1) throw new Error(`malformed outbox record number: ${line.slice(0, space)}`);
  return { n, data: line.slice(space + 1) };
}

function formatRecordLine(record: OutboxRecord): string {
  return `${record.n} ${record.data}\n`;
}

export class FileOutbox implements Outbox {
  readonly #dir: string;
  readonly #metaFile: string;
  readonly #checkpointFile: string;
  readonly #recordsFile: string;
  readonly #fs: FileOutboxFs;
  readonly #onStateChange: ((state: OutboxStateUpdate) => void) | undefined;
  #pendingBytes = 0;
  #lastError: OutboxError | undefined;

  constructor(options: FileOutboxOptions) {
    this.#dir = options.dir;
    this.#metaFile = join(options.dir, "meta.json");
    this.#checkpointFile = join(options.dir, "checkpoint.json");
    this.#recordsFile = join(options.dir, "records.jsonl");
    this.#fs = options.fs ?? createRealOutboxFs();
    this.#onStateChange = options.onStateChange;
  }

  get pendingBytes(): number {
    return this.#pendingBytes;
  }

  get lastError(): OutboxError | undefined {
    return this.#lastError;
  }

  async read(): Promise<OutboxContents> {
    await this.#fs.ensureDir(this.#dir);
    await this.#ensureMeta();

    const checkpointText = await this.#fs.readText(this.#checkpointFile);
    const checkpoint = checkpointText?.trim();
    const recordsText = await this.#fs.readText(this.#recordsFile);
    const records: OutboxRecord[] = [];
    if (recordsText !== undefined && recordsText.length > 0) {
      for (const rawLine of recordsText.split("\n")) {
        if (rawLine.length === 0) continue;
        records.push(parseRecordLine(rawLine));
      }
    }
    this.#pendingBytes = await this.#fs.fileSize(this.#recordsFile);
    return {
      ...(checkpoint === undefined || checkpoint.length === 0 ? {} : { checkpoint }),
      records,
    };
  }

  async append(records: readonly OutboxRecord[]): Promise<void> {
    if (records.length === 0) return;
    const payload = records.map(formatRecordLine).join("");
    try {
      await this.#fs.ensureDir(this.#dir);
      await this.#fs.appendSynced(this.#recordsFile, payload);
      this.#pendingBytes = await this.#fs.fileSize(this.#recordsFile);
      this.#markRecovered();
    } catch (error) {
      this.#markError(error);
      throw error;
    }
  }

  async checkpoint(checkpoint: string, through: number): Promise<void> {
    try {
      await this.#fs.ensureDir(this.#dir);
      await this.#fs.writeTextAtomic(this.#checkpointFile, `${checkpoint}\n`);
      const existing = await this.#fs.readText(this.#recordsFile);
      const remaining: string[] = [];
      if (existing !== undefined && existing.length > 0) {
        for (const rawLine of existing.split("\n")) {
          if (rawLine.length === 0) continue;
          const record = parseRecordLine(rawLine);
          if (record.n > through) remaining.push(`${rawLine}\n`);
        }
      }
      await this.#fs.writeTextAtomic(this.#recordsFile, remaining.join(""));
      this.#pendingBytes = await this.#fs.fileSize(this.#recordsFile);
      this.#markRecovered();
    } catch (error) {
      this.#markError(error);
      throw error;
    }
  }

  async #ensureMeta(): Promise<void> {
    const existing = await this.#fs.readText(this.#metaFile);
    if (existing !== undefined) {
      let raw: unknown;
      try {
        raw = JSON.parse(existing);
      } catch (error) {
        throw new Error(`corrupt outbox meta.json: ${error instanceof Error ? error.message : String(error)}`);
      }
      const parsed = OutboxMetaSchema.safeParse(raw);
      if (!parsed.success) throw new Error(`unsupported outbox meta format: ${parsed.error.message}`);
      return;
    }
    await this.#fs.writeTextAtomic(this.#metaFile, `${JSON.stringify({ format: NODE_LOCAL_FORMAT_VERSION }, null, 2)}\n`);
  }

  #markError(error: unknown): void {
    const mapped = classifyOutboxError(error);
    if (mapped === undefined) return;
    const changed = this.#lastError !== mapped;
    this.#lastError = mapped;
    if (changed) {
      this.#onStateChange?.({ pending_bytes: this.#pendingBytes, error: mapped });
    }
  }

  #markRecovered(): void {
    if (this.#lastError === undefined) return;
    this.#lastError = undefined;
    this.#onStateChange?.({ pending_bytes: this.#pendingBytes });
  }
}
