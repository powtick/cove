import { expect, test } from "bun:test";
import type { Aggregator, Upstreams } from "@agent-bridge/aggregator";
import { echoScript, MemoryStore, World, type WorldClient } from "@agent-bridge/conformance";
import { uuidV7 } from "@agent-bridge/protocol";

import { startHub } from "./hub.js";

/** Two machines' bridges, in memory. */
function machine(id: string, seed: number): World {
  let n = 0;
  return new World({
    adapters: [echoScript.agent],
    ids: {
      session: () =>
        uuidV7(
          Date.UTC(2026, 0, 1),
          Uint8Array.from({ length: 10 }, (_, i) => (i === 0 ? seed : ++n + i)),
        ),
    },
    config: { host: { id, name: id } },
  });
}

test("a product feature on the hub sees every machine's sessions as an internal client of the aggregator", async () => {
  const worlds = new Map([
    ["laptop", machine("laptop", 1)],
    ["server", machine("server", 2)],
  ]);
  const away = new Set<string>();
  const links = new Map<string, { world: World; conn: string }>();
  let aggregator: Aggregator | undefined;
  // The hub's transport to the machines: here in memory, in a product a WebSocket with its own authentication.
  const upstreams = (to: Aggregator): Upstreams => ({
    open: async (link, host) => {
      const world = worlds.get(host.id)!;
      if (away.has(host.id)) throw new Error("unreachable");
      const conn = `hub-${link}`;
      links.set(link, { world, conn });
      world.clients.set(conn, { receive: (bytes: Uint8Array) => void to.onLinkBytes(link, bytes) } as unknown as WorldClient);
      await world.bridge.onClientConnected(conn);
    },
    send: (link, bytes) => {
      const l = links.get(link);
      if (l) void l.world.bridge.onClientBytes(l.conn, bytes);
    },
    close: (link) => {
      const l = links.get(link);
      links.delete(link);
      if (l) void l.world.bridge.onClientClosed(l.conn);
    },
  });
  const settle = async () => {
    for (let i = 0; i < 10; i++) {
      await aggregator?.idle();
      for (const world of worlds.values()) await world.bridge.idle();
      for (let j = 0; j < 10; j++) await Promise.resolve();
    }
  };
  const laptop = worlds.get("laptop")!;
  const server = worlds.get("server")!;
  const hub = await startHub({ upstreams, clients: { send: () => undefined, close: () => undefined }, store: new MemoryStore(), now: () => laptop.now }, [
    { host: { id: "laptop" } },
    { host: { id: "server" } },
  ]);
  aggregator = hub.aggregator;
  await settle();

  const open = async (world: World, id: string) => {
    await world.open({ id, agent: "echo", agent_version: "1.0.0", native_id: `n-${id}`, terminal: { writable: true, cols: 80, rows: 24 } });
    await echoScript.ready!(world, id);
  };
  const turn = async (world: World, id: string, n: number) => {
    await echoScript.deliver!(world, id, `question ${n}`);
    await echoScript.reply!(world, id, `answer ${n}`);
    await echoScript.endTurn!(world, id);
    await settle();
  };
  const advance = async (ms: number) => {
    for (let left = ms; left > 0; left -= 5_000) {
      for (const world of worlds.values()) await world.advance(Math.min(left, 5_000));
      await aggregator!.tick();
      await settle();
    }
  };

  const a = "00000001-0000-7000-8000-000000000001";
  const b = "00000002-0000-7000-8000-000000000001";
  await open(laptop, a);
  await open(server, b);
  await settle();
  await turn(laptop, a, 1);
  await turn(server, b, 1);
  await turn(server, b, 2);
  expect(Object.fromEntries(hub.ledger.entries)).toEqual({
    [a]: { host: "laptop", finished: 1, lastReply: "answer 1" },
    [b]: { host: "server", finished: 2, lastReply: "answer 2" },
  });

  // The server goes away and comes back: the ledger starts its session over and goes on counting.
  away.add("server");
  for (const [link, l] of [...links]) {
    if (l.world !== server) continue;
    links.delete(link);
    void server.bridge.onClientClosed(l.conn);
    void aggregator.onLinkClosed(link, "network");
  }
  await settle();
  away.delete("server");
  await advance(5_000);
  await turn(server, b, 3);
  await turn(laptop, a, 2);
  expect(hub.ledger.entries.get(b)).toEqual({ host: "server", finished: 3, lastReply: "answer 3" });
  expect(hub.ledger.entries.get(a)?.finished).toBe(2);
});
