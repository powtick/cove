import { expect, test } from "bun:test";
import { inflateSync } from "node:zlib";
import { normalizeIcon } from "../../../src/hub/modules/plugins/icon.js";
import { png } from "../../png.js";

test("8-bit icons, solid and transparent, are centered without resampling", () => {
  for (const type of [0, 2, 3, 4, 6]) {
    const b = normalizeIcon(png({ type }), "#0055FF");
    expect(b.readUInt32BE(16)).toBe(100);
    const rows = inflateSync(b.subarray(41, -16));
    expect([...rows.subarray(1, 4)]).toEqual(type < 3 ? [255, 255, 255] : [0, 85, 255]);
    expect(rows[301 * 25 + 1 + 18 * 3 + 2]).toBe(0);
    expect(rows[301 * 25 + 1 + 17 * 3 + 2]).toBe(255);
  }
  expect(normalizeIcon(png({ round: true })).readUInt32BE(16)).toBe(100);
  const full = png({ photo: true, type: 2 });
  expect(normalizeIcon(full)).toEqual(full);
  for (const filter of [1, 2, 3, 4]) expect(() => normalizeIcon(png({ filter }))).not.toThrow();
});
test("dimensions and the decoded byte budget are enforced before allocating or inflating", () => {
  for (const width of [0, 127, 1025, 0xffffffff]) expect(() => normalizeIcon(png({ width, height: width }))).toThrow("128");
  expect(() => normalizeIcon(png({ width: 200 }))).toThrow("square");
  for (const change of [{ interlace: 1 }, { depth: 16 }, { type: 5 }, { extra: 1000000 }, { filter: 5 }]) {
    expect(() => normalizeIcon(png(change))).toThrow("PNG");
  }
  const bad = png();
  expect(() => normalizeIcon(bad.subarray(0, -1))).toThrow("PNG");
  bad[51] = 123;
  expect(() => normalizeIcon(bad)).toThrow("CRC");
});
