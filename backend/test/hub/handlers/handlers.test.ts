// The B3/B5 handlers on a real Postgres (PGlite by default), with the live state faked. One domain, one user:
// there is no member list and no per-member view.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { insertClient } from "../../../src/hub/db/repos/clients.js";
import { insertDevice } from "../../../src/hub/db/repos/devices.js";
import { insertNode } from "../../../src/hub/db/repos/nodes.js";
import { insertSettings } from "../../../src/hub/db/repos/settings.js";
import { insertUpdateRound, recordDispatch } from "../../../src/hub/db/repos/updates.js";
import { ResourceBoard } from "../../../src/hub/devices/resources.js";
import { initialSettings } from "../../../src/hub/domain/settings.js";
import { clientRevoke } from "../../../src/hub/handlers/clients.js";
import type { Caller, HandlerDeps } from "../../../src/hub/handlers/context.js";
import { deviceGet, deviceList, deviceRename } from "../../../src/hub/handlers/devices.js";
import { backupRun, domainGet, domainRename, domainUpdateSettings } from "../../../src/hub/handlers/domain.js";
import { devicesChange, domainChange, resourcesChange } from "../../../src/hub/handlers/topics.js";
import { ChangedParamsSchema, DeviceSchema, DomainSchema } from "../../../src/ops/index.js";
import type { SqlDatabase } from "../../../src/platform/db.js";
import { openSchemaDatabase, type TestDatabase } from "../../db/database.js";

const NOW = new Date("2026-12-07T03:00:00.000Z");
const alex: Caller = { client: "cl-alex", scope: "c:cl-alex" };
const lin: Caller = { client: "cl-lin", scope: "c:cl-lin" };
let harness: TestDatabase;
let db: SqlDatabase;
let backupState: "started" | "in_progress" = "started";
/** What the connected NAS reports of itself. */
let nas: NonNullable<ReturnType<HandlerDeps["live"]["node"]>> = { online: true, update: "failed" };

const deps = (): HandlerDeps => ({
  db,
  clock: { now: () => NOW },
  newId: () => "unused",
  live: { node: (id) => (id === "dev-nas" ? nas : undefined), clientOnline: (id) => id === "cl-alex", resources: new ResourceBoard() },
  hub: { id: "hub-1", version: "0.1.0", install: "direct", addrs: ["10.0.0.2:47600"], fingerprint: `${"B".repeat(43)}=` },
  cursor: () => ({ epoch: 1, seq: 0 }),
  backups: { start: async () => backupState },
  dirWritable: async (path) => path !== "/read-only",
});

function value<T>(out: { ok: true; value: { result: T } } | { ok: false; error: string }): T {
  if (!out.ok) throw new Error(out.error);
  return out.value.result;
}

beforeAll(async () => {
  harness = await openSchemaDatabase();
  db = harness.db;
  await insertSettings(db, initialSettings({ name: "Home", backup_path: "/data/backups", recovery: "random" }), NOW);
  await insertDevice(db, { id: "dev-hub", name: "Hub", hardware_id: "hw-hub", platform: "linux", is_hub: true }, NOW);
  await insertDevice(db, { id: "dev-mac", name: "MacBook", hardware_id: "hw-mac", platform: "macos" }, NOW);
  await insertDevice(db, { id: "dev-nas", name: "NAS", hardware_id: "hw-nas", platform: "linux" }, NOW);
  await insertDevice(db, { id: "dev-lin", name: "Lin Mac", hardware_id: null, platform: "macos" }, NOW);
  await insertNode(db, { device_id: "dev-nas", host_id: "host-nas", version: "0.1.0", protocol: 1, install: "direct" }, NOW);
  await insertClient(db, { id: "cl-alex", device_id: "dev-mac", kind: "desktop", app_version: "0.1.0" }, NOW);
  await insertClient(db, { id: "cl-alex-2", device_id: "dev-mac", kind: "desktop", app_version: "0.1.0" }, NOW);
  await insertClient(db, { id: "cl-lin", device_id: "dev-lin", kind: "desktop", app_version: "0.1.0" }, NOW);
});

afterAll(async () => {
  await harness.close();
});

