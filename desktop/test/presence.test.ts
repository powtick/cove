import { describe, expect, test } from "bun:test";
import { PRESENCE_REPORT_INTERVAL_MS as PRESENCE_REPORT_MS } from "@cove/backend/ops";
import { memoryBackend } from "../src/renderer/src/data/cache";
import { startHubData } from "../src/renderer/src/data/hub";
import { lookingAt, PresenceReporter, watchedSessions } from "../src/renderer/src/data/presence";
import { scoped } from "../src/renderer/src/data/view";
import { domainInfo, HUB_ID, MockBridge, MockWire, StepClock } from "./data-wire";

const SESSION = "0190a8f0-0000-7000-8000-000000000204";

async function setup(modules?: string[]) {
  const wire = new MockWire();
  if (modules) wire.hub.setScenario(undefined, { modules });
  const clock = new StepClock();
  const runtime = startHubData({ bridge: new MockBridge(wire, domainInfo()), clock, version: "0.1.0", cache: () => memoryBackend() });
  const reporter = new PresenceReporter({ runtime, clock });
  await runtime.refresh();
  await wire.settle();
  const reports = () => wire.requests.filter((r) => r.method === "_cove/presence/report").map((r) => r.params);
  return { wire, clock, reporter, reports };
}

describe("presence (push.md “By presence”, api.md §3.8)", () => {
  test("each connection of a hub with push on says where the person is as soon as it is ready, and a new one says it again", async () => {
    const h = await setup();
    expect(h.reports()).toEqual([{ active: true, foreground_session: null }]);
    h.wire.drop();
    h.wire.connect();
    await h.wire.settle();
    expect(h.reports()).toEqual([
      { active: true, foreground_session: null },
      { active: true, foreground_session: null },
    ]);
  });

  test("a hub with push off is not told", async () => {
    const h = await setup(["automations", "backup"]);
    h.reporter.view([scoped(HUB_ID, SESSION)]);
    h.reporter.idle({ idle_ms: Infinity, input: false });
    await h.wire.settle();
    expect(h.reports()).toEqual([]);
  });

  test("the session looked at goes at once, to its own domain, and only when it changes", async () => {
    const h = await setup();
    h.reporter.view([scoped(HUB_ID, SESSION)]);
    h.reporter.view([scoped(HUB_ID, SESSION)]);
    await h.wire.settle();
    h.reporter.view([scoped("hub-other", "s1")]);
    h.reporter.view([]);
    await h.wire.settle();
    expect(h.reports()).toEqual([
      { active: true, foreground_session: null },
      { active: true, foreground_session: SESSION },
      { active: true, foreground_session: null },
    ]);
  });

  test("with several sessions on screen all go, the one the keyboard works on first; a hub with only the inbox asks too", async () => {
    const h = await setup(["inbox"]);
    const other = "0190a8f0-0000-7000-8000-000000000205";
    h.reporter.view([scoped(HUB_ID, SESSION), scoped("hub-other", "s1"), scoped(HUB_ID, other)]);
    await h.wire.settle();
    expect(h.reports().at(-1)).toEqual({ active: true, foreground_session: SESSION, foreground_sessions: [SESSION, other] });
  });

  test("going away and coming back go at once; away, no session is being looked at", async () => {
    const h = await setup();
    h.reporter.view([scoped(HUB_ID, SESSION)]);
    h.reporter.idle({ idle_ms: Infinity, input: false });
    h.reporter.idle({ idle_ms: Infinity, input: false });
    await h.wire.settle();
    h.reporter.idle({ idle_ms: 0, input: true });
    await h.wire.settle();
    expect(h.reports().slice(1)).toEqual([
      { active: true, foreground_session: SESSION },
      { active: false, foreground_session: null },
      { active: true, foreground_session: SESSION },
    ]);
  });

  test("ongoing input goes at most once per PRESENCE_REPORT_MS: what comes in between goes at the end of it", async () => {
    const h = await setup();
    h.reporter.idle({ idle_ms: 0, input: true });
    await h.wire.settle();
    expect(h.reports()).toHaveLength(2);
    h.clock.advance(10_000);
    h.reporter.idle({ idle_ms: 0, input: true });
    h.clock.advance(10_000);
    h.reporter.idle({ idle_ms: 0, input: true });
    await h.wire.settle();
    expect(h.reports()).toHaveLength(2);
    h.clock.advance(PRESENCE_REPORT_MS - 20_000);
    await h.wire.settle();
    expect(h.reports()).toHaveLength(3);
    // No input since: nothing more.
    h.clock.advance(PRESENCE_REPORT_MS * 3);
    await h.wire.settle();
    expect(h.reports()).toHaveLength(3);
    // Going away drops what was waiting to go.
    h.reporter.idle({ idle_ms: 0, input: true });
    h.clock.advance(1_000);
    h.reporter.idle({ idle_ms: 0, input: true });
    h.reporter.idle({ idle_ms: Infinity, input: false });
    h.clock.advance(PRESENCE_REPORT_MS);
    await h.wire.settle();
    expect(h.reports().slice(3)).toEqual([
      { active: true, foreground_session: null },
      { active: false, foreground_session: null },
    ]);
  });
});

