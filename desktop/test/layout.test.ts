import { describe, expect, test } from "bun:test";
import { SIZE } from "../src/renderer/src/shared";
import { canDock, type Layout, type SidebarMode, sessionRoom, tierOf } from "../src/renderer/src/state";

function layout(frameWidth: number, sidebarWidth: number = SIZE.sidebar, sidebar: SidebarMode = "docked"): Layout {
  return { frameWidth, tier: tierOf(frameWidth), sidebar, sidebarWidth };
}

describe("right panel docking and detail room", () => {
  test("1440 wide docks at default sidebar and stays docked when the sidebar is dragged wider", () => {
    const atDefault = layout(1440, SIZE.sidebar);
    expect(canDock(atDefault)).toBe(true);
    expect(sessionRoom(atDefault)).toBe(SIZE.reader + SIZE["content-min"]);

    const oneWider = layout(1440, SIZE.sidebar + 1);
    expect(canDock(oneWider)).toBe(true);
    expect(sessionRoom(oneWider)).toBe(SIZE.reader + SIZE["content-min"] - 1);

    const atMax = layout(1440, SIZE["sidebar-max"]);
    expect(canDock(atMax)).toBe(true);
    expect(sessionRoom(atMax)).toBe(1028);
    expect(sessionRoom(atMax) - SIZE.reader).toBe(588);
  });

  test("windows wider than 1440 stay docked at max sidebar and report actual room", () => {
    const at1512 = layout(1512, SIZE["sidebar-max"]);
    expect(canDock(at1512)).toBe(true);
    expect(sessionRoom(at1512)).toBe(1100);

    const at1640 = layout(1640, SIZE["sidebar-max"]);
    expect(canDock(at1640)).toBe(true);
    expect(sessionRoom(at1640)).toBe(1228);
  });

  test("windows narrower than 1440 take the full page at default or wider sidebar, while a narrower or folded sidebar still counts at its actual width", () => {
    expect(canDock(layout(1439, SIZE.sidebar))).toBe(false);
    expect(sessionRoom(layout(1439, SIZE.sidebar))).toBe(1123);
    expect(canDock(layout(1439, SIZE["sidebar-max"]))).toBe(false);
    expect(canDock(layout(1439, SIZE["sidebar-min"]))).toBe(true);

    expect(canDock(layout(1280, SIZE.sidebar))).toBe(false);
    expect(canDock(layout(1280, SIZE["sidebar-min"]))).toBe(false);

    const folded1300 = layout(1300, SIZE["sidebar-max"], "rail");
    expect(canDock(folded1300)).toBe(true);
    expect(sessionRoom(folded1300)).toBe(1248);

    const foldedMin = SIZE.rail + SIZE.reader + SIZE["content-min"];
    expect(canDock(layout(foldedMin, SIZE["sidebar-max"], "rail"))).toBe(true);
    expect(canDock(layout(foldedMin - 1, SIZE["sidebar-max"], "rail"))).toBe(false);
  });

  test("medium and narrow tiers never dock", () => {
    expect(canDock(layout(900, SIZE.sidebar, "rail"))).toBe(false);
    expect(sessionRoom(layout(900, SIZE.sidebar, "rail"))).toBe(848);
    expect(canDock(layout(900, SIZE.sidebar, "overlay"))).toBe(false);
    expect(canDock(layout(600, SIZE.sidebar, "docked"))).toBe(false);
    expect(sessionRoom(layout(600, SIZE.sidebar, "docked"))).toBe(600);
  });
});
