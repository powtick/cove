import { describe, expect, test } from "bun:test";
import { clampLift, slotOf } from "../../design/interaction/list-slots.js";

// Three siblings: a tall one (a device with its repositories), then two short ones, stacked with no gap.
const blocks = [
  { top: 0, size: 300 },
  { top: 300, size: 60 },
  { top: 360, size: 90 },
];

describe("dragging a block among its siblings", () => {
  test("it stays put until it covers half of the next block, then the pointer decides how far down it goes", () => {
    expect(slotOf(blocks, 1, 300, 320)).toBe(1);
    expect(slotOf(blocks, 1, 340, 350)).toBe(1);
    expect(slotOf(blocks, 1, 345, 360)).toBe(2);
    expect(slotOf(blocks, 1, 360, 380)).toBe(2);
  });

  test("going up, a sibling yields once the block's top passes its middle", () => {
    expect(slotOf(blocks, 1, 160, 170)).toBe(1);
    expect(slotOf(blocks, 1, 150, 160)).toBe(0);
  });

  test("a tall block only covering the next sibling never skips past a second one; the pointer has to get there", () => {
    expect(slotOf(blocks, 0, 20, 300)).toBe(0);
    expect(slotOf(blocks, 0, 40, 300)).toBe(1);
    expect(slotOf(blocks, 0, 70, 340)).toBe(1);
    expect(slotOf(blocks, 0, 70, 366)).toBe(2);
  });

  test("the lifted block travels only between the first sibling's top and the last sibling's bottom", () => {
    expect(clampLift(blocks, 1, -1000)).toBe(-300);
    expect(clampLift(blocks, 1, 1000)).toBe(90);
    expect(clampLift(blocks, 1, 12)).toBe(12);
    expect(clampLift(blocks, 0, -5)).toBe(0);
  });
});
