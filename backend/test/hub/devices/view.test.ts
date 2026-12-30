import { describe, expect, test } from "bun:test";
import { type ClientRecord, type DeviceFacts, type DeviceRecord, deviceView } from "../../../src/hub/devices/view.js";
import { DeviceSchema } from "../../../src/ops/index.js";
import type { DeviceAgent, Resources } from "../../../src/shared/schemas/device.js";

const T = "2026-12-07T02:00:00.000Z";
const record = (over: Partial<DeviceRecord> = {}): DeviceRecord => ({
  id: "d1",
  name: "Studio",
  platform: "macos",
  arch: "arm64",
  os_version: "26.1",
  model: null,
  is_hub: false,
  last_seen_at: T,
  version: 3,
  ...over,
});
const client = (over: Partial<ClientRecord> = {}): ClientRecord => ({ id: "c1", kind: "desktop", app_version: "1.0.0", paired_at: T, last_seen_at: null, online: true, ...over });
const sample: Resources = {
  cpu: { per_core: [12, 30], load: [0.5, 0.4, 0.3] },
  memory: { used_bytes: 1, total_bytes: 2 },
  disk: { used_bytes: 1, total_bytes: 4, free_bytes: 3 },
  uptime_s: 60,
  sampled_at: T,
};
const agent = (state: DeviceAgent["login"]["state"]): DeviceAgent => ({ agent: "claude-code", name: "Claude Code", installed: true, installable: true, login: { state }, checked_at: T });
const facts = (over: Partial<DeviceFacts> = {}): DeviceFacts => ({
  device: record(),
  node: { host_id: "host-1", version: "1.0.0" },
  node_live: { online: true, resources: sample },
  agents: [agent("ok")],
  clients: [],
  ...over,
});

describe("deviceView", () => {
  test("an online node with its client looking", () => {
    const view = deviceView(facts({ clients: [client()] }), { client: "c1" });
    expect(view).toMatchObject({ id: "d1", online: true, local: true, resources: sample });
    expect(view.node).toEqual({ host_id: "host-1", version: "1.0.0", online: true, agents: [agent("ok")] });
    expect(view.clients[0]?.current).toBe(true);
    expect(view.model).toBeUndefined();
    expect(DeviceSchema.parse(view)).toEqual(view);
  });

  test("another device sees it as not local", () => {
    expect(deviceView(facts(), { client: "c2" })).toMatchObject({ local: false });
  });

  test("offline: no resources, last seen kept", () => {
    const view = deviceView(facts({ node_live: { online: false, last_seen_at: T, resources: sample } }), {});
    expect(view.online).toBe(false);
    expect(view.resources).toBeUndefined();
    expect(view.node?.last_seen_at).toBe(T);
  });

  test("an online client keeps a device without a node online", () => {
    const view = deviceView(facts({ node: undefined, node_live: undefined, clients: [client({ kind: "ios" })] }), {});
    expect(view).toMatchObject({ online: true });
    expect(view.node).toBeUndefined();
  });

  test("updating, update failed, outbox error and an agent that needs a login come through", () => {
    for (const update of ["updating", "failed"] as const) {
      expect(deviceView(facts({ node_live: { online: true, update } }), {}).node?.update).toBe(update);
    }
    expect(deviceView(facts({ node_live: { online: true, update: "failed", update_error: "download_failed" } }), {}).node?.update_error).toBe("download_failed");
    const view = deviceView(facts({ node_live: { online: true, outbox_error: "outbox_disk_full" }, agents: [agent("required")] }), {});
    expect(view.node?.outbox_error).toBe("outbox_disk_full");
    expect(view.node?.agents[0]?.login.state).toBe("required");
  });

  test("the hub's device is always online", () => {
    const view = deviceView(facts({ device: record({ is_hub: true }), node_live: { online: false }, hub: { version: "1.0.0", install: "docker" } }), {});
    expect(view).toMatchObject({ is_hub: true, online: true, hub: { version: "1.0.0", install: "docker" } });
  });
});
