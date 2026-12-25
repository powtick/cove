// The plugin protocol's transport: JSON-RPC 2.0, one message per line (docs/architecture/plugin-protocol.md §2). Pure: lines go
// in and out through callbacks and time comes from the scheduler. A line that is no message is something the plugin
// printed; it goes to its log.
import { isJsonObject, type JsonObject, type JsonValue, JsonValueSchema } from "@agent-bridge/protocol";

import type { Scheduler, TimerHandle } from "../../../platform/clock.js";

export type RpcReply = { readonly ok: true; readonly result: JsonValue } | { readonly ok: false; readonly reason: "timeout" | "closed" | "unsupported" | "refused"; readonly message: string };

export interface RpcPeer {
  send(line: string): void;
  /** A request of the plugin's; what it returns is the answer, what it throws an `internal` error. */
  request(method: string, params: JsonObject): Promise<RpcAnswer>;
  notification(method: string, params: JsonObject): void;
  /** A line that is not part of the protocol. */
  noise(line: string): void;
}

export type RpcAnswer = { readonly ok: true; readonly result: JsonValue } | { readonly ok: false; readonly code: number; readonly message: string };

export const RPC_ERROR = { methodNotFound: -32601, invalidParams: -32602, internal: -32603 } as const;

interface Pending {
  readonly settle: (reply: RpcReply) => void;
  readonly timer: TimerHandle;
}

function parse(line: string): JsonObject | undefined {
  if (!line.startsWith("{")) return undefined;
  try {
    const value = JsonValueSchema.safeParse(JSON.parse(line));
    return value.success && isJsonObject(value.data) && value.data.jsonrpc === "2.0" ? value.data : undefined;
  } catch {
    return undefined;
  }
}

export class Rpc {
  readonly #peer: RpcPeer;
  readonly #scheduler: Scheduler;
  readonly #pending = new Map<number, Pending>();
  #next = 1;
  #closed: string | undefined;

  constructor(peer: RpcPeer, scheduler: Scheduler) {
    this.#peer = peer;
    this.#scheduler = scheduler;
  }

  call(method: string, params: JsonObject, timeoutMs: number): Promise<RpcReply> {
    if (this.#closed !== undefined) return Promise.resolve({ ok: false, reason: "closed", message: this.#closed });
    const id = this.#next++;
    return new Promise((resolve) => {
      const timer = this.#scheduler.scheduleOnce(() => this.#settle(id, { ok: false, reason: "timeout", message: `${method} was not answered in time` }), timeoutMs);
      this.#pending.set(id, { settle: resolve, timer });
      this.#write({ id, method, params });
    });
  }

  notify(method: string, params: JsonObject): void {
    if (this.#closed === undefined) this.#write({ method, params });
  }

  /** Whether the line was a protocol message is of no interest to the caller: anything else went to `noise`. */
  receive(line: string): void {
    if (line.trim() === "" || this.#closed !== undefined) return;
    const message = parse(line);
    if (message === undefined) return this.#peer.noise(line);
    const { id, method } = message;
    const params = isJsonObject(message.params) ? message.params : {};
    if (typeof method !== "string") {
      if (typeof id === "number") this.#settle(id, replyOf(message));
    } else if (id === undefined) this.#peer.notification(method, params);
    else this.#answer(id, method, params);
  }

  /** The other side is gone: everything still waiting ends with `closed`. */
  close(message: string): void {
    if (this.#closed !== undefined) return;
    this.#closed = message;
    for (const id of [...this.#pending.keys()]) this.#settle(id, { ok: false, reason: "closed", message });
  }

  #answer(id: JsonValue, method: string, params: JsonObject): void {
    this.#peer
      .request(method, params)
      .catch((): RpcAnswer => ({ ok: false, code: RPC_ERROR.internal, message: "internal error" }))
      .then((answer) => {
        if (this.#closed === undefined) this.#write({ id, ...(answer.ok ? { result: answer.result } : { error: { code: answer.code, message: answer.message } }) });
      })
      .catch(() => undefined);
  }

  #settle(id: number, reply: RpcReply): void {
    const pending = this.#pending.get(id);
    if (pending === undefined) return;
    this.#pending.delete(id);
    pending.timer.cancel();
    pending.settle(reply);
  }

  #write(message: JsonObject): void {
    this.#peer.send(JSON.stringify({ jsonrpc: "2.0", ...message }));
  }
}

function replyOf(message: JsonObject): RpcReply {
  if (!isJsonObject(message.error)) return { ok: true, result: message.result ?? null };
  const text = typeof message.error.message === "string" && message.error.message.trim() !== "" ? message.error.message : "the plugin refused the request";
  return { ok: false, reason: message.error.code === RPC_ERROR.methodNotFound ? "unsupported" : "refused", message: text };
}
