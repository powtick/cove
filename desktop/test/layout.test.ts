import { describe, expect, test } from "bun:test";
import { besideRoom, canDock, docksIn, type Layout, roomFor, sessionRoom, sidebarOf, toggledSidebar } from "../src/renderer/src/room";
import { SIZE } from "../src/renderer/src/shared";
import { INBOX, type SidebarMode, TASKS, tierOf } from "../src/renderer/src/state";

function layout(frameWidth: number, sidebarWidth: number = SIZE.sidebar, sidebar: SidebarMode = "docked"): Layout {
  return { ...NOTHING_OPEN, frameWidth, tier: tierOf(frameWidth), sidebar, sidebarWidth };
}

const NOTHING_OPEN = {
  module: "sessions",
  page: "detail",
  detail: { kind: "empty" },
  snap: {
    now: "",
    time_zone: "UTC",
    domains: [],
    machines: [],
    worktrees: [],
    sessions: [],
    archived: [],
    topics: [{ id: "t", domain: "d", name: "Topic", main: "m", created_at: "2026-12-04T00:00:00Z", open: 2, closed: 0, version: 1 }],
  },
  topicPage: { kind: "topic", id: "t" },
  topicViews: { t: { face: "chat", beside: { id: "b", face: "chat" } }, graph: { face: "chat", beside: { id: "b", face: "chat" } } },
  sidebarCalled: false,
  besideWidth: null,
  besideFocus: false,
} satisfies Omit<Layout, "frameWidth" | "tier" | "sidebar" | "sidebarWidth">;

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

const IN_INBOX = { module: "inbox", topicViews: { [INBOX]: { face: "chat", beside: { id: "b", face: "chat" } } } } as const;

describe("two sessions side by side", () => {
  const beside = (width: number, change: Partial<Layout> = {}): Layout => ({ ...layout(width), module: "topics", ...change });

  test("the sidebar, the main session and the drawer share a window from 1116 on, each session at least 400 wide", () => {
    const least = beside(1116);
    expect(sidebarOf(least)).toBe("docked");
    expect(besideRoom(least)).toEqual({ width: 400, max: 400, over: false });
    expect(roomFor(least, "m")).toBe(400);
    expect(roomFor(least, "b")).toBe(400);
    const wide = beside(1640);
    expect(besideRoom(wide).width).toBe(662);
    expect(besideRoom({ ...wide, besideWidth: 2000 })).toEqual({ width: 924, max: 924, over: false });
    expect(besideRoom({ ...wide, besideWidth: 10 }).width).toBe(400);
  });

  test("under that the sidebar gives way while the drawer is open, and comes over them when it is called", () => {
    const squeezed = beside(1115);
    expect(sidebarOf(squeezed)).toBe("rail");
    expect(sessionRoom(squeezed)).toBe(1063);
    expect(sidebarOf({ ...squeezed, sidebarCalled: true })).toBe("overlay");
    expect(toggledSidebar(squeezed)).toEqual({ sidebarCalled: true });
    // Closed, the sidebar is back as it was.
    expect(sidebarOf({ ...squeezed, topicViews: {} })).toBe("docked");
  });

  test("where two do not fit the drawer covers the page under it, which keeps its width", () => {
    const small = beside(820);
    expect(besideRoom(small)).toEqual({ width: 400, max: 768, over: true });
    expect(roomFor(small, "m")).toBe(768);
  });

  test("the inbox has no sidebar to make room, and shares the window with its drawer", () => {
    const inbox = beside(1440, IN_INBOX);
    expect(sidebarOf(inbox)).toBe("docked");
    expect(sessionRoom(inbox)).toBe(1388);
    expect(besideRoom(inbox)).toEqual({ width: 694, max: 988, over: false });
    expect(roomFor(inbox, "b")).toBe(694);
    expect(docksIn(inbox)).toBe(false);
    expect(besideRoom(beside(840, IN_INBOX)).over).toBe(true);
  });

  test("next to another session a right panel never docks: it would be a third column", () => {
    expect(docksIn(beside(1900))).toBe(false);
    expect(docksIn(beside(1900, { topicViews: {} }))).toBe(true);
  });

  test("next to an automation a session leaves its form as it is: narrower, then without the list, then over the page", () => {
    const run = (width: number, more: Partial<Layout> = {}) => beside(width, { module: "tasks", topicViews: { [TASKS]: { face: "chat", beside: { id: "b", face: "chat" } } }, ...more });
    expect(besideRoom(run(1900))).toEqual({ width: 792, max: 900, over: false });
    expect(besideRoom(run(1440))).toEqual({ width: 440, max: 440, over: false });
    expect(besideRoom(run(1440, { besideWidth: 700 })).width).toBe(440);
    expect(roomFor(run(1440), "b")).toBe(440);
    expect([sidebarOf(run(1400)), sidebarOf(run(1399))]).toEqual(["docked", "rail"]);
    expect(besideRoom(run(1399))).toEqual({ width: 663, max: 663, over: false });
    expect(besideRoom(run(1136)).over).toBe(false);
    expect(besideRoom(run(1135))).toEqual({ width: 542, max: 1083, over: true });
    // What the topics page has in its drawer is not on the automations page.
    expect(docksIn(beside(1900, { module: "tasks" }))).toBe(true);
  });
});