describe("devices", () => {
  test("listed a page at a time, each seen by the caller", async () => {
    const first = value(await deviceList(deps(), alex, { limit: 2 }));
    const rest = value(await deviceList(deps(), alex, { after: first.next, limit: 200 }));
    const all = [...first.items, ...rest.items];
    expect(all.map((d) => d.id)).toEqual(["dev-hub", "dev-lin", "dev-mac", "dev-nas"]);
    for (const d of all) DeviceSchema.parse(d);
    const byId = new Map(all.map((d) => [d.id, d]));
    expect(byId.get("dev-mac")).toMatchObject({ local: true, online: true });
    expect(byId.get("dev-lin")).toMatchObject({ local: false, online: false });
    expect(byId.get("dev-nas")?.node).toMatchObject({ online: true, update: "failed" });
    expect(byId.get("dev-hub")).toMatchObject({ is_hub: true, hub: { version: "0.1.0" } });
  });

  test("why an update failed comes from the same report as the failure: the node's own, or the latest round's while it says nothing", async () => {
    await insertUpdateRound(db, { id: "round-1", version: "0.2.0", targets: [{ device_id: "dev-nas", role: "node" }] }, NOW);
    await recordDispatch(db, "round-1", [{ device: "dev-nas", error: "download_failed" }], NOW);
    const seen = async () => value(await deviceGet(deps(), alex, { device: "dev-nas" })).device.node;
    try {
      nas = { online: true, update: "failed", update_error: "signature_invalid" };
      expect(await seen()).toMatchObject({ update: "failed", update_error: "signature_invalid" });
      nas = { online: true, update: "updating" };
      expect((await seen())?.update_error).toBeUndefined();
      nas = { online: false };
      expect(await seen()).toMatchObject({ update: "failed", update_error: "download_failed" });
    } finally {
      nas = { online: true, update: "failed" };
    }
  });

  test("get: not found once removed", async () => {
    expect(value(await deviceGet(deps(), lin, { device: "dev-mac" })).device.name).toBe("MacBook");
    expect(await deviceGet(deps(), alex, { device: "nope" })).toEqual({ ok: false, error: "not_found" });
  });

  test("rename: a taken name, a stale version", async () => {
    expect(await deviceRename(deps(), alex, { device: "dev-mac", name: "nas", version: 1 })).toEqual({ ok: false, error: "name_taken" });
    const renamed = await deviceRename(deps(), alex, { device: "dev-mac", name: " Work Mac ", version: 1 });
    expect(renamed).toMatchObject({ ok: true, value: { result: { device: { name: "Work Mac", version: 2 } }, effects: { devices: ["dev-mac"] } } });
    const stale = await deviceRename(deps(), alex, { device: "dev-mac", name: "Other", version: 1 });
    expect(stale).toMatchObject({ ok: false, error: "conflict", data: { current: { name: "Work Mac", version: 2 } } });
  });
});

describe("domain", () => {
  test("get, rename (last write wins)", async () => {
    const domain = value(await domainGet(deps())).domain;
    expect(DomainSchema.parse(domain)).toEqual(domain);
    expect(domain).toMatchObject({ name: "Home", backup: { running: false }, recovery_method: "random" });
    expect(value(await domainRename(deps(), { name: "  Family " })).domain.name).toBe("Family");
    expect(await domainRename(deps(), { name: "  " })).toEqual({ ok: false, error: "invalid_params" });
  });

  test("settings: a relative or read-only backup path, a stale version", async () => {
    const backup = { auto: true, path: "/data/backups", keep_daily: 3, keep_weekly: 2 };
    expect(await domainUpdateSettings(deps(), { key: "backup", value: { ...backup, path: "rel" }, version: 1 })).toEqual({ ok: false, error: "invalid_settings", data: { field: "path" } });
    expect(await domainUpdateSettings(deps(), { key: "backup", value: { ...backup, path: "/read-only" }, version: 1 })).toEqual({ ok: false, error: "dir_unwritable", data: { field: "path" } });
    expect(value(await domainUpdateSettings(deps(), { key: "backup", value: backup, version: 1 })).domain.settings.backup).toEqual({ value: backup, version: 2 });
    const stale = await domainUpdateSettings(deps(), { key: "backup", value: backup, version: 1 });
    expect(stale).toMatchObject({ ok: false, error: "conflict", data: { current: { settings: { backup: { version: 2 } } } } });
  });

  test("a second backup while one runs", async () => {
    backupState = "in_progress";
    expect(await backupRun(deps())).toEqual({ ok: false, error: "backup_in_progress" });
    backupState = "started";
    expect((await backupRun(deps())).ok).toBe(true);
  });
});

describe("clients", () => {
  test("revoking another client closes it and updates its device", async () => {
    expect(await clientRevoke(deps(), alex, { client: "cl-alex-2" })).toEqual({ ok: true, value: { result: {}, effects: { devices: ["dev-mac"], close_clients: ["cl-alex-2"] } } });
  });
});

describe("topics", () => {
  test("devices: the view for everyone, a remove for what is gone", async () => {
    const change = await devicesChange(deps(), ["dev-mac", "dev-gone", "dev-mac"]);
    expect(change).toMatchObject({ topic: "devices", upserts: [{ id: "dev-mac" }], removes: ["dev-gone"] });
    ChangedParamsSchema.parse({ ...change, cursor: { epoch: 1, seq: 1 } });
    expect(await devicesChange(deps(), [])).toEqual({ topic: "devices" });
  });

  test("domain and resource samples: valid `_cove/changed` bodies", async () => {
    ChangedParamsSchema.parse({ ...(await domainChange(deps())), cursor: { epoch: 1, seq: 1 } });
    const board = new ResourceBoard();
    const sample = {
      cpu: { per_core: [12, 30], load: [0.5, 0.4, 0.3] as [number, number, number] },
      memory: { used_bytes: 1, total_bytes: 2 },
      disk: { used_bytes: 1, total_bytes: 4, free_bytes: 3 },
      uptime_s: 60,
      sampled_at: NOW.toISOString(),
    };
    const change = resourcesChange(board.record("dev-nas", sample));
    expect(change).toEqual({ topic: "device_resources", value: { "dev-nas": sample } });
    ChangedParamsSchema.parse({ ...change, cursor: { epoch: 1, seq: 1 } });
  });
});
