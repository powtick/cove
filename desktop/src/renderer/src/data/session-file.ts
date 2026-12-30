// File operations stay on the session's device. The only absolute paths a renderer resolves
// are paths on that node. Downloads cross the same pinned connection as attachments.
import { OPS, type OpResult, opMethod, SHARED_CONSTANTS } from "@cove/backend/ops";
import type { HandOff, HubBridge } from "../../../shared/bridge";
import { basenameFor, displayRelativePathFor, type Entry, isAbsolutePathFor, type Mention } from "../shared";
import { call, PAGE_LIMIT } from "./cove";
import { browseFoldersOp } from "./create-ops";
import type { HubDataRuntime } from "./hub";
import { CoveError } from "./link";
import { getRequestStatus, type IdGenerator, readyLinkFor, unknownRequestId } from "./session-actions";
import { topicRepoLimits, unscoped } from "./view";

type Mark = NonNullable<Entry["git"]>;
const known = (s: string | undefined): s is Mark => s === "M" || s === "D" || s === "A" || s === "U";

export function locationOf(runtime: HubDataRuntime, key: string) {
  const scope = unscoped(key);
  if (!scope) return;
  const domain = runtime.store.getState().domains[scope.hub];
  if (!domain) return;
  const session = domain.data.sessions[scope.id];
  const home = !session && topicRepoLimits(domain) ? Object.values(domain.data.topics).find((t) => t.home?.ready && t.home.files === scope.id)?.home : undefined;
  const device = home?.device ?? session?.device;
  if (!device || session?.archived_at) return;
  const workspace = session?.summary.workspace?.id;
  const root = home?.path ?? session?.worktree?.path ?? (workspace && domain.data.workspaces[workspace]?.path);
  const platform = domain.data.devices[device]?.platform ?? "linux";
  if (!root || !isAbsolutePathFor(platform, root)) return;
  const connection = domain.ready && domain.state.kind === "connected" ? domain.state.link : undefined;
  return { ...scope, device, platform, root, connection };
}

async function pages<T>(read: (after?: string) => Promise<{ items: T[]; next?: string | undefined }>): Promise<T[]> {
  const all: T[] = [];
  let after: string | undefined;
  do {
    const page = await read(after);
    all.push(...page.items);
    if (page.next && page.next === after) throw new CoveError("bad_response");
    after = page.next;
  } while (after);
  return all;
}

/** The hub may have committed this write. Verify its id before the next write. */
export class UnconfirmedWrite extends Error {
  constructor(
    readonly requestId: string,
    readonly path: string,
  ) {
    super("result_unknown");
  }
}

export interface WorkspaceBinary {
  size: number;
  mime: string;
  blob?: Blob;
  staged?: { ref: string; expires: number };
}

export interface TextPage {
  text: string;
  next?: (() => Promise<TextPage>) | undefined;
}

/** The byte offset counts the original bytes, including partial UTF-8 characters and CRLF. */
async function textPages(first: OpResult<"fs/read">, read: (offset: number) => Promise<OpResult<"fs/read">>, limit: number, progress?: (percent: number) => boolean): Promise<TextPage> {
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  let offset = 0;
  const consume = (page: OpResult<"fs/read">): TextPage => {
    if (page.version !== first.version || page.total_bytes !== first.total_bytes || page.binary || page.editable !== first.editable) throw new CoveError("file_changed");
    const bytes = Uint8Array.fromBase64(page.content_base64);
    offset += bytes.length;
    if ((!page.eof && !bytes.length) || offset > first.total_bytes || page.eof !== (offset === first.total_bytes)) throw new CoveError("bad_response");
    const text = decoder.decode(bytes, { stream: !page.eof });
    return page.eof ? { text } : { text, next: async () => consume(await read(offset)) };
  };
  let page = consume(first);
  // Never let a save replace a file with just its first page.
  if (first.total_bytes > limit) return page;
  const parts = [page.text];
  while (page.next) {
    if (progress && !progress(Math.floor((100 * offset) / first.total_bytes))) throw new CoveError("cancelled");
    page = await page.next();
    parts.push(page.text);
  }
  return { text: parts.join("") };
}

