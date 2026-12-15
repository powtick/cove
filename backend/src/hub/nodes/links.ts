// The aggregator's connections to node bridges (docs/architecture/api.md §6 `link_open`): the hub asks the node over
// its control connection to dial `/node/link/{link}`, and the WebSocket that arrives is the link. A `bridge` link
// goes to the node's bridge as a client; a `store` link to its `ShippedStore`. Bytes pass through unchanged.
import type { Upstreams } from "@agent-bridge/aggregator";
import type { Host } from "@agent-bridge/protocol";

import type { Scheduler, TimerHandle } from "../../platform/clock.js";
import { NODE_REQUEST_TIMEOUT_MS } from "../../shared/constants.js";
import { closeReasonCode, type Logger } from "../../shared/log.js";
import type { NodeRegistry } from "./registry.js";

/** The node's end of a link once it dialled in. */
export interface LinkSocket {
  send(bytes: Uint8Array): void;
  close(reason: string): void;
}

/** Where a link's bytes and its end go: the aggregator. */
export interface LinkSink {
  bytes(link: string, bytes: Uint8Array): Promise<void>;
  closed(link: string, reason: string): Promise<void>;
}

interface Dialling {
  readonly device: string;
  readonly timer: TimerHandle;
  readonly resolve: () => void;
  readonly reject: (error: Error) => void;
}

export class NodeLinks implements Upstreams {
  readonly #registry: NodeRegistry;
  readonly #scheduler: Scheduler;
  readonly #sink: () => LinkSink;
  readonly #dialling = new Map<string, Dialling>();
  readonly #open = new Map<string, { readonly device: string; readonly socket: LinkSocket }>();

  /** `sink` is late-bound: the aggregator is made with these upstreams. */
  constructor(
    registry: NodeRegistry,
    scheduler: Scheduler,
    sink: () => LinkSink,
    private readonly log: Logger,
  ) {
    this.#registry = registry;
    this.#scheduler = scheduler;
    this.#sink = sink;
  }

  open(link: string, host: Host, kind?: "store"): Promise<void> {
    const node = this.#registry.byHost(host.id);
    if (node === undefined) return Promise.reject(new Error("host offline"));
    return new Promise<void>((resolve, reject) => {
      const timer = this.#scheduler.scheduleOnce(() => {
        if (this.#dialling.delete(link)) reject(new Error("the node did not dial the link"));
      }, NODE_REQUEST_TIMEOUT_MS);
      this.#dialling.set(link, { device: node.device, timer, resolve, reject });
      node.send({ type: "link_open", link, kind: kind ?? "bridge" });
    });
  }

  send(link: string, bytes: Uint8Array): void {
    this.#open.get(link)?.socket.send(bytes);
  }

  close(link: string, reason: string): void {
    const open = this.#open.get(link);
    this.#open.delete(link);
    if (open === undefined) return;
    this.log.info("aggregator_link_closed", { device: open.device, link, reason: closeReasonCode(reason) });
    this.#registry.get(open.device)?.send({ type: "link_close", link });
    open.socket.close(reason);
  }

  /** A node dialled `/node/link/{link}`: whether the hub asked that node for that link. */
  accept(device: string, link: string, socket: LinkSocket): boolean {
    const dialling = this.#dialling.get(link);
    if (dialling === undefined || dialling.device !== device) return false;
    this.#dialling.delete(link);
    dialling.timer.cancel();
    this.#open.set(link, { device, socket });
    dialling.resolve();
    return true;
  }

  received(link: string, bytes: Uint8Array): Promise<void> {
    return this.#open.has(link) ? this.#sink().bytes(link, bytes) : Promise.resolve();
  }

  /** The node's end closed. */
  async ended(link: string, reason: string): Promise<void> {
    if (!this.#open.delete(link)) return;
    await this.#sink().closed(link, reason);
  }

  /**
   * The node's control connection dropped: links it was still to dial will not come, and the ones it has are
   * closed, so the aggregator sees the host gone and asks for new links once the node is back.
   */
  async nodeGone(device: string): Promise<void> {
    for (const [link, dialling] of this.#dialling) {
      if (dialling.device !== device) continue;
      this.#dialling.delete(link);
      dialling.timer.cancel();
      dialling.reject(new Error("host offline"));
    }
    for (const [link, open] of [...this.#open]) {
      if (open.device !== device) continue;
      this.#open.delete(link);
      open.socket.close("host_offline");
      await this.#sink().closed(link, "host offline");
    }
  }
}
