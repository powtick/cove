// A fake node whose links reach a real ABP Bridge: the conformance `World` (the echo agent, a scripted launcher,
// a shipped store) answers what the hub's aggregator sends over `/node/link/*`, so the hub's own ABP calls and the
// sessions it starts run against a bridge, not a script of answers.
import { echoScript, HostedWorldStore, shippedStores, World, WorldClient } from "@agent-bridge/conformance";

import type { HubApp } from "../../../src/hub/app.js";
import { runDetached } from "../../../src/shared/detached.js";
import type { FakeNode } from "../../contract/hub-peers.js";

/** Bytes the bridge sends one link's connection go to the hub's side of that link, in order. */
class LinkClient extends WorldClient {
  readonly #forward: (bytes: Uint8Array) => void;

  constructor(conn: string, world: World, forward: (bytes: Uint8Array) => void) {
    super(conn, world);
    this.#forward = forward;
  }

  override receive(bytes: Uint8Array): void {
    this.#forward(bytes);
  }
}

export interface WorldNodeOptions {
  readonly now: () => number;
  /** How a launch ends; undefined: it starts. */
  readonly launch?: (session: string) => { ok: boolean; reason?: string } | undefined;
}

/** Serves the links the hub asks `node` for from a world of its own. */
export function serveLinks(app: () => HubApp, node: FakeNode, host: string, options: WorldNodeOptions): World {
  const world = new World({
    adapters: [echoScript.agent],
    stores: shippedStores({ host, clock: { now: options.now } }),
    config: { host: { id: host, name: `Host ${host}` }, lifecycle: { agents: [{ id: "echo", version: "1.0.0" }] } },
    launch: (session) => options.launch?.(session) ?? { ok: true, run: `run-${session}`, terminal: { writable: true, cols: 80, rows: 24 } },
  });
  const chains = new Map<string, Promise<void>>();
  const toHub = (link: string, bytes: Uint8Array) => {
    const chain = (chains.get(link) ?? Promise.resolve()).then(() => app().links.received(link, bytes));
    chains.set(link, chain);
    runDetached("world_link", chain);
  };
  node.onFrame((frame) => {
    if (frame.type !== "link_open") return;
    const { link } = frame;
    const identity = { device: node.device, host };
    if (frame.kind === "store") {
      const store = world.store;
      if (!(store instanceof HostedWorldStore)) throw new Error("a hosted node needs a shipped store");
      store.shipped.connected((bytes) => toHub(link, bytes));
      app().acceptLink(identity, link, { send: (bytes) => store.shipped.received(bytes), close: () => undefined });
      return;
    }
    const conn = `link-${link}`;
    world.clients.set(conn, new LinkClient(conn, world, (bytes) => toHub(link, bytes)));
    runDetached(
      "world_link_open",
      world.bridge.onClientConnected(conn).then(() => {
        app().acceptLink(identity, link, {
          send: (bytes) => runDetached("world_link_bytes", world.bridge.onClientBytes(conn, bytes)),
          close: () => runDetached("world_link_close", world.bridge.onClientClosed(conn)),
        });
      }),
    );
  });
  return world;
}
