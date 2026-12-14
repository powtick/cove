import { describe, expect, test } from "bun:test";
import { COVE_API_VERSION } from "@cove/backend/ops";
import { call } from "../src/renderer/src/data/cove";
import { CoveError, DomainLink, type LinkEvent, refusalOf } from "../src/renderer/src/data/link";
import { MockWire, StepClock } from "./data-wire";

/** A link on a mock hub, with every event it gave. */
function setup(scenarios: ConstructorParameters<typeof MockWire>[0] = [], version = "0.1.0") {
  const wire = new MockWire(scenarios);
  const clock = new StepClock();
  const events: LinkEvent[] = [];
  const link = new DomainLink({ transport: wire.transport(), clock, version, emit: (e) => events.push(e), timeoutMs: 10_000 });
  wire.attach(
    (n, bytes) => link.onFrame(n, bytes),
    (state) => link.onState(state),
  );
  const kinds = () => events.filter((e) => e.kind !== "engine" && e.kind !== "notification").map((e) => e.kind);
  return { wire, clock, link, events, kinds };
}

describe("a domain's link", () => {
  test("a new connection says initialize, then _cove/hello with the App's version, and only then takes requests", async () => {
    const { wire, link, events } = setup();
    await expect(link.request("_cove/domain/get")).rejects.toMatchObject({ name: "not_connected" });
    wire.connect();
    await wire.settle();
    expect(wire.methods.slice(0, 2)).toEqual(["initialize", "_cove/hello"]);
    const ready = events.find((e) => e.kind === "ready");
    expect(ready).toMatchObject({ kind: "ready", link: 1, hello: { hub: { name: "Studio" } } });
    if (ready?.kind !== "ready") throw new Error("not ready");
    expect(ready.hello.client.device).toBeString();
    expect(link.ready).toBe(true);
    const got = call(link, "domain/get", {});
    await wire.settle();
    expect((await got).domain.name).toBeString();
  });

  test("the hub turning the App away at hello is `refused`, never ready", async () => {
    const { wire, link, kinds, events } = setup(["client-outdated"]);
    wire.connect();
    await wire.settle();
    expect(kinds()).toEqual(["refused"]);
    expect(events.find((e) => e.kind === "refused")).toMatchObject({ error: { name: "client_outdated" } });
    expect(link.ready).toBe(false);
  });

  test("a hub on a newer API turns the App away for good: refused, and the link is not dropped to try again", async () => {
    const { wire, link, kinds, events } = setup(["api-newer"]);
    wire.connect();
    await wire.settle();
    expect(kinds()).toEqual(["refused"]);
    expect(events.find((e) => e.kind === "refused")).toMatchObject({ error: { name: "unsupported_version" }, waits: false });
    expect(wire.drops).toEqual([]);
    expect(link.ready).toBe(false);
  });

  test("a handshake that gets no answer is no refusal: the link is dropped and the next one gets through", async () => {
    const { wire, clock, link, kinds } = setup();
    wire.connect();
    wire.queue.length = 0; // initialize never reaches the hub
    clock.advance(10_000 + 1_000);
    await wire.settle();
    expect(kinds()).toEqual([]);
    expect(wire.drops).toEqual([1]);
    wire.connect();
    await wire.settle();
    expect(kinds()).toEqual(["ready"]);
    expect(link.ready).toBe(true);
  });

  test("which handshake errors turn the App away, and whether it waits for the hub", () => {
    const err = (name: string, data: Record<string, unknown> = {}) => new CoveError(name, data);
    expect(refusalOf(err("client_outdated", { min_version: "9.0.0" }))).toBe("client");
    expect(refusalOf(err("unsupported_version", { api: [COVE_API_VERSION + 1] }))).toBe("client");
    expect(refusalOf(err("unsupported_version", { api: [COVE_API_VERSION - 1] }))).toBe("hub");
    expect(refusalOf(err("unsupported_version"))).toBe("client");
    for (const name of ["timed_out", "bad_response", "internal", "rate_limited"]) expect(refusalOf(err(name))).toBeUndefined();
  });

  test("restart lets the ready link go: down, and main reconnects after its backoff", async () => {
    const { wire, link, kinds } = setup();
    wire.connect();
    await wire.settle();
    link.restart();
    expect(kinds()).toEqual(["ready", "down"]);
    expect(wire.drops).toEqual([1]);
    link.restart();
    expect(wire.drops).toEqual([1]);
  });

  test("losing the connection fails what is in flight with connection_lost; the next one starts over on a new engine", async () => {
    const { wire, link, kinds } = setup();
    wire.connect();
    await wire.settle();
    const engine = link.engine;
    const inFlight = link.request("_cove/domain/get");
    wire.drop();
    await expect(inFlight).rejects.toMatchObject({ name: "connection_lost" });
    expect(link.engine).toBeUndefined();
    await expect(link.request("_cove/domain/get")).rejects.toMatchObject({ name: "not_connected" });
    wire.connect();
    await wire.settle();
    expect(kinds()).toEqual(["ready", "down", "ready"]);
    expect(link.engine).toBeDefined();
    expect(link.engine).not.toBe(engine);
    expect(wire.methods.filter((m) => m === "initialize")).toHaveLength(2);
  });

  test("bytes of an older connection are dropped", async () => {
    const { wire, link, events } = setup();
    wire.connect();
    await wire.settle();
    const before = events.length;
    const ready = link.engine;
    link.onFrame(wire.link - 1, new Uint8Array([1, 2, 3]));
    link.onFrame(wire.link + 1, new Uint8Array([1, 2, 3]));
    expect(events).toHaveLength(before);
    expect(link.engine).toBe(ready);
  });

  test("an error from the hub carries the contract's name and fields", async () => {
    const { wire, link } = setup();
    wire.connect();
    await wire.settle();
    const missing = call(link, "device/get", { device: "no-such-device" }).catch((e: unknown) => e);
    await wire.settle();
    const error = await missing;
    expect(error).toBeInstanceOf(CoveError);
    expect((error as CoveError).name).toBe("not_found");
  });

  test("parameters the contract refuses never leave", async () => {
    const { wire, link } = setup();
    wire.connect();
    await wire.settle();
    const sent = wire.methods.length;
    // @ts-expect-error: the wrong type on purpose
    await expect(call(link, "device/rename", { device: 1 })).rejects.toMatchObject({ name: "invalid_params" });
    expect(wire.methods).toHaveLength(sent);
  });

  test("a request with no answer times out on the link's clock", async () => {
    const { wire, clock, link } = setup();
    wire.connect();
    await wire.settle();
    const lost = link.request("_cove/domain/get");
    wire.queue.length = 0; // the request never reaches the hub
    clock.advance(10_000 + 1_000);
    await expect(lost).rejects.toMatchObject({ name: "timed_out", retryable: true });
  });

  test("`_cove/connection/closing` goes to the main process with the link it came on", async () => {
    const { wire, events } = setup();
    wire.connect();
    await wire.settle();
    wire.hub.announceRestart();
    await wire.settle();
    expect(wire.closings).toEqual([[1, "hub_restarting"]]);
    expect(events.filter((e) => e.kind === "closing")).toEqual([{ kind: "closing", reason: "hub_restarting" }]);
  });

  test("a `_cove/changed` comes out as a notification", async () => {
    const { wire, link, events } = setup();
    wire.connect();
    await wire.settle();
    const watched = link.request("_cove/watch", { subscriptions: [{ topic: "domain" }] });
    await wire.settle();
    await watched;
    wire.hub.callOp("domain/rename", { name: "Renamed" });
    await wire.settle();
    const changed = events.filter((e) => e.kind === "notification" && e.method === "_cove/changed");
    expect(changed).toHaveLength(1);
    expect(changed[0]).toMatchObject({ params: { topic: "domain", value: { name: "Renamed" } } });
  });
});
