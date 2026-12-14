import { describe, expect, test } from "bun:test";
import { clampZoom, stepZoom, ZOOM_STEPS } from "../src/shared/zoom";

describe("window zoom", () => {
  test("steps one factor at a time and stops at either end", () => {
    expect(stepZoom(1, "in")).toBe(1.1);
    expect(stepZoom(1.1, "out")).toBe(1);
    expect(stepZoom(1, "out")).toBe(0.9);
    expect(stepZoom(2, "in")).toBe(2);
    expect(stepZoom(0.67, "out")).toBe(0.67);
  });

  test("actual size is always 1", () => {
    for (const z of ZOOM_STEPS) expect(stepZoom(z, "reset")).toBe(1);
  });

  test("a stored factor snaps to the nearest step; anything unreadable is 1", () => {
    expect(clampZoom(1.24)).toBe(1.25);
    expect(clampZoom(9)).toBe(2);
    expect(clampZoom("1.5")).toBe(1);
    expect(clampZoom(undefined)).toBe(1);
    expect(clampZoom(Number.NaN)).toBe(1);
  });
});
