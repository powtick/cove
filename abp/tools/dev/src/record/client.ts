// A scripted ABP client on the recorder's bridge: the scenarios' "phone".
import { ClientEngine, type ClientOutput } from "@agent-bridge/client";
import type { Command } from "@agent-bridge/protocol";

import type { Recorder } from "./recorder.js";

/** A scripted ABP client on the recorder's bridge. */
export class RecClient {
  readonly engine: ClientEngine;
  readonly outputs: ClientOutput[] = [];
  readonly answers = new Map<number | string, { ok: boolean; value?: unknown; error?: unknown }>();

  constructor(
    private readonly rec: Recorder,
    readonly conn: string,
  ) {
    this.engine = new ClientEngine({ requestTimeoutMs: 1 << 30 });
  }

  receive(bytes: Uint8Array): void {
    for (const o of this.engine.onBytes(bytes)) {
      this.outputs.push(o);
      if (o.type === "response") this.answers.set(o.request, o.outcome.ok ? { ok: true, value: o.outcome.value } : { ok: false, error: o.outcome.error });
      if (o.type === "send") void this.rec.clientBytes(this.conn, o.bytes);
    }
    this.rec.poke();
  }

  /** Sends a request and waits for its answer. */
  async call(method: Command["method"], params: unknown, timeoutMs = 60_000): Promise<{ ok: boolean; value?: unknown; error?: unknown }> {
    const [out] = this.engine.command({ method, params } as Command);
    if (out?.type !== "send" || out.request === undefined) throw new Error("expected a request");
    const id = out.request;
    void this.rec.clientBytes(this.conn, out.bytes);
    await this.rec.until(`an answer to ${method}`, () => this.answers.has(id), timeoutMs);
    return this.answers.get(id)!;
  }
}
