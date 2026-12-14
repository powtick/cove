import { describe, expect, test } from "bun:test";

import { ResourceBoard } from "../../../src/hub/devices/resources.js";
import type { Resources } from "../../../src/shared/schemas/device.js";

const sample = (cpu: number): Resources => ({
  cpu: { per_core: [cpu], load: [0, 0, 0] },
  memory: { used_bytes: 1, total_bytes: 2 },
  disk: { used_bytes: 1, total_bytes: 2, free_bytes: 1 },
  uptime_s: 1,
  sampled_at: "2026-12-07T03:00:00.000Z",
});

describe("ResourceBoard", () => {
  test("keeps only the newest sample per device and pushes just that device", () => {
    const board = new ResourceBoard();
    board.record("d1", sample(10));
    expect(board.record("d1", sample(20))).toEqual({ d1: sample(20) });
    board.record("d2", sample(5));
    expect(board.snapshot()).toEqual({ d1: sample(20), d2: sample(5) });
    board.forget("d1");
    expect(board.get("d1")).toBeUndefined();
  });

  test("every 5 s while someone watches live, else 60 s", () => {
    const board = new ResourceBoard();
    expect(board.intervalS).toBe(60);
    expect(board.setLive("conn1", true)).toBe(5);
    expect(board.setLive("conn2", true)).toBeUndefined();
    expect(board.setLive("conn1", false)).toBeUndefined();
    expect(board.setLive("conn2", false)).toBe(60);
  });
});
