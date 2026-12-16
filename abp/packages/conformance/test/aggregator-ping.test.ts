import { expect, test } from "bun:test";
import { AggregatorEngine, type AggregatorOutput } from "@agent-bridge/aggregator";
import { encodeRpc, FrameDecoder, type Message, parsePacket, request, success } from "@agent-bridge/wire";

import { type HostedWorldStore, Hub } from "../src/index.js";

const timing = { pingIntervalMs: 50, pingTimeoutMs: 120 };

test("the aggregator keeps the control link and the client's leg alive while the bridge pushes continuously", async () => {
  const hub = await Hub.start({
    hosts: [{ id: "h", config: { ping_interval_ms: 500, ping_timeout_ms: 1_200 } }],
    // The bridge advertises a shorter interval than the aggregator's own.
    aggregator: { pingIntervalMs: 1_500, pingTimeoutMs: 2_000 },
  });
  const session = await hub.start("h");
  const client = await hub.connect("c");
  await client.subscribe(session);
  const engine = hub.aggregator.engine;
  const control = engine.controlLink("h")!;
  const leg = engine.legLink("c", "h")!;
  const connections = [control, leg].map((link) => hub.links.get(link)!.conn);
  const before = hub.requests.length;

  // The bridge coalesces list changes for 250 ms. Each step pushes a new
  // summary on the control link and events on the leg.
  // The downstream client's own pings end at the aggregator.
  for (let n = 1; n <= 10; n++) {
    await hub.turn("h", session, n);
    await client.call("ping", {});
    await hub.advance(250);
  }

  expect(new Set(hub.world("h").clients.keys())).toEqual(new Set(connections));
  expect(engine.controlLink("h")).toBe(control);
  expect(engine.legLink("c", "h")).toBe(leg);
  // One ping per link every 500 ms and no business requests for 2.5 seconds.
  expect(hub.requests.slice(before).map((r) => r.method)).toEqual(Array(10).fill("ping"));
  await client.call("session/set_meta", { session, title: "Still connected", idempotency_key: "after" });
  expect(hub.world("h").bridge.engine.session(session)?.title).toBe("Still connected");
});

function sentId(outputs: AggregatorOutput[], method: string) {
  for (const output of outputs) {
    if (output.type !== "link_send") continue;
    const packet = parsePacket(new FrameDecoder().push(output.bytes).frames[0]!.payload);
    if (!packet.ok || packet.value.kind !== "single") continue;
    const message = packet.value.message;
    if (message.kind === "request" && message.method === method) return message.id;
  }
  throw new Error(`expected ${method}`);
}

test("only the matching response clears an upstream ping, and a silent link still times out", () => {
  const engine = new AggregatorEngine({ server: { name: "hub" }, ...timing });
  engine.handle({ type: "add_upstream", upstream: { host: { id: "h" } }, nowMs: 0 });
  const link = engine.controlLink("h")!;
  const tick = (nowMs: number) => engine.handle({ type: "tick", nowMs });
  const receive = (nowMs: number, message: Message) => engine.handle({ type: "link_bytes", link, bytes: encodeRpc(message), nowMs });
  const init = sentId(engine.handle({ type: "link_opened", link, nowMs: 0 }), "initialize");
  expect(tick(50)).toEqual([]);
  const watch = sentId(receive(60, success(init, {})), "sessions/watch");
  expect(tick(109)).toEqual([]);
  const ping = sentId(tick(110), "ping");
  receive(120, success(watch, {}));
  expect(tick(160)).toEqual([]);
  receive(170, success(ping, {}));
  expect(receive(180, request("peer", "ping", {}))).toEqual([{ type: "link_send", link, bytes: encodeRpc(success("peer", {})) }]);
  expect(tick(229)).toEqual([]);
  expect(sentId(tick(230), "ping")).not.toBe(ping);
  expect(tick(300)).toContainEqual({ type: "link_close", link, reason: "silent" });
  expect(engine.hosts()[0]?.status).toBe("unreachable");
});

test("a control link reconnects without carrying over its unanswered ping", async () => {
  const hub = await Hub.start({ hosts: [{ id: "h" }], aggregator: { ...timing, reconnectMinMs: 10 } });
  const engine = hub.aggregator.engine;
  const original = engine.controlLink("h");
  hub.cutOn("h", "ping", 0);
  await hub.advance(50);
  expect(engine.hosts()[0]?.status).toBe("unreachable");
  hub.up("h");
  await hub.advance(10);
  expect(engine.hosts()[0]?.status).toBe("connected");
  expect(engine.controlLink("h")).not.toBe(original);
  const before = hub.requests.length;
  await hub.advance(50);
  expect(hub.requests.slice(before)).toEqual([{ host: "h", method: "ping" }]);
});

test("the aggregator keeps both links to an idle hosted bridge alive without waiting for a peer ping", async () => {
  const hub = await Hub.start({ hosts: [{ id: "h", hosted: true, shipped: { silenceMs: timing.pingTimeoutMs } }], aggregator: timing });
  const links = [...hub.links.keys()];
  expect(links).toHaveLength(2);
  for (let i = 0; i < 5; i++) await hub.advance(50);
  expect([...hub.links.keys()]).toEqual(links);
  expect(hub.aggregator.engine.hosts()[0]?.status).toBe("connected");
});

test("a store link uses the shorter interval advertised on the control link, even after reconnecting on its own", async () => {
  const { pingIntervalMs, pingTimeoutMs } = timing;
  const hub = await Hub.start({
    hosts: [{ id: "h", hosted: true, config: { ping_interval_ms: pingIntervalMs, ping_timeout_ms: pingTimeoutMs }, shipped: { silenceMs: pingTimeoutMs } }],
    aggregator: { pingIntervalMs: 150, pingTimeoutMs: 300, reconnectMinMs: 10 },
  });
  const control = hub.aggregator.engine.controlLink("h");
  const { shipped } = hub.world("h").store as HostedWorldStore;
  const checkStore = async () => {
    expect(shipped.linked).toBe(true);
    for (let i = 0; i < 5; i++) await hub.advance(pingIntervalMs);
    expect(shipped.linked).toBe(true);
  };
  await checkStore();
  await hub.disconnectStore("h");
  expect(shipped.linked).toBe(false);
  await hub.advance(10);
  await checkStore();
  expect(hub.aggregator.engine.controlLink("h")).toBe(control);
});
