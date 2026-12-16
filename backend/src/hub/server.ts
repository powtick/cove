// The running hub on its listener: each HTTP request goes to the routes, and each socket they let through goes to
// the part of the hub it belongs to: a client's `/abp` to the gateway, a node's `/node` to its control connection,
// a node's `/node/link/{link}` to the links behind the aggregator.
import { type HubListener, type HubListenOptions, NORMAL_CLOSURE, type ServedSocket, type SocketEvents } from "../platform/hub-server.js";
import { runDetached } from "../shared/detached.js";
import type { Logger } from "../shared/log.js";
import type { HubApp } from "./app.js";
import type { ConnectionInfo } from "./gateway/transport.js";
import { failure, type Upgrade } from "./http/router.js";
import type { NodeIdentity } from "./nodes/authenticate.js";
import type { NodeControl } from "./nodes/control.js";

/** WebSocket close code for a message the endpoint does not take (RFC 6455 §7.4.1). */
const UNSUPPORTED_DATA = 1003;
/** WebSocket close code for a socket the hub will not serve (RFC 6455 §7.4.1). */
const POLICY_VIOLATION = 1008;

/** One socket's side in the hub; what an open socket has is filled in when it opens. */
type Socket =
  | { readonly kind: "client"; readonly info: ConnectionInfo; ready?: Promise<void>; socket?: ServedSocket }
  | { readonly kind: "node"; readonly node: NodeIdentity; control?: NodeControl }
  | { readonly kind: "node_removed" }
  | { readonly kind: "link"; readonly node: NodeIdentity; readonly link: string; chain: Promise<void> };

export interface ServeOptions {
  readonly hostname: string;
  readonly port: number;
  readonly tls: { readonly cert: string; readonly key: string };
  readonly maxMessageBytes: number;
  readonly maxBodyBytes: number;
  readonly newId: () => string;
  readonly log: Logger;
}

export type Listen = <T>(options: HubListenOptions<T>) => HubListener;

/** Puts `app` on a listener; `stop` tells everyone the hub is going, then stops listening. */
export function serveHub(app: HubApp, listen: Listen, options: ServeOptions): HubListener {
  const { log } = options;
  const failed = (task: string, error: unknown) => log.error(task, { error: error instanceof Error ? error.message : String(error) });
  const detached = (task: string, promise: Promise<unknown>) => runDetached(task, promise, failed);

  const route: HubListenOptions<Socket>["route"] = async (request, address, suspendIdleTimeout) => {
    try {
      const routed = await app.http.handle(request, address, suspendIdleTimeout);
      return routed.kind === "response" ? routed.response : { upgrade: socketOf(routed.upgrade, options.newId) };
    } catch (error) {
      failed("http_failed", error);
      return failure("internal");
    }
  };

  const sockets: SocketEvents<Socket> = {
    opened(socket, s) {
      if (s.kind === "client") {
        s.socket = socket;
        s.ready = app.gateway.connect(s.info, { send: (bytes) => socket.sendBinary(bytes), close: (reason) => socket.close(NORMAL_CLOSURE, reason) });
        detached("client_connect", s.ready);
      } else if (s.kind === "node")
        s.control = app.nodeControl(s.node, { send: (text) => detached("node_send", Promise.resolve(socket.sendText(text))), close: (reason) => socket.close(NORMAL_CLOSURE, reason) });
      else if (s.kind === "node_removed") {
        detached("node_send", Promise.resolve(socket.sendText(JSON.stringify({ type: "node_removed" }))));
        socket.close(NORMAL_CLOSURE, "node_removed");
      } else if (!app.acceptLink(s.node, s.link, linkSink(socket, detached))) socket.close(POLICY_VIOLATION, "unknown_link");
    },
    text(s, text) {
      if (s.kind === "node") detached("node_control", s.control?.receive(text) ?? Promise.resolve());
      // ABP travels in binary frames only.
      else if (s.kind === "client") s.socket?.close(UNSUPPORTED_DATA, "binary_only");
    },
    binary(s, bytes) {
      if (s.kind === "client")
        detached(
          "client_frames",
          afterOpen(s.ready, () => app.gateway.receive(s.info.id, bytes)),
        );
      else if (s.kind === "link") {
        s.chain = s.chain.then(() => app.links.received(s.link, bytes));
        detached("link_bytes", s.chain);
      }
    },
    closed(s, _code, reason) {
      if (s.kind === "client")
        detached(
          "client_disconnect",
          afterOpen(s.ready, () => app.gateway.disconnect(s.info.id)),
        );
      else if (s.kind === "node") detached("node_closed", s.control?.closed() ?? Promise.resolve());
      else if (s.kind === "link")
        detached(
          "link_closed",
          s.chain.then(() => app.links.ended(s.link, reason || "closed")),
        );
    },
  };

  const listener = listen<Socket>({ ...options, route, sockets });
  return {
    port: listener.port,
    async stop() {
      try {
        await app.close();
      } finally {
        await listener.stop();
      }
    },
  };
}

function socketOf(upgrade: Upgrade, newId: () => string): Socket {
  switch (upgrade.kind) {
    case "client": {
      const { client, device } = upgrade.client;
      return { kind: "client", info: { id: newId(), principal: { kind: "client", client, device }, client_kind: upgrade.client_kind } };
    }
    case "node":
      return { kind: "node", node: upgrade.node };
    case "node_removed":
      return { kind: "node_removed" };
    case "link":
      return { kind: "link", node: upgrade.node, link: upgrade.link, chain: Promise.resolve() };
  }
}

/** Frames arriving before the gateway has the connection wait for it; their order is kept. */
async function afterOpen(ready: Promise<void> | undefined, then: () => Promise<void>): Promise<void> {
  await ready;
  await then();
}

function linkSink(socket: ServedSocket, detached: (task: string, promise: Promise<unknown>) => void): { send(bytes: Uint8Array): void; close(reason: string): void } {
  return { send: (bytes) => detached("link_send", Promise.resolve(socket.sendBinary(bytes))), close: (reason) => socket.close(NORMAL_CLOSURE, reason) };
}