async function checkWrite(runtime: HubDataRuntime, hubId: string, { requestId, path }: { requestId: string; path: string }) {
  const result = await getRequestStatus(runtime, hubId, requestId).catch((error: unknown) => {
    if (error instanceof CoveError && error.name === "not_found") throw error;
    throw new UnconfirmedWrite(requestId, path);
  });
  if (result.state === "failed") throw new CoveError(result.error?.name ?? "failed", result.error);
  const done = OPS["fs/write"].result.safeParse(result.result);
  if (result.state !== "done" || result.op !== opMethod("fs/write") || !done.success) throw new UnconfirmedWrite(requestId, path);
  return { path, version: done.data.version };
}

function writeText(ready: () => ReturnType<typeof readyLinkFor>["link"], session: string, ids: IdGenerator, editLimit: number, chunk: number) {
  return async (path: string, text: string, base: string | null, limit = editLimit) => {
    const bytes = new TextEncoder().encode(text);
    if (bytes.length > Math.min(limit, editLimit)) throw new CoveError("file_too_large");
    // Only the final fs/write can touch the file or leave an unconfirmed receipt.
    let upload: string | undefined;
    if (bytes.length > chunk) {
      for (let offset = 0; offset < bytes.length; offset += chunk) {
        const part = bytes.subarray(offset, offset + chunk);
        const ack: OpResult<"fs/write_chunk"> = await call(ready(), "fs/write_chunk", { session, path, upload, offset, total_bytes: bytes.length, content_base64: part.toBase64() });
        if (ack.offset !== offset + part.length || (upload && upload !== ack.upload)) throw new CoveError("bad_response");
        upload = ack.upload;
      }
    }
    const requestId = ids.next();
    try {
      return await call(ready(), "fs/write", { session, request_id: requestId, path, ...(upload ? { upload } : { text }), base_version: base });
    } catch (error) {
      const unknown = unknownRequestId(error, requestId);
      if (unknown) throw new UnconfirmedWrite(unknown, path);
      throw error;
    }
  };
}

function needsDownload(path: string, binary: boolean, resource: boolean) {
  return binary || /\.pdf$/i.test(path) || (resource && /\.svg$/i.test(path));
}

interface SavedFile {
  version: string;
  saved: string[];
}

/** A multi-chunk untracked file needs only its version on the wire. Ignore a stale comparison. */
function fileHunks(file: SavedFile, { hunks, untracked_version }: OpResult<"fs/git_diff">) {
  if (untracked_version !== file.version) return hunks;
  const lines = file.saved.at(-1) === "" ? file.saved.slice(0, -1) : file.saved;
  return [{ old_start: 0, old_lines: 0, new_start: 1, new_lines: lines.length, lines: lines.map((line) => "+" + line) }];
}

function searchHits(items: readonly { path: string; kind: string }[], platform: string, root: string): { path: string; rel: string; kind: "dir" | "file" }[] {
  return items.flatMap(({ path, kind }) => {
    const rel = displayRelativePathFor(platform, root, path);
    return rel && (kind === "dir" || kind === "file") ? [{ path, rel, kind }] : [];
  });
}

