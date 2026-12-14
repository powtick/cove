// M2b B7 node-side file panel operations (`fs/list`, `fs/read`, `fs/write`, `fs/trash`, `fs/download`,
// `fs/watch`, `fs/unwatch`, `fs/git_status`, `fs/git_diff`) obeying `docs/architecture/files.md` with
// FD-bound verification (`O_NOFOLLOW` / `O_DIRECTORY` + `fstat` + hard-link inode checks).
import type { Dirent } from "node:fs";
import { type FileHandle, lstat, readdir, rename } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { type JsonValue, timestampFromMillis } from "@agent-bridge/protocol";
import * as z from "zod";

import { OPS } from "../../ops/index.js";
import type { Clock, Scheduler } from "../../platform/clock.js";
import { sha256Hex } from "../../platform/crypto.js";
import type { NodeHttpClient } from "../../platform/http.js";
import type { CommandRunner } from "../../platform/process.js";
import {
  blobChunks,
  errnoCode,
  hashFileHandle,
  isAccessDeniedErrno,
  publishNewFileExclusive,
  readAllFromHandle,
  readSliceFromHandle,
  sameFileIdentity,
  writeTempFileNoFollow,
} from "../../platform/safe-fs.js";
import { createOsTrashMover, type TrashMover, type TrashPlatform } from "../../platform/trash.js";
import type { FsWatchFactory } from "../../platform/watch.js";
import { FS_BINARY_SNIFF_BYTES, FS_DOWNLOAD_TTL_MS, FS_EDIT_MAX_BYTES } from "../../shared/constants.js";
import { runDetached } from "../../shared/detached.js";
import { removeIfExists } from "../../shared/json-file.js";
import { errorCodeForLog, type Logger, noopLogger } from "../../shared/log.js";
import type { OpCallOutcome } from "../hub-link/control.js";
import { buildHttpUrl } from "../hub-link/links.js";
import { handleFsGitDiff, handleFsGitStatus, type RepoGitStatusSnapshot, readRepoGitStatus } from "./git.js";
import { detectMimeType, type GitMark, isBinaryContent } from "./git-diff-parse.js";
import type { PathPolicy } from "./policy.js";
import { isPathWithin, paginateSortedItems } from "./policy-rules.js";
import { FsWatchManager } from "./watch.js";

const DEFAULT_READ_CHUNK_BYTES = 256 * 1024;
const DEFAULT_NEW_FILE_MODE = 0o644;

/** Accepts hub-allocated optional `download` id alongside `OPS["fs/download"].params`. */
const FsDownloadNodeParamsSchema = OPS["fs/download"].params.extend({
  download: z.string().min(1).optional(),
});

export interface FsBlobUploadSource {
  readonly baseAddr: string;
  readonly bearerToken: string;
  readonly fingerprint?: string;
}

export interface FsOpsOptions {
  readonly policy: PathPolicy;
  readonly runner: CommandRunner;
  readonly clock: Clock;
  readonly scheduler: Scheduler;
  readonly generateId: () => string;
  readonly resolveSessionCwd: (session: string) => string | undefined;
  readonly onFsChanged: (watchId: string, paths: readonly string[]) => void;
  readonly http?: NodeHttpClient;
  readonly getBlobSource?: () => FsBlobUploadSource | undefined;
  readonly trashMover?: TrashMover;
  readonly trashPlatform?: TrashPlatform;
  readonly watchFactory?: FsWatchFactory;
  readonly log?: Logger;
}

interface ListedItem {
  readonly name: string;
  readonly path: string;
  readonly kind: "file" | "dir" | "link";
  readonly size?: number;
  readonly mtime: string;
  readonly git?: GitMark;
  readonly has_changes?: boolean;
}

function fail(name: string, message: string, extra?: Record<string, JsonValue>): OpCallOutcome {
  return { ok: false, error: { name, retryable: false, message, ...(extra ?? {}) } };
}

function dirHasGitChanges(dirPath: string, gitStatus: RepoGitStatusSnapshot | undefined): boolean {
  if (!gitStatus) return false;
  for (const item of gitStatus.items) {
    if (item.path !== dirPath && isPathWithin(item.path, dirPath)) return true;
  }
  return false;
}

