import { expect, test } from "bun:test";
import { FLUSH_MS, memoryBackend } from "../src/renderer/src/data/cache";
import { startHubData } from "../src/renderer/src/data/hub";
import type { HubBridge } from "../src/shared/bridge";
import { HUB_ID, MockBridge, MockWire, StepClock } from "./data-wire";

const avatar = "a".repeat(64);
const photo = new Blob(["portrait"], { type: "image/jpeg" });

async function setup() {
  const wire = new MockWire();
  const bridge = new MockBridge(wire);
  const files: HubBridge = bridge;
  const cache = memoryBackend();
  const clock = new StepClock();
  const transfers: string[] = [];
  files.uploadFile = async ({ hub_id, name, bytes, mime }) => {
    transfers.push(`upload ${hub_id} ${mime}`);
    const file = { ref: avatar, name, mime, kind: "image" as const, bytes };
    wire.hub.state.files.set(avatar, file);
    return { ok: true, value: { ...file, size: bytes.length } };
  };
  files.downloadFile = async ({ hub_id, ref }) => {
    transfers.push(`download ${hub_id} ${ref}`);
    const file = wire.hub.state.files.get(ref);
    if (!file) return { ok: false, error: { name: "not_found" } };
    return { ok: true, value: file };
  };
  const runtime = startHubData({ bridge, clock, version: "0.1.0", cache: () => cache });
  await runtime.refresh();
  await wire.settle();
  const controller = runtime.profile(HUB_ID);
  if (!controller) throw new Error("no domain");
  const entry = () => runtime.store.getState().domains[HUB_ID];
  const account = () => entry()?.data.account;
  const calls = () => wire.requests.filter((x) => x.method.startsWith("_cove/profile/"));
  return { bridge, clock, files, cache, wire, transfers, runtime, controller, entry, account, calls };
}

test("subscribing reads the profile once; a domain change refreshes it even when the domain record is unchanged", async () => {
  const { wire, controller, calls, account, bridge } = await setup();
  expect(calls()).toHaveLength(1);
  const name = wire.hub.state.profile.name;
  expect(account()?.profile).toEqual({ name });
  await controller.save({ name: "  " });
  await controller.save({ name: ` ${name} ` });
  expect(calls()).toHaveLength(1);
  wire.hub.callOp("profile/update", { field: "name", name: "Other client" });
  await wire.settle();
  expect(account()?.profile.name).toBe("Other client");
  expect(calls()).toHaveLength(2);
  const pending = controller.save({ name: "  New name  " });
  await wire.settle();
  await pending;
  expect(account()?.profile.name).toBe("New name");
  expect(calls().filter((x) => x.method.endsWith("/update"))).toEqual([{ method: "_cove/profile/update", params: { field: "name", name: "New name" } }]);
  bridge.close();
  expect(account()?.profile.name).toBe("New name");
  await expect(controller.save({ name: "Offline" })).rejects.toThrow("not_connected");
  wire.hub.callOp("profile/update", { field: "name", name: "While offline" });
  bridge.open();
  await wire.settle();
  expect(account()?.profile.name).toBe("While offline");
});

test("name and avatar writes are independent; cache holds the photo until removal or leaving", async () => {
  const { wire, controller, account, transfers, clock, cache, bridge, runtime, calls } = await setup();
  const both = Promise.all([controller.save({ photo }), controller.save({ name: "Both" })]);
  await wire.settle();
  await both;
  expect(account()?.profile).toEqual({ name: "Both", avatar });
  expect(transfers).toEqual([`upload ${HUB_ID} image/jpeg`]);
  clock.advance(FLUSH_MS);
  await wire.settle();
  expect(await cache.stored()?.data.account?.photo?.text()).toBe("portrait");
  const removing = controller.save({ photo: null });
  await wire.settle();
  await removing;
  expect(account()?.profile).toEqual({ name: "Both" });
  expect(account()?.photo).toBeUndefined();
  expect(
    calls()
      .filter((x) => x.method.endsWith("/update"))
      .at(-1)?.params,
  ).toEqual({ field: "avatar" });
  wire.hub.callOp("profile/update", { field: "avatar", avatar });
  await wire.settle();
  expect(await account()?.photo?.text()).toBe("portrait");
  wire.hub.callOp("profile/update", { field: "name", name: "Renamed" });
  await wire.settle();
  expect(transfers.slice(1)).toEqual([`download ${HUB_ID} ${avatar}`]);
  bridge.list = async () => [];
  await runtime.refresh();
  expect(cache.stored()).toBeNull();
  expect(runtime.profile(HUB_ID)).toBeUndefined();
});

test("an oversized picture and a failed upload leave the current profile intact", async () => {
  const { controller, files, account, transfers, calls } = await setup();
  const before = account();
  if (!before) throw new Error("no account");
  await expect(controller.save({ photo: new Blob([new Uint8Array(before.avatar_max_bytes + 1)]) })).rejects.toThrow("attachment_too_large");
  expect(transfers).toEqual([]);
  files.uploadFile = async () => ({ ok: false, error: { name: "unreachable" } });
  await expect(controller.save({ photo })).rejects.toThrow("unreachable");
  expect(calls()).toHaveLength(1);
  expect(account()).toEqual(before);
});

test("a late file transfer cannot update a domain that was left while it was uploading", async () => {
  const { controller, files, bridge, runtime, calls } = await setup();
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const upload = files.uploadFile;
  files.uploadFile = async (input) => {
    started.resolve();
    await finish.promise;
    return upload(input);
  };
  const saving = controller.save({ photo });
  await started.promise;
  bridge.list = async () => [];
  await runtime.refresh();
  finish.resolve();
  await saving;
  expect(calls()).toHaveLength(1);
});

test("a late download cannot repaint a removed picture", async () => {
  const { wire, files, account, entry } = await setup();
  const finish = Promise.withResolvers<void>();
  files.downloadFile = async () => {
    await finish.promise;
    return { ok: true, value: { mime: photo.type, bytes: new Uint8Array(await photo.arrayBuffer()) } };
  };
  wire.hub.state.files.set(avatar, { ref: avatar, kind: "image", mime: photo.type, name: "portrait", bytes: new Uint8Array(await photo.arrayBuffer()) });
  wire.hub.callOp("profile/update", { field: "avatar", avatar });
  await wire.settle();
  expect(account()?.profile.avatar).toBe(avatar);
  wire.hub.callOp("profile/update", { field: "avatar" });
  await wire.settle();
  finish.resolve();
  await wire.settle();
  expect(entry()?.profileError).toBeUndefined();
  expect(account()?.profile.avatar).toBeUndefined();
  expect(account()?.photo).toBeUndefined();
});
