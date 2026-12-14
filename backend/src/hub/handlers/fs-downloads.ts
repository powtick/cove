// Temporary file-panel downloads. One hub slot pairs an authenticated node PUT and an authorized client GET.
// A GET before the first blob chunk can stream live, with backpressure. Completed files can be read by range.
import { basename } from "node:path";

import { OPS, type OpParams, type OpResult } from "../../ops/index.js";
import type { Clock } from "../../shared/clock.js";
import { DEFAULT_ATTACHMENT_MAX_BYTES, FS_DOWNLOAD_MAX_SLOTS, FS_DOWNLOAD_TTL_MS } from "../../shared/constants.js";
import type { FsBlobStore } from "../files/fs-blob-store.js";
import { byteRange } from "../files/range.js";
import { type Outcome, ok, refuse } from "../outcome.js";
import { type Caller, type Handled, jsonObject, type NodeDeps } from "./context.js";
import { nodeOutcome } from "./worktrees.js";

type Failure = "host_unreachable" | "expired";
type Waiters = Set<(ready: boolean) => void>;

interface LiveReader {
  push(chunk: Uint8Array): Promise<void>;
  close(reason?: Failure): void;
}

interface Slot {
  readonly id: string;
  readonly device: string;
  readonly session: string;
  readonly client: string | undefined;
  readonly filename: string;
  readonly input: AbortController;
  readonly started: Waiters;
  readonly finished: Waiters;
  state: "reserved" | "uploading" | "ready" | "failed";
  failure?: Failure;
  size?: number;
  mime: string;
  expiresAt: number;
  written: number;
  live?: LiveReader | undefined;
  writing?: Promise<Outcome<void>>;
  removing?: Promise<void>;
}

export interface FsDownloadDeps extends NodeDeps {
  readonly clock: Clock;
  readonly newId: () => string;
  readonly store: FsBlobStore;
  readonly maxBytes?: number;
  readonly maxSlots?: number;
}

export type ClientDownloadStream =
  | {
      readonly kind: "ok";
      readonly status: 200 | 206;
      readonly mime: string;
      readonly filename: string;
      readonly size: number | undefined;
      readonly contentRange?: string;
      readonly stream: ReadableStream<Uint8Array>;
    }
  | { readonly kind: "unsatisfiable"; readonly size: number };

function release(waiters: Waiters, ready: boolean): void {
  for (const waiter of waiters) waiter(ready);
}

function waitFor(waiters: Waiters, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const cancel = () => finish(false);
    const finish = (ready: boolean) => {
      signal.removeEventListener("abort", cancel);
      waiters.delete(finish);
      resolve(ready);
    };
    waiters.add(finish);
    signal.addEventListener("abort", cancel, { once: true });
  });
}

function liveBody(slot: Slot): ReadableStream<Uint8Array> {
  let resume: (() => void) | undefined;
  const pull = () => {
    const ready = resume;
    resume = undefined;
    ready?.();
  };
  const detach = () => {
    slot.live = undefined;
    pull();
  };
  return new ReadableStream({
    start(controller) {
      slot.live = {
        async push(chunk) {
          controller.enqueue(chunk);
          if ((controller.desiredSize ?? 1) <= 0)
            await new Promise<void>((resolve) => {
              resume = resolve;
            });
        },
        close(reason) {
          detach();
          if (reason === undefined) controller.close();
          else controller.error(new Error(reason));
        },
      };
    },
    pull,
    cancel: detach,
  });
}

export class FsDownloadRegistry {
  readonly #deps: FsDownloadDeps;
  readonly #maxBytes: number;
  readonly #maxSlots: number;
  readonly #slots = new Map<string, Slot>();
  #closed = false;

  constructor(deps: FsDownloadDeps) {
    this.#deps = deps;
    this.#maxBytes = deps.maxBytes ?? DEFAULT_ATTACHMENT_MAX_BYTES;
    this.#maxSlots = deps.maxSlots ?? FS_DOWNLOAD_MAX_SLOTS;
  }

