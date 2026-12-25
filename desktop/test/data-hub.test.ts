import { describe, expect, test } from "bun:test";
import { DeviceSchema, NOTIFY_HEARTBEAT_MS, PRESENCE_REPORT_INTERVAL_MS, PUSH_ESCALATE_MS } from "@cove/backend/ops";
import { MOCK_DEFAULTS } from "@cove/mock-hub";
import { type CacheBackend, cachedOf, DomainCache, FLUSH_MS, memoryBackend } from "../src/renderer/src/data/cache";
import { type DomainEntry, startHubData } from "../src/renderer/src/data/hub";
import { type DomainData, EMPTY, withoutTopic } from "../src/renderer/src/data/sync";
import { domainInfo, HUB_ID, MockBridge, MockWire, StepClock } from "./data-wire";

/** The window's data over one mock domain; caches live on across runs, by name, like IndexedDB. */
function setup(wire = new MockWire(), caches = new Map<string, ReturnType<typeof memoryBackend>>(), info = domainInfo()) {
  const bridge = new MockBridge(wire, info);
  const clock = new StepClock();
  const cache = (hubId: string): CacheBackend => {
    const name = `cove-${hubId}`;
    let backend = caches.get(name);
    if (!backend) {
      backend = memoryBackend();
      caches.set(name, backend);
    }
    return backend;
  };
  const dropped: string[] = [];
  const runtime = startHubData({ bridge, clock, version: "0.1.0", cache });
  runtime.onDropped((hubId) => dropped.push(hubId));
  const entry = (): DomainEntry => {
    const e = runtime.store.getState().domains[HUB_ID];
    if (!e) throw new Error("no entry");
    return e;
  };
  /** Lets the gathered cache writes go to the backend. */
  const flush = async () => {
    clock.advance(FLUSH_MS);
    await wire.settle();
  };
  return { wire, bridge, clock, caches, runtime, entry, flush, dropped, cacheOf: () => caches.get(`cove-${HUB_ID}`) };
}

const count = (data: DomainData) => Object.keys(data.sessions).length + Object.keys(data.devices).length + Object.keys(data.workspaces).length;