describe("what the person is looking at", () => {
  const topic = { id: "h·t", domain: "h", name: "Topic", main: "h·s1", created_at: "2026-12-04T00:00:00Z", open: 2, closed: 0, version: 1 };
  const snap = { now: "", time_zone: "UTC", domains: [], machines: [], worktrees: [], sessions: [], archived: [], topics: [topic] };
  const on = {
    module: "sessions",
    tier: "wide",
    page: "list",
    detail: { kind: "session", id: "h·s1", face: "chat" },
    snap,
    topicPage: { kind: "none" },
    topicViews: {},
    besideFocus: false,
  } as const;
  const here = { focused: true, idle_ms: 0 };

  test("the session on screen in the focused window, while the person is at the computer", () => {
    expect(lookingAt(on, here, "h·s1")).toBe(true);
    expect(lookingAt({ ...on, detail: { ...on.detail, face: "terminal" } }, here, "h·s1")).toBe(true);
    expect(lookingAt(on, here, "h·s2")).toBe(false);
  });

  test("both sessions of the topics page: the main one and the one next to it", () => {
    const topics = { ...on, module: "topics", topicPage: { kind: "topic", id: topic.id }, topicViews: { [topic.id]: { face: "chat", beside: { id: "h·s2", face: "chat" } } } } as const;
    expect(lookingAt(topics, here, "h·s1")).toBe(true);
    expect(lookingAt(topics, here, "h·s2")).toBe(true);
    expect(lookingAt({ ...topics, topicViews: {} }, here, "h·s2")).toBe(false);
  });

  test("the session in the inbox's drawer, and first of all the one the keyboard works on", () => {
    const inbox = { ...on, module: "inbox", topicViews: { inbox: { face: "chat", beside: { id: "h·s2", face: "chat" } } } } as const;
    expect(lookingAt(inbox, here, "h·s2")).toBe(true);
    expect(lookingAt(inbox, here, "h·s1")).toBe(false);
    const topics = { ...on, module: "topics", topicPage: { kind: "topic", id: topic.id }, topicViews: { [topic.id]: { face: "chat", beside: { id: "h·s2", face: "chat" } } } } as const;
    expect(watchedSessions(topics, here)).toEqual(["h·s1", "h·s2"]);
    expect(watchedSessions({ ...topics, besideFocus: true }, here)).toEqual(["h·s2", "h·s1"]);
    expect(watchedSessions(topics, { focused: false, idle_ms: 0 })).toEqual([]);
  });

  test("nothing when the window is not focused, the person is away, or the session is not on screen", () => {
    expect(lookingAt(on, { focused: false, idle_ms: 0 }, "h·s1")).toBe(false);
    expect(lookingAt(on, { focused: true, idle_ms: Infinity }, "h·s1")).toBe(false);
    expect(lookingAt({ ...on, module: "settings" }, here, "h·s1")).toBe(false);
    expect(lookingAt({ ...on, tier: "narrow" }, here, "h·s1")).toBe(false);
    expect(lookingAt({ ...on, tier: "narrow", page: "detail" }, here, "h·s1")).toBe(true);
    expect(lookingAt({ ...on, detail: { kind: "new", from: null, seq: 0 } }, here, "h·s1")).toBe(false);
  });
});
