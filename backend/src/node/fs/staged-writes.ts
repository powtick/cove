// Small, ordered messages on both links. Only fs/write consumes the complete UTF-8 buffer,
// under its usual path, version, request-id and atomic replacement rules.
import { isUtf8 } from "node:buffer";
import type { JsonValue } from "@agent-bridge/protocol";
import { OPS } from "../../ops/index.js";
import type { Clock, Scheduler, TimerHandle } from "../../platform/clock.js";
import { FS_CHUNK_BYTES, FS_EDIT_MAX_BYTES, FS_WRITE_IDLE_MS, FS_WRITE_MAX_SLOTS, SECOND_MS } from "../../shared/constants.js";
import type { OpCallOutcome } from "../hub-link/control.js";
import type { PathPolicy } from "./policy.js";

interface Pending {
  session: string;
  path: string;
  chunks: Buffer[];
  total: number;
  expiresAt: number;
  offset: number;
  expiry: TimerHandle;
}

const invalid = (): OpCallOutcome => ({ ok: false, error: { name: "invalid_params", retryable: false } });

export class StagedWrites {
  readonly #pending = new Map<string, Pending>();

  constructor(
    private readonly clock: Clock,
    private readonly scheduler: Scheduler,
    private readonly generateId: () => string,
    private readonly policy: PathPolicy,
  ) {}

  #reserve(session: string, path: string): OpCallOutcome | undefined {
    let earliest = Infinity;
    for (const [id, pending] of this.#pending) {
      if (pending.session === session && pending.path === path) {
        pending.expiry.cancel();
        this.#pending.delete(id);
        return;
      }
      earliest = Math.min(earliest, pending.expiresAt);
    }
    if (this.#pending.size >= FS_WRITE_MAX_SLOTS) {
      const retryAfterS = Math.max(0, Math.ceil((earliest - this.clock.now()) / SECOND_MS));
      return { ok: false, error: { name: "rate_limited", retryable: true, retry_after_s: retryAfterS } };
    }
  }

  async append(raw: JsonValue): Promise<OpCallOutcome> {
    const parsed = OPS["fs/write_chunk"].params.safeParse(raw);
    if (!parsed.success) return invalid();
    const { session, path, upload, offset, total_bytes: total, content_base64 } = parsed.data;
    if (total > FS_EDIT_MAX_BYTES) return { ok: false, error: { name: "file_too_large", retryable: false } };
    const chunk = Buffer.from(content_base64, "base64");
    if (!chunk.length || chunk.length > FS_CHUNK_BYTES || offset + chunk.length > total) return invalid();
    if (!upload) {
      if (offset !== 0) return invalid();
      const checked = await this.policy.resolveForWrite(path);
      if (!checked.ok) return { ok: false, error: { name: checked.error, retryable: false } };
      const busy = this.#reserve(session, path);
      if (busy) return busy;
    }
    const id = upload ?? this.generateId();
    const pending = this.#pending.get(id);
    if (upload && (!pending || pending.session !== session || pending.path !== path || pending.offset !== offset || pending.total !== total)) return invalid();
    const chunks = pending?.chunks ?? [];
    chunks.push(chunk);
    const next = offset + chunk.length;
    pending?.expiry.cancel();
    const expiry = this.scheduler.scheduleOnce(() => this.#pending.delete(id), FS_WRITE_IDLE_MS);
    this.#pending.set(id, { session, path, chunks, total, offset: next, expiry, expiresAt: this.clock.now() + FS_WRITE_IDLE_MS });
    return { ok: true, result: { upload: id, offset: next } };
  }

  take(upload: string | undefined, session: string, path: string): Buffer | undefined {
    if (!upload) return;
    const pending = this.#pending.get(upload);
    if (!pending || pending.session !== session || pending.path !== path || pending.offset !== pending.total) return;
    pending.expiry.cancel();
    this.#pending.delete(upload);
    const bytes = Buffer.concat(pending.chunks, pending.total);
    return isUtf8(bytes) ? bytes : undefined;
  }

  clear() {
    for (const pending of this.#pending.values()) pending.expiry.cancel();
    this.#pending.clear();
  }
}