describe("the window's data of a domain", () => {
  test("starts from the main process's list, connects, and fills in what the hub has", async () => {
    const h = setup();
    await h.runtime.refresh();
    await h.wire.settle();
    const e = h.entry();
    expect(e.state.kind).toBe("connected");
    expect(e.ready).toBe(true);
    expect(e.hello?.client.device).toBeString();
    expect(e.data.domain?.name).toBeString();
    expect(count(e.data)).toBeGreaterThan(0);
    expect(e.loaded).toBe(true);
  });

  test("every hello tells the main process whether the hub has push on, so it keeps or drops the domain's /notify", async () => {
    const h = setup();
    await h.runtime.refresh();
    await h.wire.settle();
    expect(h.bridge.push).toEqual([true]);
    expect(h.bridge.timing).toEqual({ notify_heartbeat_ms: NOTIFY_HEARTBEAT_MS, push_escalate_ms: PUSH_ESCALATE_MS, presence_report_interval_ms: PRESENCE_REPORT_INTERVAL_MS });
    h.wire.hub.setScenario(undefined, { modules: ["automations", "backup"] });
    h.bridge.close();
    h.bridge.open();
    await h.wire.settle();
    expect(h.entry().ready).toBe(true);
    expect(h.bridge.push).toEqual([true, false]);
  });

  test("what was read is cached under the hub, and the next start shows it with no hub at all", async () => {
    const first = setup();
    await first.runtime.refresh();
    await first.wire.settle();
    await first.flush();
    const seen = first.entry().data;
    first.runtime.stop();
    const { services, plugins, ...cached } = seen.cursors;
    expect([services, plugins]).not.toContain(undefined);
    expect(first.cacheOf()?.stored()?.data.cursors).toEqual(cached);
    expect(first.cacheOf()?.stored()?.data.providers).toEqual({});

    // The next start: the hub cannot be reached.
    const second = setup(new MockWire(), first.caches);
    second.bridge.open = () => undefined;
    await second.runtime.refresh();
    const e = second.entry();
    expect(e.ready).toBe(false);
    expect(e.loaded).toBe(true);
    expect(e.data.domain).toEqual(seen.domain);
    expect(e.data.sessions).toEqual(seen.sessions);
    expect(e.data.devices).toEqual(seen.devices);
    expect(e.data.resources).toEqual({});
    expect(e.hello?.client.device).toBeString();
  });

  test("a start with a cache subscribes from its cursors instead of reading the lists again", async () => {
    const wire = new MockWire();
    const first = setup(wire);
    await first.runtime.refresh();
    await wire.settle();
    await first.flush();
    first.runtime.stop();
    wire.drop();
    const device = first.entry().data.devices[MOCK_DEFAULTS.deviceMiniId];
    wire.hub.callOp("device/rename", { device: MOCK_DEFAULTS.deviceMiniId, name: "Renamed while closed", version: device?.version });
    const at = wire.methods.length;

    const second = setup(wire, first.caches);
    await second.runtime.refresh();
    await wire.settle();
    expect(wire.methods.slice(at).filter((m) => m.endsWith("/list"))).toEqual(["_cove/provider/list", "_cove/plugin/list"]);
    expect(wire.methods.slice(at).filter((m) => m === "_cove/domain/get")).toHaveLength(1);
    expect(second.entry().data.devices[MOCK_DEFAULTS.deviceMiniId]?.name).toBe("Renamed while closed");
    await second.flush();
    expect(second.cacheOf()?.stored()?.data.devices[MOCK_DEFAULTS.deviceMiniId]?.name).toBe("Renamed while closed");
  });

  test("the hub going away keeps what is shown; coming back picks up after it", async () => {
    const h = setup();
    await h.runtime.refresh();
    await h.wire.settle();
    const shown = h.entry().data;
    h.wire.drop();
    expect(h.entry().ready).toBe(false);
    expect(h.entry().state.kind).toBe("waiting");
    expect(h.entry().data.sessions).toEqual(shown.sessions);
    h.wire.hub.callOp("domain/rename", { name: "Back again" });
    h.bridge.open();
    await h.wire.settle();
    expect(h.entry().ready).toBe(true);
    expect(h.entry().data.domain?.name).toBe("Back again");
  });

  test("a revoked credential deletes the cache, empties what is shown, and says why", async () => {
    const h = setup();
    await h.runtime.refresh();
    await h.wire.settle();
    await h.flush();
    expect(h.cacheOf()?.stored()).not.toBeNull();
    h.bridge.closing(HUB_ID, h.wire.link, "credential_revoked");
    await h.wire.settle();
    expect(h.entry().state).toEqual({ kind: "signed_out", reason: "credential_revoked" });
    expect(h.cacheOf()?.stored()).toBeNull();
    expect(h.entry().data).toBe(EMPTY);
    expect(h.dropped).toEqual([HUB_ID]);
  });

  test("a plain 401 is a dead credential too: the cache goes", async () => {
    const h = setup();
    await h.runtime.refresh();
    await h.wire.settle();
    await h.flush();
    h.wire.drop();
    h.bridge.emit({ kind: "signed_out", reason: "invalid_credentials" });
    await h.wire.settle();
    expect(h.cacheOf()?.stored()).toBeNull();
    expect(h.entry().data).toBe(EMPTY);
    expect(h.dropped).toEqual([HUB_ID]);
  });

  test("revoked while the cache is being read: what was read is never shown", async () => {
    const wire = new MockWire();
    const first = setup(wire);
    await first.runtime.refresh();
    await wire.settle();
    await first.flush();
    first.runtime.stop();
    wire.drop();

    // The next start reads the cache slowly: the read has what was there before it was deleted.
    const kept = first.cacheOf();
    if (!kept) throw new Error("no cache");
    const { promise: gate, resolve: release } = Promise.withResolvers<void>();
    const slow = Object.assign(Object.create(null), kept, {
      load: async () => {
        const read = kept.stored();
        await gate;
        return read;
      },
    }) as typeof kept;
    const caches = new Map(first.caches);
    caches.set(`cove-${HUB_ID}`, slow);
    const h = setup(wire, caches);
    const started = h.runtime.refresh();
    await wire.settle();
    h.bridge.emit({ kind: "signed_out", reason: "credential_revoked" });
    await wire.settle();
    expect(kept.stored()).toBeNull();
    release();
    await started;
    await wire.settle();
    expect(h.entry().data).toBe(EMPTY);
    expect(h.entry().hello).toBeUndefined();
  });

  test("a domain gone from the main process's list (left) stops, and its cache goes", async () => {
    const h = setup();
    await h.runtime.refresh();
    await h.wire.settle();
    await h.flush();
    expect(h.entry().ready).toBe(true);
    h.bridge.list = async () => [];
    await h.runtime.refresh();
    await h.wire.settle();
    expect(h.runtime.store.getState().domains).toEqual({});
    expect(h.cacheOf()?.stored()).toBeNull();
    expect(h.dropped).toEqual([HUB_ID]);
  });

  test("the hub's new addresses go to the main process", async () => {
    const h = setup(new MockWire(), new Map(), domainInfo({ addrs: ["old.invalid:1"] }));
    await h.runtime.refresh();
    await h.wire.settle();
    const addrs = h.entry().data.domain?.addrs;
    expect(h.bridge.addrs).toEqual([[...(addrs ?? [])]]);
    // Other changes of the domain do not send the same addresses again.
    for (const name of ["One", "Two"]) h.wire.hub.callOp("domain/rename", { name });
    await h.wire.settle();
    expect(h.entry().data.domain?.name).toBe("Two");
    expect(h.bridge.addrs).toHaveLength(1);
  });

  test("a link main already has when the window starts is taken as it is: the handshake runs on it", async () => {
    const h = setup();
    h.wire.connect();
    expect(h.bridge.state.kind).toBe("connected");
    await h.runtime.refresh();
    await h.wire.settle();
    expect(h.entry().ready).toBe(true);
    expect(h.wire.methods.filter((m) => m === "initialize")).toHaveLength(1);
  });

  test("a window that starts unpaired for good shows nothing of the cache, and deletes it", async () => {
    const wire = new MockWire();
    const first = setup(wire);
    await first.runtime.refresh();
    await wire.settle();
    await first.flush();
    first.runtime.stop();
    wire.drop();

    const h = setup(wire, first.caches);
    h.bridge.state = { kind: "signed_out", reason: "credential_revoked" };
    await h.runtime.refresh();
    await wire.settle();
    expect(h.entry().data).toBe(EMPTY);
    expect(h.cacheOf()?.stored()).toBeNull();
  });
});

