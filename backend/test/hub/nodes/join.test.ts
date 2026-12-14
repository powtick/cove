import { describe, expect, test } from "bun:test";

import type { DeviceRow } from "../../../src/hub/auth/device-pick.js";
import { decideJoin, type JoinFacts } from "../../../src/hub/nodes/join.js";

const NOW = 1_000_000;
const device = (over: Partial<DeviceRow> = {}): DeviceRow => ({ id: "d1", name: "nas", hardware_id: "hw1", removed_at: null, ...over });
const facts = (over: Partial<JoinFacts> = {}): JoinFacts => ({
  token: { state: "pending", expires_at_ms: NOW + 1 },
  now_ms: NOW,
  hostname: "nas",
  hardware_id: "hw1",
  taken_names: new Set(),
  node_of: () => undefined,
  new_ids: { host: "h-new", credential: "k-new" },
  ...over,
});

describe("decideJoin refuses", () => {
  test("an unknown or expired token as expired, a used one as used", () => {
    expect(decideJoin(facts({ token: undefined }))).toEqual({ ok: false, error: "token_expired" });
    expect(decideJoin(facts({ token: { state: "pending", expires_at_ms: NOW } }))).toEqual({ ok: false, error: "token_expired" });
    expect(decideJoin(facts({ token: { state: "used", expires_at_ms: NOW + 1 } }))).toEqual({ ok: false, error: "token_used" });
  });
});

describe("decideJoin", () => {
  test("a new machine: a device with a unique name", () => {
    expect(decideJoin(facts())).toEqual({
      ok: true,
      device: { kind: "create", name: "nas", hardware_id: "hw1" },
      node: { kind: "create", host_id: "h-new" },
      credential: "k-new",
    });
  });

  test("a node with a taken name", () => {
    const decision = decideJoin(facts({ taken_names: new Set(["nas"]) }));
    expect(decision).toMatchObject({ ok: true, device: { kind: "create", name: "nas (2)" } });
  });

  test("the laptop where the desktop app already runs: joins that device", () => {
    const laptop = device({ name: "MacBook" });
    expect(decideJoin(facts({ active_by_hardware: laptop }))).toMatchObject({ ok: true, device: { kind: "use", id: "d1" }, node: { kind: "create" } });
  });

  test("a removed node comes back on its device with its host id", () => {
    const removed = device({ removed_at: "2026-12-01T00:00:00Z" });
    const decision = decideJoin(facts({ removed_by_hardware: removed, node_of: () => ({ host_id: "h-old", removed: true }) }));
    expect(decision).toMatchObject({ ok: true, device: { kind: "revive", id: "d1", name: "nas" }, node: { kind: "revive", host_id: "h-old", was_active: false } });
  });

  test("joining again while the node is still registered replaces its credential, keeps the host id", () => {
    const decision = decideJoin(facts({ active_by_hardware: device(), node_of: () => ({ host_id: "h-old", removed: false }) }));
    expect(decision).toMatchObject({ ok: true, node: { kind: "revive", host_id: "h-old", was_active: true } });
  });
});