  async prepare(device: string, caller: Caller, params: OpParams<"fs/download">): Promise<Outcome<Handled<OpResult<"fs/download">>>> {
    await this.sweep();
    if (this.#closed) return refuse("host_unreachable");
    if (this.#slots.size >= this.#maxSlots) return refuse("rate_limited");
    const slot: Slot = {
      id: this.#deps.newId(),
      device,
      session: params.session,
      client: caller.client,
      filename: basename(params.path) || "download",
      input: new AbortController(),
      started: new Set(),
      finished: new Set(),
      state: "reserved",
      mime: "application/octet-stream",
      expiresAt: this.#now() + FS_DOWNLOAD_TTL_MS,
      written: 0,
    };
    this.#slots.set(slot.id, slot);
    try {
      const checked = nodeOutcome(OPS["fs/download"].result, await this.#deps.nodes.call(device, "fs/download", jsonObject({ ...params, download: slot.id })));
      if (!checked.ok) {
        await this.#remove(slot, "host_unreachable");
        return checked;
      }
      const result = checked.value;
      if (result.size > this.#maxBytes) {
        await this.#remove(slot, "host_unreachable");
        return refuse("attachment_too_large", { max_bytes: this.#maxBytes });
      }
      if (slot.failure !== undefined) return refuse(slot.failure);
      if (result.download !== slot.id || (slot.state === "ready" && slot.written !== result.size)) {
        await this.#remove(slot, "host_unreachable");
        return refuse("host_unreachable");
      }
      slot.size = result.size;
      slot.mime = result.mime;
      slot.expiresAt = Math.min(Date.parse(result.expires_at), slot.expiresAt);
      return ok({ result: { ...result, expires_at: new Date(slot.expiresAt).toISOString() } });
    } catch (error) {
      await this.#remove(slot, "host_unreachable");
      throw error;
    }
  }

  async receiveNodeBlob(device: string, id: string, body: (signal: AbortSignal) => AsyncIterable<Uint8Array>, contentType: string | null): Promise<Outcome<void>> {
    const slot = this.#slots.get(id);
    if (slot === undefined) return refuse("not_found");
    if (slot.device !== device) return refuse("forbidden");
    if (await this.#expireIfDue(slot)) return refuse("expired");
    if (slot.failure !== undefined) return refuse(slot.failure);
    if (slot.state !== "reserved") return refuse("conflict");

    slot.state = "uploading";
    if (contentType !== null && slot.size === undefined) slot.mime = contentType;
    release(slot.started, true);
    slot.writing = this.#persist(slot, body);
    return slot.writing;
  }

  async openClientDownload(client: string | undefined, id: string, range: string | null, signal: AbortSignal): Promise<Outcome<ClientDownloadStream>> {
    const slot = this.#slots.get(id);
    if (slot === undefined) return refuse("not_found");
    if (signal.aborted) return refuse("host_unreachable");
    if (slot.client !== client) return refuse("forbidden");
    if (await this.#expireIfDue(slot)) return refuse("expired");
    if (slot.failure !== undefined) return refuse(slot.failure);
    if (slot.state === "ready") return ok(this.#serveReady(slot, range));

    // Only one reader can take the live flow. Late readers or range reads use the completed spool.
    if (range === null && slot.written === 0 && slot.live === undefined) {
      const stream = liveBody(slot);
      if (slot.state === "reserved" && !(await waitFor(slot.started, signal))) {
        await stream.cancel().catch(() => undefined);
        return refuse(slot.failure ?? "host_unreachable");
      }
      return ok({ kind: "ok", status: 200, mime: slot.mime, filename: slot.filename, size: slot.size, stream });
    }
    if (!(await waitFor(slot.finished, signal))) return refuse(slot.failure ?? "host_unreachable");
    if (await this.#expireIfDue(slot)) return refuse("expired");
    return ok(this.#serveReady(slot, range));
  }

  /** A completed download still supports Range after the node goes away, until the slot expires. */
  onNodeDisconnected(device: string): void {
    for (const slot of this.#slots.values()) {
      if (slot.device === device && (slot.state === "reserved" || slot.state === "uploading")) this.#fail(slot, "host_unreachable");
    }
  }

  async sweep(): Promise<void> {
    await Promise.all([...this.#slots.values()].filter((slot) => slot.expiresAt <= this.#now()).map((slot) => this.#remove(slot, "expired")));
  }

  async close(): Promise<void> {
    this.#closed = true;
    await Promise.all([...this.#slots.values()].map((slot) => this.#remove(slot, "host_unreachable")));
  }

  #now(): number {
    return this.#deps.clock.now().getTime();
  }

  async #expireIfDue(slot: Slot): Promise<boolean> {
    if (slot.expiresAt > this.#now()) return false;
    await this.#remove(slot, "expired");
    return true;
  }

  #fail(slot: Slot, failure: Failure): void {
    slot.failure = failure;
    slot.state = "failed";
    slot.input.abort();
    slot.live?.close(failure);
    release(slot.started, false);
    release(slot.finished, false);
  }

  #remove(slot: Slot, reason: Failure): Promise<void> {
    slot.removing ??= (async () => {
      this.#fail(slot, reason);
      await slot.writing?.catch(() => undefined);
      await this.#deps.store.discard(slot.id);
      this.#slots.delete(slot.id);
    })();
    return slot.removing;
  }

  async #persist(slot: Slot, body: (signal: AbortSignal) => AsyncIterable<Uint8Array>): Promise<Outcome<void>> {
    const limit = Math.min(slot.size ?? this.#maxBytes, this.#maxBytes);
    try {
      const written = await this.#deps.store.write(slot.id, body(slot.input.signal), limit, async (chunk) => {
        slot.written += chunk.length;
        await slot.live?.push(chunk);
      });
      if (slot.failure !== undefined) {
        await this.#deps.store.discard(slot.id);
        return refuse(slot.failure);
      }
      if (written.over || written.broken || (slot.size !== undefined && written.written !== slot.size)) {
        await this.#abortUpload(slot);
        return written.over ? refuse("attachment_too_large", { max_bytes: limit }) : refuse("host_unreachable");
      }
      slot.state = "ready";
      slot.live?.close();
      release(slot.finished, true);
      return ok(undefined);
    } catch (error) {
      await this.#abortUpload(slot);
      throw error;
    }
  }

  async #abortUpload(slot: Slot): Promise<void> {
    this.#fail(slot, slot.failure ?? "host_unreachable");
    await this.#deps.store.discard(slot.id);
  }

  #serveReady(slot: Slot, header: string | null): ClientDownloadStream {
    const total = slot.written;
    const range = byteRange(header, total);
    if (range.kind === "unsatisfiable") return { kind: "unsatisfiable", size: total };
    const meta = { kind: "ok" as const, mime: slot.mime, filename: slot.filename };
    if (range.kind === "all") return { ...meta, status: 200, size: total, stream: this.#deps.store.read(slot.id) };
    return {
      ...meta,
      status: 206,
      size: range.end - range.start + 1,
      contentRange: "bytes " + range.start + "-" + range.end + "/" + total,
      stream: this.#deps.store.read(slot.id, range),
    };
  }
}
