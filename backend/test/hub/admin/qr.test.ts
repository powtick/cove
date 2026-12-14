import { expect, test } from "bun:test";

import { terminalQr } from "../../../src/hub/admin/qr.js";
import { connectLink } from "../../../src/ops/index.js";

const COLOURS = "\x1b[38;5;16;48;5;231m";
const RESET = "\x1b[0m";
const QUIET_ZONE = 4;

/** A pairing link of the usual length: two addresses, a real fingerprint and code length. */
const LINK = connectLink({
  hub_id: "0190a8f0-0000-7000-8000-000000000005",
  addrs: ["192.168.1.20:47600", "hub.example.ts.net:47600"],
  fingerprint: "Pz6aHc0eXl1m3V7bQ2rWb7J8kq5nY4sZ0tGvD1fH9aE=",
  code: "cvt_" + "A".repeat(43),
});

/** Reads the drawn lines back into modules (true = dark), quiet zone included. */
function modulesOf(lines: readonly string[]): boolean[][] {
  const rows: boolean[][] = [];
  for (const line of lines) {
    expect(line.startsWith(COLOURS) && line.endsWith(RESET)).toBe(true);
    const cells = [...line.slice(COLOURS.length, -RESET.length)];
    expect(cells.every((c) => c === " " || c === "▀" || c === "▄" || c === "█")).toBe(true);
    rows.push(cells.map((c) => c === "▀" || c === "█"));
    rows.push(cells.map((c) => c === "▄" || c === "█"));
  }
  return rows;
}

/** The 7×7 finder pattern: a dark ring, a light ring, a dark 3×3 centre. */
function isFinder(m: boolean[][], left: number, top: number): boolean {
  for (let y = 0; y < 7; y++) {
    for (let x = 0; x < 7; x++) {
      const ring = Math.max(Math.abs(x - 3), Math.abs(y - 3));
      if (m[top + y]?.[left + x] !== (ring !== 2)) return false;
    }
  }
  return true;
}

test("a fixed pairing link always gives the same version-9 code: 53 modules, finders in three corners, timing lines", () => {
  const lines = terminalQr(LINK);
  expect(terminalQr(LINK)).toEqual(lines);
  const m = modulesOf(lines);
  const size = 53;
  const span = size + 2 * QUIET_ZONE;
  // One text row holds two module rows; the odd last row is padded with a light half row.
  expect(lines).toHaveLength(Math.ceil(span / 2));
  expect(m.every((row) => row.length === span)).toBe(true);

  const at = (x: number, y: number) => m[QUIET_ZONE + y]?.[QUIET_ZONE + x];
  // Quiet zone: four light modules all round.
  for (let i = 0; i < span; i++) {
    for (let q = 0; q < QUIET_ZONE; q++) {
      expect([m[q]?.[i], m[span - 1 - q]?.[i], m[i]?.[q], m[i]?.[span - 1 - q]]).toEqual([false, false, false, false]);
    }
  }
  expect(isFinder(m, QUIET_ZONE, QUIET_ZONE)).toBe(true);
  expect(isFinder(m, QUIET_ZONE + size - 7, QUIET_ZONE)).toBe(true);
  expect(isFinder(m, QUIET_ZONE, QUIET_ZONE + size - 7)).toBe(true);
  expect(isFinder(m, QUIET_ZONE + size - 7, QUIET_ZONE + size - 7)).toBe(false);
  // Timing patterns on row 6 and column 6 alternate between the finders.
  for (let i = 8; i < size - 8; i++) {
    expect(at(i, 6)).toBe(i % 2 === 0);
    expect(at(6, i)).toBe(i % 2 === 0);
  }
  // The dark module beside the bottom-left finder that every code has.
  expect(at(8, size - 8)).toBe(true);
});

test("a longer link only makes the code bigger, never wider than a terminal", () => {
  const long = connectLink({
    hub_id: "0190a8f0-0000-7000-8000-000000000005",
    addrs: ["192.168.100.200:47600", "cove-hub.tailnet-1234.ts.net:47600", "hub.example.com:47600"],
    fingerprint: "Pz6aHc0eXl1m3V7bQ2rWb7J8kq5nY4sZ0tGvD1fH9aE=",
    code: "cvt_" + "A".repeat(43),
  });
  const width = [...(terminalQr(long)[0] ?? "").slice(COLOURS.length, -RESET.length)].length;
  expect(width).toBeGreaterThan(53 + 2 * QUIET_ZONE);
  expect(width).toBeLessThanOrEqual(80);
});
