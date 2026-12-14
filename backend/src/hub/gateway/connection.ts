// One client connection as the gateway keeps it: how far its handshake has got, which requests it has outstanding
// at the aggregator, which terminal channels and sessions it holds. Frames from the client are handled one after
// another; frames to it leave in the order they were queued.
import { isJsonObject, type JsonValue } from "@agent-bridge/protocol";
import { FrameDecoder, type RequestId } from "@agent-bridge/wire";

import { runDetached } from "../../shared/detached.js";
import type { ForwardedAbp } from "./abp-calls.js";
import { channelOf } from "./frames.js";
import type { Stage } from "./policy/index.js";
import type { ClientSink, ConnectionInfo } from "./transport.js";

export function idKey(id: RequestId): string {
  return `${typeof id}:${id}`;
}

export class Connection {
  readonly info: ConnectionInfo;
  readonly #sink: ClientSink;
  stage: Stage = "fresh";
  closed = false;
  readonly fromClient = new FrameDecoder();
  readonly fromUpstream = new FrameDecoder();
  readonly forwarded = new Map<string, ForwardedAbp>();
  /** Terminal channel → session: the channels its input frames may go to. */
  readonly channels = new Map<number, string>();
  /** Sessions this connection subscribed to through ABP. */
  readonly subscribed = new Set<string>();
  #incoming: Promise<void> = Promise.resolve();
  #outgoing: Promise<void> = Promise.resolve();

  constructor(info: ConnectionInfo, sink: ClientSink) {
    this.info = info;
    this.#sink = sink;
  }

  get id(): string {
    return this.info.id;
  }

  /**
   * What a successful answer about `session` gives the connection to hold (ABP terminal.md, "Channels, attaching and detaching"): the
   * terminal channel named by `terminal/attach`, `terminal/take_control` or `session/subscribe { terminal: true }`,
   * and the subscription. Attaching or subscribing again, `terminal/detach` and `session/unsubscribe` let go of
   * the channel held before.
   */
  hold(method: string, session: string, result: JsonValue): void {
    switch (method) {
      case "terminal/attach":
      case "terminal/take_control": {
        const channel = channelOf(result);
        if (channel !== undefined) this.#attach(session, channel);
        return;
      }
      case "session/subscribe":
        this.subscribed.add(session);
        this.#attach(session, isJsonObject(result) ? channelOf(result.terminal) : undefined);
        return;
      case "terminal/detach":
        this.#attach(session, undefined);
        return;
      case "session/unsubscribe":
        this.subscribed.delete(session);
        this.#attach(session, undefined);
        return;
    }
  }

  #attach(session: string, channel: number | undefined): void {
    for (const [held, s] of this.channels) if (s === session) this.channels.delete(held);
    if (channel !== undefined) this.channels.set(channel, session);
  }

  /** Runs `work` after everything this connection sent before it. */
  enqueue(work: () => Promise<void>): Promise<void> {
    const next = this.#incoming.then(work);
    this.#incoming = next.catch(() => undefined);
    return next;
  }

  /** Queues bytes to the client behind whatever was queued before. */
  push(bytes: Uint8Array): void {
    if (this.closed) return;
    this.#outgoing = this.#outgoing.then(() => this.#sink.send(bytes));
  }

  /** Resolves once everything queued so far has been taken by the transport. */
  flushed(): Promise<void> {
    return this.#outgoing;
  }

  /** Closes the transport once what was queued has gone out. */
  end(reason: string): void {
    this.closed = true;
    runDetached(
      "gateway_close",
      this.#outgoing.then(() => this.#sink.close(reason)),
    );
  }
}
