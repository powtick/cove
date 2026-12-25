import { describe, expect, test } from "bun:test";
import { COVE_API_VERSION, DeviceSchema } from "@cove/backend/ops";
import { cacheName, idbBackend } from "../src/renderer/src/data/cache-idb";
import { DomainLink, type Hello } from "../src/renderer/src/data/link";
import { MockWire, StepClock } from "./data-wire";
import { IdbStub } from "./idb-stub";

const NAME = cacheName("hub-mock");
const cursor = (seq: number) => ({ epoch: 1, seq });

/** A device and a hello as the contract has them: from the mock hub's sample, and its handshake. */
const DEVICE = (() => {
  const got = new MockWire().hub.callOp("device/list", {});
  if (!got.ok) throw new Error(got.error.name);
  const device = DeviceSchema.array().parse((got.result as { items: unknown }).items)[0];
  if (!device) throw new Error("no device in the sample");
  return device;
})();
const HELLO = await (async (): Promise<Hello> => {
  const wire = new MockWire();
  let hello: Hello | undefined;
  const link = new DomainLink({
    transport: wire.transport(),
    clock: new StepClock(),
    version: "0.1.0",
    emit: (event) => {
      if (event.kind === "ready") hello = event.hello;
    },
  });
  wire.attach(
    (n, bytes) => link.onFrame(n, bytes),
    (state) => link.onState(state),
  );
  wire.connect();
  await wire.settle();
  link.dispose();
  if (!hello) throw new Error("no hello from the mock hub");
  return hello;
})();

describe("the cache in IndexedDB", () => {
  test("what is written reads back: items, cursors and who signed in", async () => {
    const idb = new IdbStub();
    const backend = idbBackend(NAME, idb);
    expect(await backend.load()).toBeNull();
    await backend.write([{ topic: "devices", all: { [DEVICE.id]: DEVICE }, upserts: [], removes: [], cursor: cursor(3) }], HELLO);
    const cached = await idbBackend(NAME, idb).load();
    expect(cached?.data.devices).toEqual({ [DEVICE.id]: DEVICE });
    expect(cached?.data.cursors).toEqual({ devices: cursor(3) });
  });

  test("a topic written with no cursor (reset, not read yet) loses its old cursor with its items", async () => {
    const idb = new IdbStub();
    const backend = idbBackend(NAME, idb);
    await backend.write([{ topic: "devices", all: { [DEVICE.id]: DEVICE }, upserts: [], removes: [], cursor: cursor(5) }], HELLO);
    await backend.write([{ topic: "devices", all: {}, upserts: [], removes: [], cursor: undefined }], undefined);
    const cached = await idbBackend(NAME, idb).load();
    expect(cached?.data.devices).toEqual({});
    expect(cached?.data.cursors.devices).toBeUndefined();
  });

  test("a database a newer App left (VersionError) is deleted and made anew", async () => {
    const idb = new IdbStub();
    idb.seed(NAME, 99, { devices: { x: { id: "x" } } });
    const backend = idbBackend(NAME, idb);
    expect(await backend.load()).toBeNull();
    await backend.write([{ topic: "devices", all: { [DEVICE.id]: DEVICE }, upserts: [], removes: [], cursor: cursor(1) }], HELLO);
    expect((await backend.load())?.data.devices).toEqual({ [DEVICE.id]: DEVICE });
    expect(idb.databases.get(NAME)?.version).toBeLessThan(99);
  });

  test("an open that failed is not kept: the next use opens again", async () => {
    const idb = new IdbStub();
    idb.failOpens = 1;
    const backend = idbBackend(NAME, idb);
    await expect(backend.load()).rejects.toThrow("could not open");
    expect(await backend.load()).toBeNull();
    expect(idb.opens).toBe(2);
  });

  test("closed for someone deleting the database, the next use opens it again", async () => {
    const idb = new IdbStub();
    const backend = idbBackend(NAME, idb);
    await backend.write([{ topic: "devices", all: { [DEVICE.id]: DEVICE }, upserts: [], removes: [], cursor: cursor(1) }], HELLO);
    await idbBackend(NAME, idb).drop();
    expect(idb.connections[0]?.closed).toBe(true);
    expect(await backend.load()).toBeNull();
    await backend.write([{ topic: "devices", all: {}, upserts: [], removes: [], cursor: cursor(2) }], HELLO);
    expect((await backend.load())?.data.cursors).toEqual({ devices: cursor(2) });
  });

  test("written for another `_cove` API, or not as the contract reads it: counts as nothing, and is cleared", async () => {
    const idb = new IdbStub();
    const backend = idbBackend(NAME, idb);
    await backend.write([{ topic: "devices", all: { [DEVICE.id]: DEVICE }, upserts: [], removes: [], cursor: cursor(1) }], HELLO);
    idb.databases
      .get(NAME)
      ?.stores.get("meta")
      ?.set("api", COVE_API_VERSION + 1);
    expect(await backend.load()).toBeNull();
    expect(idb.databases.get(NAME)?.stores.get("devices")?.size).toBe(0);
    await backend.write([{ topic: "devices", all: { x: { id: "x" } }, upserts: [], removes: [], cursor: cursor(1) }], HELLO);
    expect(await backend.load()).toBeNull();
    expect(idb.databases.get(NAME)?.stores.get("cursors")?.size).toBe(0);
  });
});