export function sessionFiles(runtime: HubDataRuntime, key: string, ids: IdGenerator, download?: HubBridge["downloadFile"]) {
  const location = locationOf(runtime, key);
  if (!location) throw new CoveError("not_found");
  const { hubId, link, id: session } = readyLinkFor(runtime, key);
  const { root, device, platform, connection } = location;
  const { editLimit, chunk } = fileLimits(runtime, hubId);
  const current = () => {
    const where = locationOf(runtime, key);
    return connection !== undefined && where?.connection === connection && where.device === device && where.root === root;
  };
  const ready = () => {
    if (!current()) throw new CoveError("not_connected");
    return link;
  };
  const prepare = (path: string) => call(ready(), "fs/download", { session, path });
  const fetchFile = async (ref: string, mime: string) => {
    if (!download || !current()) throw new CoveError("not_connected");
    const reply = await download({ hub_id: hubId, ref, source: "workspace" });
    if (!reply.ok) return;
    return new Blob([new Uint8Array(reply.value.bytes)], { type: mime });
  };
  const searchAll = async (query: string, limit?: number) => {
    const { items } = await call(ready(), "fs/search", { session, query, ...(limit === undefined ? {} : { limit }) });
    return searchHits(items, platform, root);
  };
  const searchPaths = async (query: string, limit?: number): Promise<{ path: string; kind: "dir" | "file" }[]> => (await searchAll(query, limit)).map(({ path, kind }) => ({ path, kind }));
  return {
    ...location,
    current,
    async home() {
      ready();
      return (await browseFoldersOp(runtime, hubId, device, { limit: 1 })).path;
    },
    searchPaths,
    async search(query: string): Promise<Mention[]> {
      return (await searchAll(query)).map(({ rel, kind }) => ({ rel, kind }));
    },
    async list(path: string, limit = PAGE_LIMIT): Promise<Entry[]> {
      const items = await pages((after) => call(ready(), "fs/list", { session, path, limit, after }));
      const entries: Entry[] = [];
      for (const item of items) {
        if (item.name === ".git" || !["dir", "file", "link"].includes(item.kind)) continue;
        const entry: Entry = { name: item.name, path: item.path, kind: item.kind === "dir" ? "dir" : "file" };
        if (known(item.git)) entry.git = item.git;
        if (item.has_changes) entry.changed = true;
        entries.push(entry);
      }
      return entries;
    },
    async status(limit = PAGE_LIMIT): Promise<Record<string, Mark> | null> {
      try {
        const items = await pages((after) => call(ready(), "fs/git_status", { session, after, limit }));
        const marks: Record<string, Mark> = {};
        for (const { path, status } of items) if (known(status)) marks[path] = status;
        return marks;
      } catch (error) {
        if (error instanceof CoveError && error.name === "not_a_repo") return null;
        throw error;
      }
    },
    async diff(path: string, file: SavedFile) {
      try {
        return fileHunks(file, await call(ready(), "fs/git_diff", { session, path }));
      } catch (error) {
        if (error instanceof CoveError && error.name === "not_a_repo") return [];
        throw error;
      }
    },
    async read(path: string, length = Math.min(chunk, editLimit), progress?: (percent: number) => boolean, resourceLimit?: number) {
      const read = (offset: number) => call(ready(), "fs/read", { session, path, offset, length });
      const first = await read(0);
      const { version, editable } = first;
      if (resourceLimit && first.total_bytes > resourceLimit) throw new CoveError("file_too_large");
      if (needsDownload(path, first.binary, resourceLimit !== undefined)) {
        const { mime, size, download: ref, expires_at } = await prepare(path);
        if (mime.startsWith("image/") || mime === "application/pdf") {
          const blob = await fetchFile(ref, mime);
          return { version, editable: false, binary: { mime, size, ...(blob ? { blob } : {}) } };
        }
        if (first.binary) return { version, editable: false, binary: { mime, size, staged: { ref, expires: Date.parse(expires_at) } } };
      }
      const limit = Math.min(editLimit, first.fs_edit_max_bytes ?? editLimit);
      const paged = first.total_bytes > limit;
      const page = await textPages(first, read, resourceLimit ?? limit, progress);
      return { version, editable: editable && !paged, page, paged, limit };
    },
    /** The file staged on the hub for a copy on this computer: the one already staged while it lasts, or a new one. */
    async stage(path: string, binary: WorkspaceBinary | undefined, now: number): Promise<HandOff> {
      const cached = binary?.staged;
      const { download: ref, size } = cached && binary && cached.expires > now ? { download: cached.ref, size: binary.size } : await prepare(path);
      ready();
      return { hub_id: hubId, ref, size, source: "workspace", name: basenameFor(platform, path) };
    },
    write: writeText(ready, session, ids, editLimit, chunk),
    checkWrite: (write: { requestId: string; path: string }) => checkWrite(runtime, hubId, write),
    trash: (path: string) => call(ready(), "fs/trash", { session, path }),
    watch: (path: string) => call(ready(), "fs/watch", { session, path }),
    async unwatch(watch: string) {
      if (current()) await call(link, "fs/unwatch", { watch });
    },
  };
}

export type SessionFiles = ReturnType<typeof sessionFiles>;

function fileLimits(runtime: HubDataRuntime, hubId: string) {
  const limits = runtime.store.getState().domains[hubId]?.hello?.constants;
  const editLimit = Math.min(limits?.fs_edit_max_bytes ?? SHARED_CONSTANTS.fs_edit_max_bytes, SHARED_CONSTANTS.fs_edit_max_bytes);
  const chunk = Math.min(limits?.fs_chunk_bytes ?? SHARED_CONSTANTS.fs_chunk_bytes, SHARED_CONSTANTS.fs_chunk_bytes);
  return { editLimit, chunk };
}