/** Two devices as the contract has them, from the mock hub's sample. */
const [DA, DB] = (() => {
  const got = new MockWire().hub.callOp("device/list", {});
  if (!got.ok) throw new Error(got.error.name);
  const items = DeviceSchema.array().parse((got.result as { items: unknown }).items);
  const [a, b] = items;
  if (!a || !b) throw new Error("the sample has fewer than two devices");
  return [a, b];
})();

describe("the cache of a domain", () => {
  const cursor = (seq: number) => ({ epoch: 1, seq });

  test("writes are gathered for a moment and carry the items with their cursor", async () => {
    const backend = memoryBackend();
    const clock = new StepClock();
    let data: DomainData = { ...EMPTY, devices: { [DA.id]: DA }, cursors: { devices: cursor(1) } };
    const cache = new DomainCache(backend, clock.after, () => ({ data, hello: undefined }));
    cache.note([{ topic: "devices", replace: true }]);
    data = { ...data, devices: { [DA.id]: { ...DA, name: "x" }, [DB.id]: DB }, cursors: { devices: cursor(2) } };
    cache.note([{ topic: "devices", upserts: [DB.id], removes: [] }]);
    expect(backend.writes).toBe(0);
    clock.advance(FLUSH_MS);
    await cache.flush();
    expect(backend.writes).toBe(1);
    expect(backend.stored()?.data.devices).toEqual(data.devices);
    expect(backend.stored()?.data.cursors).toEqual({ devices: cursor(2) });
  });

  test("a removed key is deleted; a dropped cache writes nothing more", async () => {
    const backend = memoryBackend();
    const clock = new StepClock();
    let data: DomainData = { ...EMPTY, devices: { [DA.id]: DA, [DB.id]: DB }, cursors: { devices: cursor(1) } };
    const cache = new DomainCache(backend, clock.after, () => ({ data, hello: undefined }));
    cache.note([{ topic: "devices", replace: true }]);
    await cache.flush();
    data = { ...data, devices: { [DA.id]: DA }, cursors: { devices: cursor(2) } };
    cache.note([{ topic: "devices", upserts: [], removes: [DB.id] }]);
    await cache.flush();
    expect(Object.keys(backend.stored()?.data.devices ?? {})).toEqual([DA.id]);
    await cache.drop();
    expect(backend.stored()).toBeNull();
    cache.note([{ topic: "devices", replace: true }]);
    await cache.flush();
    expect(backend.stored()).toBeNull();
  });

  test("after a write that failed, the next one writes everything again", async () => {
    const backend = memoryBackend();
    const failing: CacheBackend = { ...backend, write: async () => Promise.reject(new Error("disk full")) };
    let use: CacheBackend = failing;
    const clock = new StepClock();
    let data: DomainData = { ...EMPTY, devices: { [DA.id]: DA }, cursors: { devices: cursor(1) } };
    const cache = new DomainCache({ load: () => use.load(), write: (t, h) => use.write(t, h), drop: () => use.drop() }, clock.after, () => ({ data, hello: undefined }));
    cache.note([{ topic: "devices", replace: true }]);
    await expect(cache.flush()).rejects.toThrow("disk full");
    use = backend;
    data = { ...data, devices: { [DA.id]: DA, [DB.id]: DB }, cursors: { devices: cursor(2) } };
    cache.note([{ topic: "devices", upserts: [DB.id], removes: [] }]);
    await cache.flush();
    expect(backend.stored()?.data.devices).toEqual(data.devices);
    expect(backend.stored()?.data.cursors).toEqual({ devices: cursor(2) });
  });

  test("writes that keep failing wait longer each time; one gathered before a failure never goes", async () => {
    const backend = memoryBackend();
    let failing = true;
    const clock = new StepClock();
    const waits: number[] = [];
    const after = (ms: number, fn: () => void) => {
      waits.push(ms);
      return clock.after(ms, fn);
    };
    let data: DomainData = { ...EMPTY, devices: { [DA.id]: DA }, cursors: { devices: cursor(1) } };
    const write: CacheBackend["write"] = (t, h) => (failing ? Promise.reject(new Error("disk full")) : backend.write(t, h));
    const cache = new DomainCache({ load: () => backend.load(), write, drop: () => backend.drop() }, after, () => ({ data, hello: undefined }));
    cache.note([{ topic: "devices", replace: true }]);
    const first = cache.flush();
    // Gathered while the first is still being written: its cursor is past what the first one lacked.
    data = { ...data, devices: { [DA.id]: DA, [DB.id]: DB }, cursors: { devices: cursor(2) } };
    cache.note([{ topic: "devices", upserts: [DB.id], removes: [] }]);
    const second = cache.flush();
    await expect(first).rejects.toThrow("disk full");
    await second;
    expect(backend.writes).toBe(0);
    await expect(cache.flush()).rejects.toThrow("disk full");
    // Two noted before any failure; then each failure doubles the wait.
    expect(waits).toEqual([FLUSH_MS, FLUSH_MS, FLUSH_MS * 2, FLUSH_MS * 4]);
    failing = false;
    await cache.flush();
    expect(backend.stored()?.data.devices).toEqual(data.devices);
    expect(backend.stored()?.data.cursors).toEqual({ devices: cursor(2) });
    cache.note([{ topic: "devices", replace: true }]);
    expect(waits.at(-1)).toBe(FLUSH_MS);
  });

  test("a stopped cache gathers nothing more, even when a write in flight fails", async () => {
    const backend = memoryBackend();
    const clock = new StepClock();
    let armed = 0;
    const after = (ms: number, fn: () => void) => {
      armed++;
      return clock.after(ms, fn);
    };
    const data: DomainData = { ...EMPTY, devices: { [DA.id]: DA }, cursors: { devices: cursor(1) } };
    const write: CacheBackend["write"] = () => Promise.reject(new Error("disk full"));
    const cache = new DomainCache({ load: () => backend.load(), write, drop: () => backend.drop() }, after, () => ({ data, hello: undefined }));
    cache.note([{ topic: "devices", replace: true }]);
    const inFlight = cache.flush();
    cache.stop();
    await expect(inFlight).rejects.toThrow("disk full");
    cache.note([{ topic: "devices", replace: true }]);
    expect(armed).toBe(1);
  });

  test("a topic reset and not read yet is written with no cursor: the kept cursor goes with its items", async () => {
    const backend = memoryBackend();
    const clock = new StepClock();
    let data: DomainData = { ...EMPTY, devices: { [DA.id]: DA }, cursors: { devices: cursor(5) } };
    const cache = new DomainCache(backend, clock.after, () => ({ data, hello: undefined }));
    cache.note([{ topic: "devices", replace: true }]);
    await cache.flush();
    data = withoutTopic(data, "devices");
    cache.note([{ topic: "devices", replace: true }]);
    await cache.flush();
    expect(backend.stored()?.data.devices).toEqual({});
    expect(backend.stored()?.data.cursors.devices).toBeUndefined();
  });

  test("what does not read back as the contract has it counts as nothing kept", () => {
    expect(cachedOf({ items: { devices: { [DA.id]: DA } }, cursors: { devices: cursor(1) }, hello: undefined })?.data.devices).toEqual({ [DA.id]: DA });
    expect(cachedOf({ items: { devices: { x: { id: "x" } } }, cursors: {}, hello: undefined })).toBeNull();
    expect(cachedOf({ items: {}, cursors: { devices: "not a cursor" }, hello: undefined })).toBeNull();
  });
});
