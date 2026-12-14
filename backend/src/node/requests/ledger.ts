// Persistent ledger of hub-dispatched `op_call` requests with `request_id` (`~/.cove/node/requests.json`).
// Entries stay for `REQUEST_KEEP_MS` (24h) to deduplicate retries and answer hub reconciliation.
import { type JsonValue, JsonValueSchema, TimestampSchema } from "@agent-bridge/protocol";
import * as z from "zod";
import type { HUB_REQUESTS } from "../../ops/node-control.js";
import type { Clock } from "../../platform/clock.js";
import { NODE_LOCAL_FORMAT_VERSION, REQUEST_KEEP_MS } from "../../shared/constants.js";
import { readJsonFile, writeJsonAtomic } from "../../shared/json-file.js";
import { type NodeError, NodeErrorSchema } from "../../shared/schemas/node.js";

export type RequestStatusResult = z.infer<typeof HUB_REQUESTS.request_status.result>;

export const StoredRequestEntrySchema = z.object({
  request_id: z.string().min(1),
  op: z.string().min(1),
  state: z.enum(["done", "failed"]),
  result: JsonValueSchema.optional(),
  /** What the node keeps for itself beside the result; never in `request_status`. */
  memo: JsonValueSchema.optional(),
  error: NodeErrorSchema.optional(),
  at: TimestampSchema,
});
export type StoredRequestEntry = z.infer<typeof StoredRequestEntrySchema>;

const RequestsFileSchema = z.object({
  format: z.literal(NODE_LOCAL_FORMAT_VERSION),
  requests: z.array(StoredRequestEntrySchema),
});

export class RequestLedger {
  readonly #path: string;
  readonly #clock: Clock;
  readonly #keepMs: number;
  readonly #entries = new Map<string, StoredRequestEntry>();

  constructor(options: { readonly path: string; readonly clock: Clock; readonly keepMs?: number }) {
    this.#path = options.path;
    this.#clock = options.clock;
    this.#keepMs = options.keepMs ?? REQUEST_KEEP_MS;
  }

  async load(): Promise<void> {
    this.#entries.clear();
    const res = await readJsonFile(this.#path, RequestsFileSchema);
    if (!res.ok) {
      if (res.kind === "missing") return;
      throw new Error(res.message);
    }
    for (const entry of res.value.requests) {
      this.#entries.set(entry.request_id, entry);
    }
    if (this.#pruneInMemory()) {
      await this.#persist();
    }
  }

  get(requestId: string): StoredRequestEntry | undefined {
    this.#pruneInMemory();
    return this.#entries.get(requestId);
  }

  async recordDone(requestId: string, op: string, result: JsonValue, memo?: JsonValue): Promise<StoredRequestEntry> {
    this.#pruneInMemory();
    const entry: StoredRequestEntry = {
      request_id: requestId,
      op,
      state: "done",
      result,
      ...(memo === undefined ? {} : { memo }),
      at: new Date(this.#clock.now()).toISOString(),
    };
    this.#entries.set(requestId, entry);
    await this.#persist();
    return entry;
  }

  async recordFailed(requestId: string, op: string, error: NodeError): Promise<StoredRequestEntry> {
    this.#pruneInMemory();
    const entry: StoredRequestEntry = {
      request_id: requestId,
      op,
      state: "failed",
      error,
      at: new Date(this.#clock.now()).toISOString(),
    };
    this.#entries.set(requestId, entry);
    await this.#persist();
    return entry;
  }

  /** Forgets a request: the same id runs again. */
  async forget(requestId: string): Promise<void> {
    if (this.#entries.delete(requestId)) await this.#persist();
  }

  /** Answers hub's `request_status` reconciliation with only the ids this node still remembers. */
  lookup(requestIds: readonly string[]): RequestStatusResult {
    this.#pruneInMemory();
    const requests: RequestStatusResult["requests"] = [];
    for (const id of requestIds) {
      const entry = this.#entries.get(id);
      if (!entry) continue;
      requests.push({
        request_id: entry.request_id,
        state: entry.state,
        ...(entry.result === undefined ? {} : { result: entry.result }),
        ...(entry.error === undefined ? {} : { error: entry.error }),
      });
    }
    return { requests };
  }

  async prune(): Promise<number> {
    const before = this.#entries.size;
    if (this.#pruneInMemory()) {
      await this.#persist();
    }
    return before - this.#entries.size;
  }

  size(): number {
    this.#pruneInMemory();
    return this.#entries.size;
  }

  #pruneInMemory(): boolean {
    const cutoff = this.#clock.now() - this.#keepMs;
    let removed = false;
    for (const [id, entry] of this.#entries) {
      const ts = Date.parse(entry.at);
      if (Number.isNaN(ts) || ts < cutoff) {
        this.#entries.delete(id);
        removed = true;
      }
    }
    return removed;
  }

  async #persist(): Promise<void> {
    await writeJsonAtomic(this.#path, {
      format: NODE_LOCAL_FORMAT_VERSION,
      requests: [...this.#entries.values()],
    });
  }
}