function appendDeletedGitEntries(realDir: string, existingNames: ReadonlySet<string>, gitStatus: RepoGitStatusSnapshot | undefined, fallbackMtime: string, out: ListedItem[]): void {
  if (!gitStatus) return;
  for (const item of gitStatus.items) {
    if (item.status !== "D") continue;
    if (dirname(item.path) !== realDir) continue;
    const name = basename(item.path);
    if (existingNames.has(name)) continue;
    out.push({ name, path: item.path, kind: "file", mtime: fallbackMtime, git: "D" });
  }
}

export class FsOps {
  readonly #policy: PathPolicy;
  readonly #runner: CommandRunner;
  readonly #clock: Clock;
  readonly #generateId: () => string;
  readonly #resolveSessionCwd: (session: string) => string | undefined;
  readonly #http: NodeHttpClient | undefined;
  readonly #getBlobSource: (() => FsBlobUploadSource | undefined) | undefined;
  readonly #trashMover: TrashMover;
  readonly #trashPlatform: TrashPlatform | undefined;
  readonly #watches: FsWatchManager;
  readonly #log: Logger;
  readonly #writeLocks = new Map<string, Promise<void>>();
  readonly #inFlightUploads = new Set<Promise<void>>();

  constructor(options: FsOpsOptions) {
    this.#policy = options.policy;
    this.#runner = options.runner;
    this.#clock = options.clock;
    this.#generateId = options.generateId;
    this.#resolveSessionCwd = options.resolveSessionCwd;
    this.#http = options.http;
    this.#getBlobSource = options.getBlobSource;
    this.#trashMover = options.trashMover ?? createOsTrashMover();
    this.#trashPlatform = options.trashPlatform;
    this.#log = options.log ?? noopLogger;
    this.#watches = new FsWatchManager({
      policy: options.policy,
      scheduler: options.scheduler,
      generateId: options.generateId,
      onChanged: options.onFsChanged,
      ...(options.watchFactory === undefined ? {} : { watchFactory: options.watchFactory }),
    });
  }

  get activeWatchCount(): number {
    return this.#watches.activeCount;
  }

  /** Resolves once all detached `PUT /node/blobs/{download}` uploads have settled. */
  async idle(): Promise<void> {
    await Promise.all([...this.#inFlightUploads]);
  }

  /** Closes every active OS file watcher (called on `NodeRuntime.stop()`). */
  stop(): void {
    this.#watches.closeAll();
  }

  async list(rawParams: JsonValue): Promise<OpCallOutcome> {
    const parsed = OPS["fs/list"].params.safeParse(rawParams);
    if (!parsed.success) return fail("invalid_params", parsed.error.message);

    const opened = await this.#policy.openVerifiedDir(parsed.data.path);
    if (!opened.ok) return fail(opened.error, opened.message);

    try {
      let dirents: Dirent[];
      try {
        dirents = await readdir(opened.realPath, { withFileTypes: true });
      } catch (err) {
        return fail(isAccessDeniedErrno(errnoCode(err)) ? "path_denied" : "not_found", "directory cannot be listed");
      }

      if (!(await this.#policy.verifyPathIdentity(opened.realPath, opened.stat))) {
        return fail("path_denied", "directory identity changed during list");
      }

      const gitStatus = await readRepoGitStatus(opened.realPath, this.#runner, this.#policy);
      const items = await this.#buildListedItems(opened.realPath, dirents, gitStatus, timestampFromMillis(Math.trunc(opened.stat.mtimeMs)));
      const filtered = parsed.data.only_changed === true ? items.filter((i) => i.git !== undefined || i.has_changes === true) : items;
      filtered.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

      const page = paginateSortedItems(filtered, (i) => i.name, {
        ...(parsed.data.after === undefined ? {} : { after: parsed.data.after }),
        ...(parsed.data.limit === undefined ? {} : { limit: parsed.data.limit }),
      });

      return {
        ok: true,
        result: {
          items: page.items.map((item) => ({ ...item })),
          ...(page.next === undefined ? {} : { next: page.next }),
        },
      };
    } finally {
      await opened.handle.close().catch(() => undefined);
    }
  }

  async read(rawParams: JsonValue): Promise<OpCallOutcome> {
    const parsed = OPS["fs/read"].params.safeParse(rawParams);
    if (!parsed.success) return fail("invalid_params", parsed.error.message);

    const opened = await this.#policy.openVerifiedFile(parsed.data.path);
    if (!opened.ok) return fail(opened.error, opened.message);

    try {
      const totalBytes = opened.stat.size;
      const head = await readSliceFromHandle(opened.handle, 0, Math.min(totalBytes, FS_BINARY_SNIFF_BYTES));
      const binary = isBinaryContent(head);
      const version = await hashFileHandle(opened.handle);
      const editable = !binary && totalBytes <= FS_EDIT_MAX_BYTES && opened.writable;

      if (binary) {
        return {
          ok: true,
          result: { content_base64: "", total_bytes: totalBytes, version, binary: true, editable: false, eof: true },
        };
      }

      const offset = parsed.data.offset ?? 0;
      const requestedLen = Math.min(parsed.data.length ?? DEFAULT_READ_CHUNK_BYTES, FS_EDIT_MAX_BYTES);
      const remaining = Math.max(0, totalBytes - offset);
      const chunk = await readSliceFromHandle(opened.handle, offset, Math.min(remaining, requestedLen));
      const eof = offset + chunk.byteLength >= totalBytes;

      return {
        ok: true,
        result: {
          content_base64: Buffer.from(chunk).toString("base64"),
          total_bytes: totalBytes,
          version,
          binary: false,
          editable,
          eof,
        },
      };
    } finally {
      await opened.handle.close().catch(() => undefined);
    }
  }

  async write(rawParams: JsonValue): Promise<OpCallOutcome> {
    const parsed = OPS["fs/write"].params.safeParse(rawParams);
    if (!parsed.success) return fail("invalid_params", parsed.error.message);

    const checked = await this.#policy.resolveForWrite(parsed.data.path);
    if (!checked.ok) return fail(checked.error, checked.message);

    const nextBytes = new Uint8Array(Buffer.from(parsed.data.text, "utf8"));
    if (nextBytes.byteLength > FS_EDIT_MAX_BYTES) {
      return fail("file_too_large", `file exceeds maximum editable size (${FS_EDIT_MAX_BYTES} bytes)`);
    }

    return this.#withWriteLock(checked.realPath, () =>
      parsed.data.base_version === null ? this.#createNewFile(parsed.data.path, checked.realPath, nextBytes) : this.#updateExistingFile(parsed.data.path, nextBytes, parsed.data.base_version),
    );
  }

  async trash(rawParams: JsonValue): Promise<OpCallOutcome> {
    const parsed = OPS["fs/trash"].params.safeParse(rawParams);
    if (!parsed.success) return fail("invalid_params", parsed.error.message);

    // Check both the resolved target (blocks symlinks/hard-links to secret or out-of-home targets) and the entry's parent dir.
    const targetCheck = await this.#policy.resolveForWrite(parsed.data.path);
    if (!targetCheck.ok) return fail(targetCheck.error, targetCheck.message);

    const parentDir = await this.#policy.openVerifiedDir(dirname(parsed.data.path), { forWrite: true });
    if (!parentDir.ok) return fail(parentDir.error, parentDir.message);

    try {
      const entryPath = join(parentDir.realPath, basename(parsed.data.path));
      const existing = await lstat(entryPath).catch(() => undefined);
      if (!existing) return fail("not_found", `path not found: ${parsed.data.path}`);

      if (existing.isFile()) {
        const verified = await this.#policy.openVerifiedFile(entryPath, { forWrite: true });
        if (!verified.ok) return fail(verified.error, verified.message);
        await verified.handle.close().catch(() => undefined);
        if (!sameFileIdentity(existing, verified.stat)) return fail("path_denied", "file identity changed during trash");
      }

      if (!(await this.#policy.verifyPathIdentity(parentDir.realPath, parentDir.stat))) {
        return fail("path_denied", "parent directory identity changed during trash");
      }

      const homeDir = await this.#policy.canonicalHomeDir();
      await this.#trashMover.moveToTrash(entryPath, {
        homeDir,
        ...(this.#trashPlatform === undefined ? {} : { platform: this.#trashPlatform }),
        nowMs: this.#clock.now(),
      });
      return { ok: true, result: {} };
    } finally {
      await parentDir.handle.close().catch(() => undefined);
    }
  }

  async download(rawParams: JsonValue): Promise<OpCallOutcome> {
    const parsed = FsDownloadNodeParamsSchema.safeParse(rawParams);
    if (!parsed.success) return fail("invalid_params", parsed.error.message);

    const opened = await this.#policy.openVerifiedFile(parsed.data.path);
    if (!opened.ok) return fail(opened.error, opened.message);

    let ownershipTransferred = false;
    try {
      const head = await readSliceFromHandle(opened.handle, 0, Math.min(opened.stat.size, FS_BINARY_SNIFF_BYTES));
      const binary = isBinaryContent(head);
      const mime = detectMimeType(opened.realPath, head, binary);
      const downloadId = parsed.data.download ?? this.#generateId();
      const expiresAt = timestampFromMillis(this.#clock.now() + FS_DOWNLOAD_TTL_MS);

      // Hand the already-verified open FileHandle directly to the detached upload so path swaps after return cannot redirect bytes.
      ownershipTransferred = this.#scheduleBlobUpload(downloadId, opened.handle, opened.stat.size, mime);
      return {
        ok: true,
        result: { download: downloadId, size: opened.stat.size, mime, expires_at: expiresAt },
      };
    } finally {
      if (!ownershipTransferred) {
        await opened.handle.close().catch(() => undefined);
      }
    }
  }

  watch(rawParams: JsonValue): Promise<OpCallOutcome> {
    return this.#watches.watch(rawParams);
  }

  unwatch(rawParams: JsonValue): OpCallOutcome {
    return this.#watches.unwatch(rawParams);
  }

  gitStatus(rawParams: JsonValue): Promise<OpCallOutcome> {
    return handleFsGitStatus(rawParams, {
      runner: this.#runner,
      policy: this.#policy,
      resolveSessionCwd: this.#resolveSessionCwd,
    });
  }

  gitDiff(rawParams: JsonValue): Promise<OpCallOutcome> {
    return handleFsGitDiff(rawParams, {
      runner: this.#runner,
      policy: this.#policy,
      resolveSessionCwd: this.#resolveSessionCwd,
    });
  }

  async #buildListedItems(realDir: string, dirents: readonly Dirent[], gitStatus: RepoGitStatusSnapshot | undefined, dirMtime: string): Promise<ListedItem[]> {
    const items: ListedItem[] = [];
    const seen = new Set<string>();
    for (const entry of dirents) {
      const fullPath = join(realDir, entry.name);
      const ls = await lstat(fullPath).catch(() => undefined);
      if (!ls) continue;
      seen.add(entry.name);
      const kind: "file" | "dir" | "link" = ls.isSymbolicLink() ? "link" : ls.isDirectory() ? "dir" : "file";
      const mtime = timestampFromMillis(Math.trunc(ls.mtimeMs));
      const git = kind === "dir" ? undefined : gitStatus?.byPath.get(fullPath);
      const hasChanges = kind === "dir" && dirHasGitChanges(fullPath, gitStatus);
      items.push({
        name: entry.name,
        path: fullPath,
        kind,
        ...(kind === "file" ? { size: ls.size } : {}),
        mtime,
        ...(git === undefined ? {} : { git }),
        ...(hasChanges ? { has_changes: true } : {}),
      });
    }
    appendDeletedGitEntries(realDir, seen, gitStatus, dirMtime, items);
    return items;
  }

  async #createNewFile(rawPath: string, realPath: string, nextBytes: Uint8Array): Promise<OpCallOutcome> {
    const parentDir = await this.#policy.openVerifiedDir(dirname(rawPath), { forWrite: true });
    if (!parentDir.ok) return fail(parentDir.error, parentDir.message);

    try {
      const targetPath = join(parentDir.realPath, basename(realPath));
      const existing = await lstat(targetPath).catch(() => undefined);
      if (existing !== undefined) return fail("file_exists", `file already exists: ${targetPath}`);

      const tmpPath = await writeTempFileNoFollow(parentDir.realPath, "cove-fs", nextBytes, DEFAULT_NEW_FILE_MODE);
      if (!(await this.#policy.verifyPathIdentity(parentDir.realPath, parentDir.stat))) {
        await removeIfExists(tmpPath).catch(() => undefined);
        return fail("path_denied", "parent directory identity changed during write");
      }
      const published = await publishNewFileExclusive(tmpPath, targetPath);
      if (published === "exists") return fail("file_exists", `file already exists: ${targetPath}`);
      return { ok: true, result: { version: sha256Hex(nextBytes) } };
    } finally {
      await parentDir.handle.close().catch(() => undefined);
    }
  }

  async #updateExistingFile(rawPath: string, nextBytes: Uint8Array, baseVersion: string): Promise<OpCallOutcome> {
    const opened = await this.#policy.openVerifiedFile(rawPath, { forWrite: true });
    if (!opened.ok) return fail(opened.error, opened.message);

    const parentDir = await this.#policy.openVerifiedDir(dirname(opened.realPath), { forWrite: true });
    if (!parentDir.ok) {
      await opened.handle.close().catch(() => undefined);
      return fail(parentDir.error, parentDir.message);
    }

    try {
      if (opened.stat.size > FS_EDIT_MAX_BYTES) {
        return fail("file_too_large", `file exceeds maximum editable size (${FS_EDIT_MAX_BYTES} bytes)`);
      }
      const currentBytes = await readAllFromHandle(opened.handle, FS_EDIT_MAX_BYTES);
      const currentVersion = sha256Hex(currentBytes);
      if (currentVersion !== baseVersion) {
        return fail("file_changed", "file changed on disk since last read", { current_version: currentVersion });
      }

      const mode = opened.stat.mode & 0o777;
      const tmpPath = await writeTempFileNoFollow(parentDir.realPath, "cove-fs", nextBytes, mode === 0 ? DEFAULT_NEW_FILE_MODE : mode);
      try {
        const stillSameParent = await this.#policy.verifyPathIdentity(parentDir.realPath, parentDir.stat);
        const stillSameTarget = await this.#policy.verifyPathIdentity(opened.realPath, opened.stat);
        if (!stillSameParent || !stillSameTarget) {
          await removeIfExists(tmpPath).catch(() => undefined);
          return fail("path_denied", "path identity changed during write");
        }
        await rename(tmpPath, opened.realPath);
      } catch (error) {
        await removeIfExists(tmpPath).catch(() => undefined);
        throw error;
      }
      return { ok: true, result: { version: sha256Hex(nextBytes) } };
    } finally {
      await opened.handle.close().catch(() => undefined);
      await parentDir.handle.close().catch(() => undefined);
    }
  }

  async #withWriteLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.#writeLocks.get(key) ?? Promise.resolve();
    let release: (() => void) | undefined;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chain = prev.then(() => next);
    this.#writeLocks.set(key, chain);
    await prev;
    try {
      return await fn();
    } finally {
      release?.();
      if (this.#writeLocks.get(key) === chain) {
        this.#writeLocks.delete(key);
      }
    }
  }

  #scheduleBlobUpload(downloadId: string, handle: FileHandle, size: number, mime: string): boolean {
    const uploadFn = this.#http?.upload;
    const source = this.#getBlobSource?.();
    if (!uploadFn || !source) return false;

    const task = (async () => {
      try {
        const url = buildHttpUrl(source.baseAddr, `/node/blobs/${encodeURIComponent(downloadId)}`);
        const res = await uploadFn({
          url,
          bearerToken: source.bearerToken,
          size,
          body: blobChunks(handle, size),
          contentType: mime,
          ...(source.fingerprint === undefined ? {} : { fingerprint: source.fingerprint }),
        });
        if (!res.ok) {
          this.#log.warn("fs_blob_upload_failed", { download: downloadId, status: res.status });
        }
      } finally {
        await handle.close().catch(() => undefined);
      }
    })().catch((error: unknown) => {
      this.#log.warn("fs_blob_upload_error", { download: downloadId, code: errorCodeForLog(error) });
    });

    this.#inFlightUploads.add(task);
    runDetached(
      "fs_blob_upload",
      task.finally(() => {
        this.#inFlightUploads.delete(task);
      }),
    );
    return true;
  }
}
