import { expect, spyOn, test } from "bun:test";
import { Aggregator, AggregatorEngine } from "@agent-bridge/aggregator";
import { AggregatorUpstream } from "../../../src/hub/gateway/aggregator.js";
import { HubSelf } from "../../../src/hub/gateway/self.js";

test("the hub answers aggregator pings and reuses its connection past the idle timeout", async () => {
  let now = 0;
  const server = { name: "hub", version: "0.1.0" };
  const engine = new AggregatorEngine({ server, pingIntervalMs: 10, pingTimeoutMs: 30 });
  const upstream = new AggregatorUpstream((): Aggregator => aggregator);
  const aggregator = new Aggregator(engine, {
    clients: upstream.clients,
    upstreams: { open: async () => undefined, send: () => undefined, close: () => undefined },
    clock: { now: () => now },
  });
  const open = spyOn(upstream, "open");
  const self = new HubSelf(upstream, () => engine, server);
  const ping = async () => (await self.dispatch("ping", {})).answer;
  expect(await ping()).toMatchObject({ result: {} });
  for (now = 10; now <= 50; now += 10) await aggregator.tick();
  expect(await ping()).toMatchObject({ result: {} });
  expect(open).toHaveBeenCalledTimes(1);
  await self.close();
});
