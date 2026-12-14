import type { Posted } from "../../../ops/index.js";
import type { Scheduler } from "../../../platform/clock.js";
import { NOTIFY_HEARTBEAT_MS } from "../../../shared/constants.js";
import type { ClosingReason } from "../../gateway/gateway.js";

interface Sink {
  client: string;
  key: symbol;
  send(name: string, data: object): void;
  close(): void;
}

/** The coordinator serializes the initial snapshot and all committed changes. Slow readers reconnect to a fresh snapshot. */
export class NotifyStreams {
  readonly #sinks = new Set<Sink>();
  constructor(
    private readonly scheduler: Scheduler,
    private readonly disconnect: (key: symbol) => void,
  ) {}

  /** HTTP reports belong to the newest live stream for the authenticated desktop. */
  presenceKey(client: string): symbol | undefined {
    let key: symbol | undefined;
    for (const sink of this.#sinks) if (sink.client === client) key = sink.key;
    return key;
  }

  open(client: string, items: Posted[], signal: AbortSignal): Response {
    let dispose: () => void;
    const stream = new ReadableStream<Uint8Array>(
      {
        start: (controller) => {
          const encoder = new TextEncoder();
          const write = (frame: string) => {
            if ((controller.desiredSize ?? 0) <= 0) return sink.close();
            controller.enqueue(encoder.encode(frame));
          };
          const sink: Sink = {
            client,
            key: Symbol(),
            send: (name, data) => write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`),
            close: () => {
              if (this.#sinks.has(sink)) {
                dispose();
                controller.close();
              }
            },
          };
          const prior = this.presenceKey(client);
          if (prior !== undefined && !signal.aborted) this.disconnect(prior);
          const heartbeat = this.scheduler.scheduleEvery(() => write(": ping\n\n"), NOTIFY_HEARTBEAT_MS);
          dispose = () => {
            heartbeat.cancel();
            this.disconnect(sink.key);
            this.#sinks.delete(sink);
            signal.removeEventListener("abort", sink.close);
          };
          this.#sinks.add(sink);
          signal.addEventListener("abort", sink.close, { once: true });
          if (signal.aborted) sink.close();
          else sink.send("sync", { items });
        },
        cancel: () => dispose(),
      },
      { highWaterMark: 64 },
    );
    return new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache", "x-accel-buffering": "no" } });
  }
  send(client: string, event: "posted" | "withdrawn", data: object): void {
    for (const sink of this.#sinks) if (sink.client === client) sink.send(event, data);
  }
  close(reason: ClosingReason, clients?: readonly string[]): void {
    for (const sink of this.#sinks) {
      if (clients && !clients.includes(sink.client)) continue;
      sink.send("_cove/connection/closing", { reason });
      sink.close();
    }
  }
}
