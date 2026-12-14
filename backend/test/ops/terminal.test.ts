import { expect, test } from "bun:test";
import { METHODS } from "@agent-bridge/protocol";
import { type TerminalDisplay, TerminalDisplaySchema } from "../../src/ops/index.js";

const display: TerminalDisplay = { fg: "#1C1c1c", bg: "#ffffff", cursor: "#000000", cell: [17, 34] };

test("size requests carry the same display, and clients can still send just the grid", () => {
  const grid = { session: "s", cols: 80, rows: 24 };
  for (const method of ["terminal/take_control", "terminal/resize"] as const) {
    const params = METHODS[method].params;
    expect(params.parse(grid)).toEqual(grid);
    expect(params.parse({ ...grid, display })).toEqual({ ...grid, display });
    expect(params.safeParse({ ...grid, display: { ...display, cursor: "black" } }).success).toBe(false);
  }
});

test("terminal facts use six-digit RGB colors and two whole, positive device-pixel dimensions", () => {
  for (const invalid of [{ fg: "#fff" }, { bg: "#ffffffff" }, { cursor: undefined }, { cell: [9] }, { cell: [0, 17] }, { cell: [9.5, 17] }, { cell: [9, 17, 1] }]) {
    expect(TerminalDisplaySchema.safeParse({ ...display, ...invalid }).success).toBe(false);
  }
});
